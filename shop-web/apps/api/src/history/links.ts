// The links between filled tickets and their bills (invoice_finals, invoice_unlinked), kept in tickets.db and
// made here if missing. Links made by the old InvoMax linking stay and are shown; nothing here writes one. Money
// is integer cents.
import type { DatabaseSync } from 'node:sqlite';

/** invoice_finals' columns, in order. source 'ours': a bill this app made (billing/ownbills.ts). */
const FINALS_COLUMNS = `(
  ticket_id INTEGER PRIMARY KEY,
  invoice_no TEXT UNIQUE,
  source TEXT NOT NULL CHECK (source IN ('invomax','typed','none','ours')),
  linked_at TEXT NOT NULL,
  linked_by TEXT NOT NULL,
  parts INTEGER, labor INTEGER, supplies INTEGER, tax INTEGER, total INTEGER,
  version INTEGER NOT NULL DEFAULT 1
)`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS invoice_finals ${FINALS_COLUMNS};
CREATE TABLE IF NOT EXISTS invoice_unlinked (
  ticket_id INTEGER,
  invoice_no TEXT,
  PRIMARY KEY (ticket_id, invoice_no)
);
`;

/**
 * Makes invoice_finals and invoice_unlinked if missing. A table made before 'ours' was a source (its stored SQL
 * lacks it) is rebuilt with the wider CHECK in one transaction, every row and the UNIQUE invoice_no kept.
 */
export function ensureFinals(db: DatabaseSync): void {
  db.exec(SCHEMA);
  const sqlOf = (): string =>
    (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'invoice_finals'").get() as { sql: string }).sql;
  if (sqlOf().includes("'ours'")) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!sqlOf().includes("'ours'")) {
      // another process may have rebuilt it while this one waited for the lock
      const cols = (db.prepare('PRAGMA table_info(invoice_finals)').all() as { name: string }[]).map((c) => `"${c.name}"`).join(', ');
      db.exec('DROP TABLE IF EXISTS invoice_finals_new');
      db.exec(`CREATE TABLE invoice_finals_new ${FINALS_COLUMNS}`);
      db.exec(`INSERT INTO invoice_finals_new (${cols}) SELECT ${cols} FROM invoice_finals`);
      db.exec('DROP TABLE invoice_finals');
      db.exec('ALTER TABLE invoice_finals_new RENAME TO invoice_finals');
    }
    db.exec('COMMIT');
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
}

export class LinkStore {
  constructor(private readonly db: DatabaseSync) {
    ensureFinals(db);
  }

  /** Ids of the tickets tied to an InvoMax bill: one query, for callers that scan many tickets. */
  invomaxLinked(): Set<number> {
    const rows = this.db.prepare("SELECT ticket_id FROM invoice_finals WHERE source = 'invomax'").all();
    return new Set((rows as { ticket_id: number }[]).map((r) => r.ticket_id));
  }

  /** A cheap stamp of the InvoMax links (count, ids, newest link time, versions): any change to them changes it. */
  invomaxMarker(): string {
    const r = this.db
      .prepare("SELECT COUNT(*) AS n, SUM(ticket_id) AS i, MAX(linked_at) AS m, SUM(version) AS v FROM invoice_finals WHERE source = 'invomax'")
      .get() as { n: number; i: number | null; m: string | null; v: number | null };
    return `${r.n}|${r.i ?? 0}|${r.m ?? ''}|${r.v ?? 0}`;
  }
}
