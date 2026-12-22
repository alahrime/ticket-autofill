// tickets.db (SQLite). Nothing opens it any more: every table is on Postgres. Left for phase 2's last task, which
// removes the last node:sqlite code.
import { DatabaseSync } from 'node:sqlite';

/** Opens tickets.db. Journal mode is left as is. */
export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000'); // wait up to 5 s for another process's write lock, as Python's sqlite3
  return db;
}
