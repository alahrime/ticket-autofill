// TEMPORARY (phase 2, until Tasks 4 and 5): tickets in tickets.db (SQLite) for the modules still on SQLite, our
// own bills and Bill history, which read and write them in their own SQLite transactions. The routes' tickets are
// on Postgres (store.ts); nothing here sees those. Deleted with db.ts once own bills and Bill history are ported.
import type { DatabaseSync } from 'node:sqlite';
import { type Deposit, Invalid, type Line, newTicket, normalize, nowIso, Stale, type Ticket } from '@shop/domain';
import { NotFound } from './errors';
import type { SaveOpts } from './store';

type Row = { id: number; status: string; data: string };
type Json = Record<string, unknown>;

const lineDefaults = (): Json => ({ desc: undefined, qty: 1, price: null, labor: null, code: '', id: 0 });
const depositDefaults = (): Json => ({ amount: undefined, method: 'cash', date: '', note: '', id: 0 });

const items = <T>(list: unknown, defaults: () => Json): T[] =>
  Array.isArray(list) ? list.map((x) => ({ ...defaults(), ...(x as Json) }) as T) : [];

function complete(d: Json): Ticket {
  const t = { ...newTicket({}, ''), ...d } as Ticket;
  t.lines = items<Line>(t.lines, lineDefaults);
  t.deposits = items<Deposit>(t.deposits, depositDefaults);
  return t;
}

const fromRow = (row: Row): Ticket => complete({ ...(JSON.parse(row.data) as Json), id: row.id, status: row.status });

/** A stored deposits value this side can't read (present, not a list), to write back as it was; else undefined. */
function unreadDeposits(data: string): { value: unknown } | undefined {
  const raw = JSON.parse(data) as unknown;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  if (!Object.hasOwn(raw, 'deposits')) return undefined;
  const value = (raw as Json)['deposits'];
  return Array.isArray(value) ? undefined : { value };
}

function toData(t: Ticket, keep?: { value: unknown }): string {
  const d: Json = complete(t);
  delete d['id'];
  delete d['status'];
  if (keep) d['deposits'] = keep.value;
  return JSON.stringify(d);
}

const SELECT = 'SELECT id, status, data FROM tickets';

export class SqliteTickets {
  /** Makes tickets.db's tickets table if missing (a no-op on a read-only connection that has it). */
  constructor(private readonly db: DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS tickets (id INTEGER PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL)');
  }

  /** New waiting ticket from desk fields; throws Invalid. */
  create(fields: Record<string, unknown>): Ticket {
    const { clean, errors } = normalize(fields, { create: true });
    if (Object.keys(errors).length) throw new Invalid(errors);
    const t = newTicket(clean, nowIso());
    const { lastInsertRowid } = this.db.prepare('INSERT INTO tickets (status, data) VALUES (?, ?)').run(t.status, toData(t));
    t.id = Number(lastInsertRowid);
    return t;
  }

  get(id: number): Ticket | null {
    const row = this.db.prepare(`${SELECT} WHERE id = ?`).get(id) as Row | undefined;
    return row ? fromRow(row) : null;
  }

  /** save() in its own transaction (BEGIN IMMEDIATE). */
  save(t: Ticket, version: number, opts: SaveOpts = {}): Ticket {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.saveTx(t, version, opts);
      this.db.exec('COMMIT');
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw e;
    }
    return t;
  }

  /**
   * Writes `t` if `version` is the stored one, inside the transaction the caller opened, else throws Stale with
   * the stored ticket (NotFound for an unknown id). `t` gets version + 1, the new updated time and the stored
   * created time. A stored deposits value that isn't a list is written back as it was unless opts.depositsSent.
   */
  saveTx(t: Ticket, version: number, opts: SaveOpts = {}): Ticket {
    if (!this.db.isTransaction) throw new Error('saveTx needs an open transaction');
    const row = this.db.prepare(`${SELECT} WHERE id = ?`).get(t.id) as Row | undefined;
    if (!row) throw new NotFound(`no ticket ${t.id}`);
    const cur = fromRow(row);
    if (cur.version !== version) throw new Stale(cur);
    const keep = opts.depositsSent ? undefined : unreadDeposits(row.data);
    const saved = { ...t, version: version + 1, updated: nowIso(), created: cur.created };
    this.db.prepare('UPDATE tickets SET status = ?, data = ? WHERE id = ?').run(saved.status, toData(saved, keep), saved.id);
    t.version = saved.version;
    t.updated = saved.updated;
    t.created = saved.created;
    return t;
  }
}
