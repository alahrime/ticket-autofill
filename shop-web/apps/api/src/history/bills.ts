// Bill history: our filled tickets and InvoMax's bills, side by side. Reads tickets.db on its own read-only
// connection with invomax.db attached read-only as `im`; each call is one read transaction, so it sees one
// snapshot of both even while the import rewrites bills (invomax.db is WAL). Money out is in dollars.
import { existsSync } from 'node:fs';
import type { DatabaseSync as Db } from 'node:sqlite';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { type Line, type Ticket, totals } from '@shop/domain';
import { normalPlate, phoneDigits } from '@shop/invomax';
import type { BillSnapshot, OwnBills } from '../billing/ownbills';
import { openImDb } from '../invomax/imdb';
import { TicketStore } from '../store';
import { type TaxReport, taxReport } from './taxreport';

export const PER_PAGE = 50;

export type BillRow = {
  key: string;
  date: string;
  invoice_no: string | null;
  ticket_id: number | null;
  name: string;
  phone: string;
  vehicle: string;
  plate: string;
  /** Dollars; null for a filled ticket with no bill. */
  total: number | null;
};

export type ImLineOut = { code: string; description: string; kind: 'part' | 'labor' | 'other'; qty: number; unit: number; amount: number };

export type Bill = {
  key: string;
  /** Who and what, from our ticket when there is one, else from InvoMax's bill. */
  customer: { name: string; phone: string; vehicle: string; plate: string };
  before: { ticket_id: number; lines: Line[]; parts: number; labor: number; subtotal: number } | null;
  after: {
    invoice_no: string | null;
    date: string;
    parts: number;
    labor: number;
    supplies: number;
    discount: number;
    deposit: number;
    tax: number;
    total: number;
    balance: number;
    lines: ImLineOut[];
    source: 'invomax' | 'typed' | 'ours';
    gone: boolean;
  } | null;
  link: { source: 'invomax' | 'typed' | 'none' | 'ours'; linked_by: string; linked_at: string; version: number } | null;
  /** Our subtotal less InvoMax's parts + labor, in dollars; null unless both sides are there. */
  difference: number | null;
  /**
   * Our own bill's number and revisions (revised_at / revised_by: the latest, null while there is only the
   * first; history: every revision's when and who, oldest first); else null.
   */
  own: {
    invoice_no: string;
    revisions: number;
    revised_at: string | null;
    revised_by: string | null;
    history: { revision: number; at: string; by: string }[];
    /** The estimate it was made from; else null. */
    estimate: { no: string; date: string } | null;
  } | null;
};

export type Search = { invoice?: string; tag?: string; name?: string; phone?: string; vin?: string; from?: string; to?: string; page?: number; order?: 'newest' | 'oldest' };

export type Customer = { phone: string; vehicles: { plate: string; vin: string; vehicle: string; bills: BillRow[] }[] };

/** A BillRow as queried: total in cents, plus what customer() groups by. */
type Row = BillRow & { pn: string; vin: string; im_no: string | null };
type Final = {
  ticket_id: number;
  invoice_no: string | null;
  source: 'invomax' | 'typed' | 'none' | 'ours';
  linked_at: string;
  linked_by: string;
  parts: number | null;
  labor: number | null;
  supplies: number | null;
  tax: number | null;
  total: number | null;
  version: number;
};
type ImInvoice = {
  invoice_no: string;
  date: string;
  name: string;
  first: string;
  last: string;
  phone: string;
  plate: string;
  address: string;
  parts: number;
  labor: number;
  supplies: number;
  discount: number;
  deposit: number;
  tax: number;
  total: number;
  balance: number;
  gone_at: string;
};

const dollars = (cents: number): number => Math.round(cents) / 100;
const cents = (d: number): number => Math.round(d * 100);
/** %x% for LIKE ... ESCAPE '\': the user's % and _ are plain text. */
const contains = (s: string): string => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const like = (col: string, param: string): string => `${col} LIKE ${param} ESCAPE '\\'`;

// Filled tickets as columns (a row whose JSON won't parse is left out, never an error).
export const TICKETS = `SELECT id,
    coalesce(CAST(json_extract(data, '$.first') AS TEXT), '') AS first,
    coalesce(CAST(json_extract(data, '$.last') AS TEXT), '') AS last,
    coalesce(CAST(json_extract(data, '$.phone') AS TEXT), '') AS phone,
    coalesce(CAST(json_extract(data, '$.plate') AS TEXT), '') AS plate,
    coalesce(CAST(json_extract(data, '$.vin') AS TEXT), '') AS vin,
    trim(coalesce(CAST(json_extract(data, '$.year') AS TEXT), '') || ' ' || coalesce(CAST(json_extract(data, '$.make') AS TEXT), '')
      || ' ' || coalesce(CAST(json_extract(data, '$.model') AS TEXT), '')) AS vehicle,
    substr(coalesce(CAST(json_extract(data, '$.updated') AS TEXT), ''), 1, 10) AS day
  FROM main.tickets WHERE status = 'filled' AND json_valid(data)`;

type Where = { im: string[]; t: string[]; args: Record<string, string> };

/**
 * A ticket-side row's date (t, with its final f): our own bill's own day (approve's time, linked_at, which a fix
 * never changes: revision 1's date), else the day the ticket was last saved.
 */
const T_DAY = "(CASE WHEN f.source = 'ours' THEN substr(f.linked_at, 1, 10) ELSE t.day END)";

/** The SQL conditions for a search, for the InvoMax side (i, with its linked ticket t) and the ticket side (t). */
function conditions(q: Search & { phoneIs?: string }): Where {
  const w: Where = { im: [], t: [], args: {} };
  const invoice = (q.invoice ?? '').replace(/\s+/g, '').toUpperCase();
  if (invoice) {
    // part of the bill's number: InvoMax's, or the one our ticket was billed or typed with (a bill-less ticket has none)
    w.args['invoice'] = contains(invoice);
    w.im.push(like('upper(i.invoice_no)', '$invoice'));
    w.t.push(`(f.invoice_no IS NOT NULL AND ${like('upper(f.invoice_no)', '$invoice')})`);
  }
  const name = (q.name ?? '').trim().replace(/\s+/g, ' ');
  if (name) {
    w.args['name'] = contains(name);
    const ours = `(${like('t.first', '$name')} OR ${like('t.last', '$name')} OR ${like("(t.first || ' ' || t.last)", '$name')})`;
    w.im.push(
      `(${like('i.name', '$name')} OR ${like('i."first"', '$name')} OR ${like('i."last"', '$name')} OR ` +
        `${like(`(i."first" || ' ' || i."last")`, '$name')} OR (t.id IS NOT NULL AND ${ours}))`,
    );
    w.t.push(ours);
  }
  const phone = phoneDigits(q.phone ?? '');
  if (phone) {
    w.args['phone'] = contains(phone);
    w.im.push(`(${like('i.phone', '$phone')} OR (t.id IS NOT NULL AND ${like('digits(t.phone)', '$phone')}))`);
    w.t.push(like('digits(t.phone)', '$phone'));
  }
  if (q.phoneIs) {
    w.args['phoneIs'] = q.phoneIs;
    w.im.push(`(i.phone = $phoneIs OR (t.id IS NOT NULL AND digits(t.phone) = $phoneIs))`);
    w.t.push('digits(t.phone) = $phoneIs');
  }
  const tag = normalPlate(q.tag ?? '');
  if (tag) {
    w.args['tag'] = contains(tag);
    w.im.push(`(${like('i.plate_norm', '$tag')} OR (t.id IS NOT NULL AND ${like('plate_norm(t.plate)', '$tag')}))`);
    w.t.push(like('plate_norm(t.plate)', '$tag'));
  }
  const vin = (q.vin ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (vin) {
    // InvoMax keeps no VIN: only bills with one of our tickets can match
    w.args['vin'] = contains(vin);
    w.im.push(`(t.id IS NOT NULL AND ${like('upper(t.vin)', '$vin')})`);
    w.t.push(like('upper(t.vin)', '$vin'));
  }
  if (q.from) {
    w.args['from'] = q.from;
    w.im.push('i."date" >= $from');
    w.t.push(`${T_DAY} >= $from`);
  }
  if (q.to) {
    w.args['to'] = q.to;
    w.im.push('i."date" <= $to');
    w.t.push(`${T_DAY} <= $to`);
  }
  return w;
}

/** A bill's key: im + its number URI-encoded, so an odd one (9000001A, -12, one with a space) is a safe URL part. */
const imKey = (no: string): string => `im${encodeURIComponent(no)}`;

const and = (list: string[]): string => (list.length ? ` AND ${list.join(' AND ')}` : '');

/** Every matching row (bill or bill-less filled ticket), as one query: WITH t, r. */
function rowsSql(w: Where): string {
  return `WITH t AS (${TICKETS}),
  r AS (
    SELECT 'im' || i.invoice_no AS key, i."date" AS date, i.invoice_no AS invoice_no, t.id AS ticket_id,
      CASE WHEN t.id IS NULL THEN coalesce(nullif(trim(i."first" || ' ' || i."last"), ''), i.name)
        ELSE trim(t.first || ' ' || t.last) END AS name,
      i.phone AS phone,
      CASE WHEN t.id IS NULL THEN '' ELSE t.vehicle END AS vehicle,
      CASE WHEN t.id IS NULL OR t.plate = '' THEN i.plate ELSE t.plate END AS plate,
      i.total AS total,
      CASE WHEN t.id IS NULL OR t.plate = '' THEN i.plate_norm ELSE plate_norm(t.plate) END AS pn,
      coalesce(t.vin, '') AS vin, i.invoice_no AS im_no
    FROM im.im_invoices i
    LEFT JOIN main.invoice_finals f ON f.invoice_no = i.invoice_no AND f.source = 'invomax'
    LEFT JOIN t ON t.id = f.ticket_id
    WHERE 1${and(w.im)}
    UNION ALL
    SELECT 't' || t.id, ${T_DAY}, f.invoice_no, t.id, trim(t.first || ' ' || t.last), digits(t.phone), t.vehicle, t.plate,
      CASE WHEN f.source IN ('typed', 'ours') THEN f.total END, plate_norm(t.plate), t.vin, NULL
    FROM t LEFT JOIN main.invoice_finals f ON f.ticket_id = t.id
    WHERE (f.ticket_id IS NULL OR f.source <> 'invomax'
      OR NOT EXISTS (SELECT 1 FROM im.im_invoices x WHERE x.invoice_no = f.invoice_no))${and(w.t)}
  )`;
}

const ORDER = 'ORDER BY date DESC, key DESC';
// oldest first: bills with no date still go last
const ORDER_OLDEST = "ORDER BY coalesce(date, '') = '', date, key";

/** What a new ticket for a past bill's customer starts with. */
export type NewTicketFields = {
  first: string; last: string; phone: string; street: string; city: string; state: string; zip: string;
  plate: string; year: string; make: string; model: string;
};

/**
 * InvoMax's address text ("1 TEST ST, TESTVILLE, VA 22000") in our boxes; a street alone stays a street. Anything
 * else is left blank ("ARLINGTON VA.22201, ," is InvoMax's default, not an address).
 */
export function splitAddress(text: string): Pick<NewTicketFields, 'street' | 'city' | 'state' | 'zip'> {
  const none = { street: '', city: '', state: '', zip: '' };
  const t = text.toUpperCase().replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '');
  const m = /^(.*\d.*), ([A-Z .'-]+), ([A-Z]{2})\.? (\d{5}(?:-\d{4})?)$/.exec(t);
  if (m) return { street: m[1] as string, city: m[2] as string, state: m[3] as string, zip: m[4] as string };
  return /^\d[^,]*$/.test(t) ? { ...none, street: t } : none;
}

/**
 * InvoMax's vehicle text ("2015 HONDA CIVIC EX", "98 FORD F150") as year, make and model: a 2-digit year is this
 * century up to next year, else the last one. Text that doesn't start with a year is all model.
 */
export function splitVehicle(text: string, now = new Date()): Pick<NewTicketFields, 'year' | 'make' | 'model'> {
  const m = /^(\d{2}|\d{4})\s+(\S+)\s*(.*)$/.exec(text.trim().replace(/\s+/g, ' '));
  if (!m) return { year: '', make: '', model: text.trim().replace(/\s+/g, ' ') };
  const [, y = '', make = '', model = ''] = m;
  const next = (now.getFullYear() + 1) % 100;
  const year = y.length === 4 ? y : String((Number(y) <= next ? 2000 : 1900) + Number(y));
  return { year, make, model };
}

export class History {
  private readonly db: Db;
  private readonly tickets: TicketStore;

  /**
   * tickets.db must exist (with invoice_finals: LinkStore makes it); an empty invomax.db is made if missing.
   * `own` gives the lines and revisions of our own bills.
   */
  constructor(
    ticketsDb: string,
    invomaxDb: string,
    private readonly own: OwnBills,
  ) {
    if (!existsSync(invomaxDb)) openImDb(invomaxDb).close();
    this.db = new DatabaseSync(ticketsDb, { readOnly: true });
    try {
      this.db.exec('PRAGMA busy_timeout = 5000');
      this.db.prepare('ATTACH DATABASE ? AS im').run(`${pathToFileURL(invomaxDb).href}?mode=ro`);
      this.db.function('digits', { deterministic: true }, (s) => phoneDigits(String(s ?? '')));
      this.db.function('plate_norm', { deterministic: true }, (s) => normalPlate(String(s ?? '')));
    } catch (e) {
      this.db.close();
      throw e;
    }
    this.tickets = new TicketStore(this.db);
  }

  close(): void {
    this.db.close();
  }

  /** f inside one read transaction: one snapshot of both files. */
  private read<T>(f: () => T): T {
    this.db.exec('BEGIN');
    try {
      return f();
    } finally {
      if (this.db.isTransaction) this.db.exec('COMMIT');
    }
  }

  /** Rows of a page (or all with page 0), each im-only row given the vehicle of its first line that has one. */
  private rows(q: Search & { phoneIs?: string }, page: number): Row[] {
    const w = conditions(q);
    const limit = page > 0 ? ` LIMIT ${PER_PAGE} OFFSET ${(page - 1) * PER_PAGE}` : '';
    const rows = this.db.prepare(`${rowsSql(w)} SELECT * FROM r ${q.order === 'oldest' ? ORDER_OLDEST : ORDER}${limit}`).all(w.args) as unknown as Row[];
    for (const r of rows) if (!r.vehicle && r.im_no) r.vehicle = this.firstVehicle(r.im_no);
    return rows;
  }

  private static out(r: Row): BillRow {
    return {
      key: r.im_no === null ? r.key : imKey(r.im_no),
      date: r.date,
      invoice_no: r.invoice_no,
      ticket_id: r.ticket_id,
      name: r.name,
      phone: r.phone,
      vehicle: r.vehicle,
      plate: r.plate,
      total: r.total === null ? null : dollars(r.total),
    };
  }

  /** One page (50) of matching rows, newest first, and how many match in all. */
  search(q: Search): { rows: BillRow[]; total: number; page: number; per_page: typeof PER_PAGE } {
    const page = q.page ?? 1;
    return this.read(() => {
      const w = conditions(q);
      const { n } = this.db.prepare(`${rowsSql(w)} SELECT count(*) AS n FROM r`).get(w.args) as { n: number };
      return { rows: this.rows(q, page).map(History.out), total: n, page, per_page: PER_PAGE };
    });
  }

  /** A customer by phone digits: their vehicles (by plate, else VIN, else description), each with its bills. */
  customer(phone: string): Customer | null {
    const digits = phoneDigits(phone);
    if (!digits) return null;
    return this.read(() => {
      const rows = this.rows({ phoneIs: digits }, 0);
      if (!rows.length) return null;
      const byVehicle = new Map<string, Customer['vehicles'][number]>();
      for (const r of rows) {
        const id = r.pn ? `p:${r.pn}` : r.vin ? `v:${r.vin}` : `d:${r.vehicle.toUpperCase()}`;
        let v = byVehicle.get(id);
        if (!v) byVehicle.set(id, (v = { plate: r.plate, vin: r.vin, vehicle: r.vehicle, bills: [] }));
        if (!v.vin && r.vin) v.vin = r.vin;
        if (!v.vehicle && r.vehicle) v.vehicle = r.vehicle;
        v.bills.push(History.out(r));
      }
      return { phone: digits, vehicles: [...byVehicle.values()] };
    });
  }

  /** Every bill dated from..to (YYYY-MM-DD, both days in), for the Monthly Tax Gross Income report. */
  taxReport(from: string, to: string): TaxReport {
    return this.read(() => taxReport(this.db, TICKETS, from, to));
  }

  /** The newest import, or null before any. */
  lastImport(): { finished: string; ok: boolean; invoices: number } | null {
    const r = this.db.prepare('SELECT finished, ok, invoices FROM im.im_imports ORDER BY id DESC LIMIT 1').get() as
      | { finished: string; ok: number; invoices: number }
      | undefined;
    return r ? { finished: r.finished, ok: r.ok === 1, invoices: r.invoices } : null;
  }

  private invoice(no: string): ImInvoice | null {
    return (
      (this.db
        .prepare(
          `SELECT invoice_no, "date" AS date, name, "first" AS first, "last" AS last, phone, plate, address, parts, labor, supplies,
             discount, deposit, tax, total, balance, gone_at FROM im.im_invoices WHERE invoice_no = ?`,
        )
        .get(no) as ImInvoice | undefined) ?? null
    );
  }

  private finalOf(col: 'ticket_id' | 'invoice_no', value: number | string): Final | null {
    const extra = col === 'invoice_no' ? " AND source = 'invomax'" : '';
    return (
      (this.db
        .prepare(
          `SELECT ticket_id, invoice_no, source, linked_at, linked_by, parts, labor, supplies, tax, total, version
           FROM main.invoice_finals WHERE ${col} = ?${extra}`,
        )
        .get(value) as Final | undefined) ?? null
    );
  }

  private lines(no: string): ImLineOut[] {
    const rows = this.db
      .prepare('SELECT code, description, kind, qty, unit, amount FROM im.im_lines WHERE invoice_no = ? ORDER BY line_no')
      .all(no) as ImLineOut[];
    return rows.map((l) => ({ code: l.code, description: l.description, kind: l.kind, qty: l.qty, unit: dollars(l.unit), amount: dollars(l.amount) }));
  }

  /**
   * One row's both sides. `im<no>`: that bill (gone ones too) and the ticket linked to it; `t<id>`: a filled
   * ticket (or one with a final), which, when linked to a bill InvoMax has, is that pair (keyed im<no>). Else null.
   */
  bill(key: string): Bill | null {
    return this.read(() => {
      let inv: ImInvoice | null = null;
      let fin: Final | null = null;
      let ticket: Ticket | null = null;
      const im = /^im([^]{1,40})$/.exec(key);
      const t = /^t(\d{1,9})$/.exec(key);
      if (im) {
        inv = this.invoice(im[1] as string);
        if (!inv) return null;
        fin = this.finalOf('invoice_no', inv.invoice_no);
        ticket = fin ? this.tickets.get(fin.ticket_id) : null;
      } else if (t) {
        const id = Number(t[1]);
        ticket = this.tickets.get(id);
        fin = this.finalOf('ticket_id', id);
        if (!ticket || (ticket.status !== 'filled' && !fin)) return null;
        if (fin?.source === 'invomax' && fin.invoice_no) inv = this.invoice(fin.invoice_no);
      } else return null;

      const before = ticket ? History.before(ticket) : null;
      const isOurs = fin?.source === 'ours';
      const ours = isOurs && fin?.invoice_no ? this.readOurs(fin.invoice_no) : null;
      const after = ours
        ? History.ours(ours.bill)
        : isOurs && fin
          ? { ...History.typed(fin, ticket), source: 'ours' as const } // the saved copy is missing: the final's amounts, no lines
        : inv
        ? {
            invoice_no: inv.invoice_no,
            date: inv.date,
            parts: dollars(inv.parts),
            labor: dollars(inv.labor),
            supplies: dollars(inv.supplies),
            discount: dollars(inv.discount),
            deposit: dollars(inv.deposit),
            tax: dollars(inv.tax),
            total: dollars(inv.total),
            balance: dollars(inv.balance),
            lines: this.lines(inv.invoice_no),
            source: 'invomax' as const,
            gone: inv.gone_at !== '',
          }
        : fin?.source === 'typed'
          ? History.typed(fin, ticket)
          : null;
      const link = fin
        ? { source: fin.source, linked_by: fin.linked_by, linked_at: fin.linked_at, version: fin.version }
        : null;
      const difference =
        before && after ? (cents(before.subtotal) - cents(after.parts) - cents(after.labor)) / 100 : null;
      const customer = ticket
        ? {
            name: `${ticket.first} ${ticket.last}`.trim(),
            phone: phoneDigits(ticket.phone),
            vehicle: [ticket.year, ticket.make, ticket.model].filter(Boolean).join(' '),
            plate: ticket.plate,
          }
        : {
            name: `${inv?.first ?? ''} ${inv?.last ?? ''}`.trim() || (inv?.name ?? ''),
            phone: inv?.phone ?? '',
            vehicle: inv ? this.firstVehicle(inv.invoice_no) : '',
            plate: inv?.plate ?? '',
          };
      const newest = ours?.revisions.length && ours.revisions.length > 1 ? ours.revisions[ours.revisions.length - 1] : undefined;
      const own = ours
        ? {
            invoice_no: ours.bill.invoice_no,
            revisions: ours.revisions.length,
            revised_at: newest?.at ?? null,
            revised_by: newest?.by ?? null,
            history: ours.revisions,
            estimate: ours.bill.estimate ?? null,
          }
        : isOurs && fin
          ? { invoice_no: fin.invoice_no ?? '', revisions: 0, revised_at: null, revised_by: null, history: [], estimate: null }
          : null;
      return { key: inv ? imKey(inv.invoice_no) : `t${ticket?.id ?? ''}`, customer, before, after, link, difference, own };
    });
  }

  /**
   * A row's customer and car for a new ticket (the desk's "New ticket for this customer"): from our ticket when
   * there is one, else from InvoMax's bill (its first line's vehicle, split). Keys as bill(); null when unknown.
   */
  newTicket(key: string): NewTicketFields | null {
    return this.read(() => {
      const im = /^im([^]{1,40})$/.exec(key);
      const t = /^t(\d{1,9})$/.exec(key);
      let ticket: Ticket | null = null;
      let inv: ImInvoice | null = null;
      if (im) {
        inv = this.invoice(im[1] as string);
        if (!inv) return null;
        const fin = this.finalOf('invoice_no', inv.invoice_no);
        ticket = fin ? this.tickets.get(fin.ticket_id) : null;
      } else if (t) {
        const id = Number(t[1]);
        ticket = this.tickets.get(id);
        if (!ticket || (ticket.status !== 'filled' && !this.finalOf('ticket_id', id))) return null;
      } else return null;
      if (ticket) {
        const { first, last, phone, plate, year, make, model } = ticket;
        const { street = '', city = '', state = '', zip = '' } = ticket;
        return { first, last, phone, street, city, state, zip, plate, year, make, model };
      }
      const i = inv as ImInvoice;
      const named = (i.first + i.last).trim() !== '';
      return {
        first: named ? i.first.trim() : '',
        last: named ? i.last.trim() : i.name.trim(), // no first or last kept: the whole name, to fix by hand
        phone: i.phone,
        ...splitAddress(i.address),
        plate: i.plate.trim(),
        ...splitVehicle(this.firstVehicle(i.invoice_no)),
      };
    });
  }

  private firstVehicle(no: string): string {
    const r = this.db
      .prepare("SELECT vehicle FROM im.im_lines WHERE invoice_no = ? AND vehicle <> '' ORDER BY line_no LIMIT 1")
      .get(no) as { vehicle: string } | undefined;
    return (r?.vehicle ?? '').trim();
  }

  private static before(t: Ticket): NonNullable<Bill['before']> {
    const tot = totals(t);
    const lines = t.lines.map((l) => ({ desc: l.desc, qty: l.qty, price: l.price, labor: l.labor, code: l.code, id: l.id }));
    return { ticket_id: t.id, lines, parts: tot.parts, labor: tot.labor, subtotal: tot.total };
  }

  /** Our bill's latest snapshot and revisions; null when they are missing or damaged (never throws). */
  private readOurs(no: string): ReturnType<OwnBills['latest']> {
    try {
      const got = this.own.latest(no);
      const b = got?.bill as Partial<BillSnapshot> | undefined;
      const a = b?.amounts as Record<string, unknown> | undefined;
      if (!got || !b || typeof b !== 'object' || !a || typeof a !== 'object' || !Array.isArray(b.parts) || !Array.isArray(b.labor)) return null;
      if (!['parts', 'labor', 'supplies', 'tax', 'total', 'deposit', 'balance'].every((k) => Number.isFinite(a[k]))) return null;
      const rows = [...b.parts, ...b.labor] as unknown[];
      if (!rows.every((r) => r !== null && typeof r === 'object' && typeof (r as { desc?: unknown }).desc === 'string')) return null;
      if (typeof b.invoice_no !== 'string' || typeof b.date !== 'string' || !got.revisions.length) return null;
      return got;
    } catch {
      return null;
    }
  }

  /** Our own bill's latest snapshot as the after side: parts, then labor, as lines (money in dollars). */
  private static ours(b: BillSnapshot): NonNullable<Bill['after']> {
    const a = b.amounts;
    const parts = b.parts.map((p) => ({ code: '', description: p.desc, kind: 'part' as const, qty: p.qty, unit: dollars(p.price), amount: dollars(p.total) }));
    const labor = b.labor.map((l) => ({ code: '', description: l.desc, kind: 'labor' as const, qty: 1, unit: dollars(l.amount), amount: dollars(l.amount) }));
    return {
      invoice_no: b.invoice_no,
      date: b.date,
      parts: dollars(a.parts),
      labor: dollars(a.labor),
      supplies: dollars(a.supplies),
      discount: 0,
      deposit: dollars(a.deposit),
      tax: dollars(a.tax),
      total: dollars(a.total),
      balance: dollars(a.balance),
      lines: [...parts, ...labor],
      source: 'ours',
      gone: false,
    };
  }

  /** A typed final as the after side: no lines; the deposits are the ticket's, the balance what is left. */
  private static typed(f: Final, t: Ticket | null): NonNullable<Bill['after']> {
    const c = (x: number | null): number => x ?? 0;
    const paid = t ? cents(totals(t).deposits) : 0;
    return {
      invoice_no: f.invoice_no,
      date: f.linked_at.slice(0, 10),
      parts: dollars(c(f.parts)),
      labor: dollars(c(f.labor)),
      supplies: dollars(c(f.supplies)),
      discount: 0,
      deposit: dollars(paid),
      tax: dollars(c(f.tax)),
      total: dollars(c(f.total)),
      balance: dollars(c(f.total) - paid),
      lines: [],
      source: 'typed',
      gone: false,
    };
  }
}
