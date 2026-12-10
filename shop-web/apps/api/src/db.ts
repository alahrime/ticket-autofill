// tickets.db (SQLite): the tables not on Postgres yet (own bills, links, job map), each made by its own module.
// Tickets themselves are on Postgres (store.ts). Deleted once the last of those modules is ported.
import { DatabaseSync } from 'node:sqlite';

/** Opens tickets.db. Journal mode is left as is. */
export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000'); // wait up to 5 s for another process's write lock, as Python's sqlite3
  return db;
}
