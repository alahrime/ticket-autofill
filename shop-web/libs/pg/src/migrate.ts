// Applies the migrations schema_migrations doesn't list yet, in order, each in its own transaction, as the owner
// role in `ownerUrl`. An advisory lock keeps two runners from racing. Returns the names it applied ([] when the
// database was up to date). The app role must exist: the migrations grant to it.
import pg from 'pg';
import type { Db } from './db.js';
import { MIGRATIONS } from './migrations.js';

/** pg_advisory_lock key: "myopic" as a number, held while migrating. */
const LOCK = 0x6d796f706963;

export async function migrate(ownerUrl: string, appRole = 'myopic_app'): Promise<string[]> {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(appRole)) throw new Error(`bad app role name: ${appRole}`);
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK]);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const applied: string[] = [];
    for (const m of MIGRATIONS) {
      if (done.has(m.name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(m.sql.replaceAll('{{app}}', `"${appRole}"`));
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [m.name]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${m.name} failed: ${(e as Error).message}`, { cause: e });
      }
      applied.push(m.name);
    }
    return applied;
  } finally {
    await client.end(); // ends the session, which frees the advisory lock
  }
}

/**
 * The migrations `db` (any role, the app role included) doesn't list as applied, in order; [] when up to date. With no
 * schema_migrations, or one the role can't read (a database from before 003 granted it), none counts as applied.
 */
export async function pending(db: Db): Promise<string[]> {
  let done: Set<string>;
  try {
    done = new Set((await db.platform((q) => q.rows<{ name: string }>('SELECT name FROM schema_migrations'))).map((r) => r.name));
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code !== '42P01' && code !== '42501') throw e; // 42P01: no such table; 42501: not allowed to read it
    done = new Set();
  }
  // Names in the database that this code doesn't know (newer migrations) are tolerated on purpose: rolling back to older code must still start.
  return MIGRATIONS.map((m) => m.name).filter((name) => !done.has(name));
}
