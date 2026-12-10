// tickets.db (SQLite): the tables not on Postgres yet (the job map, and what Bill history reads), each made by its
// own module. Tickets, links and our own bills are on Postgres. Deleted once the last of those modules is ported.
import { DatabaseSync } from 'node:sqlite';

/** Opens tickets.db. Journal mode is left as is. */
export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000'); // wait up to 5 s for another process's write lock, as Python's sqlite3
  return db;
}
