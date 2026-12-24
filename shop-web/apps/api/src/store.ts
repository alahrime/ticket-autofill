// Tickets on Postgres, one shop's at a time: every method takes the request's in-shop q, and row-level security
// keeps every other shop's rows out. id (the shop's own number), status and updated are columns; the rest is the
// data jsonb. jsonb keeps no key order, so a ticket's field order is built here (complete), never read back.
import {
  type Deposit,
  ESTIMATE,
  Invalid,
  type Line,
  newTicket,
  normalize,
  nowIso,
  holdsDeposits,
  purgeable,
  purgeOn,
  Stale,
  type Ticket,
} from '@shop/domain';
import { BadInput, NotFound } from './errors';
import type { Q } from './pg/db';

type Row = { id: number; status: string; data: unknown };
type Json = Record<string, unknown>;

const SHOP = "current_setting('app.shop_id')::int";

// Dataclass defaults, in field order: spreading stored JSON over them fills what old rows lack (as
// tickets.from_dict does) and gives today's key order, with unknown keys after the known ones.
const lineDefaults = (): Json => ({ desc: undefined, qty: 1, price: null, labor: null, code: '', id: 0 });
const depositDefaults = (): Json => ({ amount: undefined, method: 'cash', date: '', note: '', id: 0 });

const items = <T>(list: unknown, defaults: () => Json): T[] =>
  Array.isArray(list) ? list.map((x) => ({ ...defaults(), ...(x as Json) }) as T) : [];

/** Dataclass defaults and order under `d`; unknown keys kept. */
function complete(d: Json): Ticket {
  const t = { ...newTicket({}, ''), ...d } as Ticket;
  t.lines = items<Line>(t.lines, lineDefaults);
  t.deposits = items<Deposit>(t.deposits, depositDefaults);
  return t;
}

// Per ticket read: whether its stored deposits hold one, judged on the raw JSON before complete() turns a
// damaged value (null, one object, text) into []. R10 fails safe on it: such a row is kept, never purged.
const heldDeposits = new WeakMap<Ticket, boolean>();

/** True unless the stored data is an object whose deposits key is missing or an empty list. */
const rawHolds = (raw: unknown): boolean =>
  typeof raw !== 'object' || raw === null || Array.isArray(raw) || holdsDeposits((raw as Json)['deposits']);

function fromRow(row: Row): Ticket {
  const t = complete({ ...(row.data as Json), id: row.id, status: row.status });
  heldDeposits.set(t, rawHolds(row.data));
  return t;
}

/** Whether `t`'s deposits, as stored, hold one. A ticket the store never read or wrote fails closed: it does. */
const holds = (t: Ticket): boolean => heldDeposits.get(t) ?? true;

/** A stored deposits value this side can't read (present, not a list), to write back as it was; else undefined. */
function unreadDeposits(raw: unknown): { value: unknown } | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  if (!Object.hasOwn(raw, 'deposits')) return undefined;
  const value = (raw as Json)['deposits'];
  return Array.isArray(value) ? undefined : { value };
}

/** A high surrogate not followed by a low one, or a low one not after a high one (code units: no u flag). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** The strings of `v`, keys included, at any depth. */
function* strings(v: unknown): Generator<string> {
  if (typeof v === 'string') yield v;
  else if (typeof v === 'object' && v !== null)
    for (const [k, x] of Object.entries(v)) {
      yield k;
      yield* strings(x);
    }
}

/**
 * BadInput (400) for text Postgres can't store: a NUL (U+0000), or an unpaired UTF-16 surrogate (JSON's "\ud800"
 * escape gets through JSON.parse, but jsonb refuses it). Every string of `v`, keys included, at any depth.
 */
function storable(v: unknown): void {
  for (const s of strings(v)) {
    if (s.includes('\0')) throw new BadInput("text can't hold a NUL character");
    if (LONE_SURROGATE.test(s)) throw new BadInput("text can't hold an unpaired surrogate");
  }
}

/**
 * The data column as JSON text: every field but id and status, unknown keys included. `keep`: a stored deposits
 * value to write back verbatim (R12) in place of t.deposits, which shows it as []. BadInput (400, nothing stored)
 * for text Postgres can't hold (storable).
 */
function toData(t: Ticket, keep?: { value: unknown }): string {
  const d: Json = complete(t);
  delete d['id'];
  delete d['status'];
  if (keep) d['deposits'] = keep.value;
  storable([t.status, d]);
  return JSON.stringify(d);
}

/** save()'s options. depositsSent: the desk's edit set deposits from a validated list, which replaces any. */
export type SaveOpts = { depositsSent?: boolean };

const SELECT = 'SELECT id, status, data FROM tickets';

export class TicketStore {
  /**
   * New ticket from desk fields, waiting or an estimate; throws Invalid. Its number is the shop's next
   * (shop_counters), whose row stays locked until the transaction ends: one create at a time per shop, and a
   * rolled-back one gives its number back, so the numbers run on with no gaps. Other shops' counters are other
   * rows: never blocked.
   */
  async create(q: Q, fields: Record<string, unknown>, status: 'waiting' | typeof ESTIMATE = 'waiting'): Promise<Ticket> {
    const { clean, errors } = normalize(fields, { create: true });
    if (Object.keys(errors).length) throw new Invalid(errors);
    const t = newTicket({ ...clean, status }, nowIso());
    const data = toData(t); // refused before a number is taken
    const next = (await q.one<{ id: number }>(
      `INSERT INTO shop_counters (shop_id, next_ticket) VALUES (${SHOP}, 2) ` +
        'ON CONFLICT (shop_id) DO UPDATE SET next_ticket = shop_counters.next_ticket + 1 RETURNING next_ticket - 1 AS id',
    )) as { id: number };
    t.id = next.id;
    await q.run(`INSERT INTO tickets (shop_id, id, status, data, updated) VALUES (${SHOP}, $1, $2, $3::jsonb, $4)`, [
      t.id,
      t.status,
      data,
      t.updated,
    ]);
    heldDeposits.set(t, holdsDeposits(t.deposits)); // stored as written: normalize's list
    return t;
  }

  async get(q: Q, id: number): Promise<Ticket | null> {
    const row = await q.one<Row>(`${SELECT} WHERE id = $1`, [id]);
    return row ? fromRow(row) : null;
  }

  /** A cheap stamp of the filled tickets (count, newest update, version total): any change to them changes it. */
  async filledMarker(q: Q): Promise<string> {
    const r = (await q.one<{ n: number; u: string | null; v: string | null }>(
      "SELECT count(*)::int AS n, max(data->>'updated') AS u, " +
        "sum(CASE WHEN jsonb_typeof(data->'version') = 'number' THEN (data->>'version')::numeric END)::text AS v " +
        "FROM tickets WHERE status = 'filled'",
    )) as { n: number; u: string | null; v: string | null };
    return `${r.n}|${r.u ?? ''}|${r.v ?? 0}`;
  }

  /** Newest first; no statuses (or an empty list, as in Python) = all but deleted ones and estimates (those only when asked). */
  async list(q: Q, statuses?: string[]): Promise<Ticket[]> {
    const rows = statuses?.length
      ? await q.rows<Row>(`${SELECT} WHERE status = ANY($1::text[]) ORDER BY id DESC`, [statuses])
      : await q.rows<Row>(`${SELECT} WHERE status <> ALL($1::text[]) ORDER BY id DESC`, [['deleted', ESTIMATE]]);
    return rows.map(fromRow);
  }

  /**
   * Writes `t` if `version` is the stored one, else throws Stale with the stored ticket (NotFound for an unknown
   * id). The row is locked (FOR UPDATE) before the check, so of two saves at one version exactly one gets
   * through: the other waits for its commit, then reads the new version. Returns `t` with version + 1, the new
   * updated time and the stored created time; on a throw `t` is left as it was.
   *
   * R12: a stored deposits value that isn't a list (damaged, or written by something else) is written back
   * verbatim, as read here, unless opts.depositsSent (the desk sent a validated list, which replaces it). The
   * reply still shows it as []; the purge keeps such a ticket (R10).
   */
  async save(q: Q, t: Ticket, version: number, opts: SaveOpts = {}): Promise<Ticket> {
    const row = await q.one<Row>(`${SELECT} WHERE id = $1 FOR UPDATE`, [t.id]);
    if (!row) throw new NotFound(`no ticket ${t.id}`);
    const cur = fromRow(row);
    if (cur.version !== version) throw new Stale(cur);
    const keep = opts.depositsSent ? undefined : unreadDeposits(row.data);
    const saved = { ...t, version: version + 1, updated: nowIso(), created: cur.created };
    await q.run('UPDATE tickets SET status = $2, data = $3::jsonb, updated = $4 WHERE id = $1', [
      saved.id,
      saved.status,
      toData(saved, keep),
      saved.updated,
    ]);
    t.version = saved.version;
    t.updated = saved.updated;
    t.created = saved.created;
    heldDeposits.set(t, holdsDeposits(keep ? keep.value : t.deposits));
    return t;
  }

  /** The day the purge removes `t` (YYYY-MM-DD), or null: judged on its deposits as stored, as purge() does. */
  purgeOn(t: Ticket): string | null {
    return purgeOn(t, holds(t));
  }

  /**
   * Removes for good this shop's deleted tickets `purgeable` at `now`; the number removed. Only rows whose status
   * column is 'deleted' are read (and locked, so a deposit saved meanwhile waits and is judged: R10) or removed.
   * The shop's numbers come from its counter and never repeat, so the newest ticket goes like any other.
   */
  async purge(q: Q, now: Date): Promise<number> {
    const rows = await q.rows<Row>(`${SELECT} WHERE status = 'deleted' FOR UPDATE`);
    const gone = rows.map(fromRow).filter((t) => purgeable(t, now, holds(t)));
    if (!gone.length) return 0;
    return q.run("DELETE FROM tickets WHERE id = ANY($1::int[]) AND status = 'deleted'", [gone.map((t) => t.id)]);
  }
}
