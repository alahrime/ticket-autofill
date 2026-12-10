// TEMPORARY (phase 2, until Task 5): tickets.db (SQLite) for Bill history, the last module still on SQLite: its
// tickets, and the link and own-bill tables it reads (sqliteBillTables). Tickets, links and our own bills are on
// Postgres (store.ts, history/links.ts, billing/ownbills.ts); nothing here sees those. Deleted with db.ts once
// Bill history is ported.
import type { DatabaseSync } from 'node:sqlite';
import { type Deposit, Invalid, type Line, newTicket, normalize, nowIso, type Ticket } from '@shop/domain';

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

function toData(t: Ticket): string {
  const d: Json = complete(t);
  delete d['id'];
  delete d['status'];
  return JSON.stringify(d);
}

const SELECT = 'SELECT id, status, data FROM tickets';

/**
 * Makes the tables Bill history reads in tickets.db if missing (empty: nothing writes them now), before its
 * read-only connection opens: tickets, invoice_finals and own_bill_revisions.
 */
export function sqliteBillTables(db: DatabaseSync): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS tickets (id INTEGER PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invoice_finals (
  ticket_id INTEGER PRIMARY KEY,
  invoice_no TEXT UNIQUE,
  source TEXT NOT NULL CHECK (source IN ('invomax','typed','none','ours')),
  linked_at TEXT NOT NULL,
  linked_by TEXT NOT NULL,
  parts INTEGER, labor INTEGER, supplies INTEGER, tax INTEGER, total INTEGER,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS own_bill_revisions (
  invoice_no TEXT,
  revision INTEGER,
  snapshot TEXT NOT NULL,
  at TEXT NOT NULL,
  by TEXT NOT NULL,
  PRIMARY KEY (invoice_no, revision)
);
`);
}

export class SqliteTickets {
  /** `db`: tickets.db, its tables made (sqliteBillTables). */
  constructor(private readonly db: DatabaseSync) {}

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
}
