// Throwaway Postgres databases for tests. TEST_DATABASE_URL is an owner or superuser URL (tools/pg-local.sh prints
// one). prepareTemplate, run once per test run (the api's Jest globalSetup), makes the app role if missing and
// rebuilds myopic_template with every migration; freshDb copies the template into a uniquely named database and
// connects to it as the app role, so row-level security applies as it does for the server.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { nowIso } from '@shop/domain';
import { Db, migrate } from '@shop/pg';

export const TEMPLATE_DB = 'myopic_template';
export const APP_ROLE = 'myopic_app';
export const APP_PASSWORD = 'myopic_app_test';

export type TestDb = {
  /** The test database, as the app role. */
  url: string;
  /** The test database, as the owner (TEST_DATABASE_URL's user). */
  ownerUrl: string;
  /** A pool on `url`. */
  db: Db;
  /** Adds a shop (as the owner) and returns its id; slug defaults to shop-1, shop-2, ... */
  shop(slug?: string): Promise<number>;
  /** Closes the pools and drops the database. */
  drop(): Promise<void>;
};

function ownerBaseUrl(): string {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url) throw new Error('Set TEST_DATABASE_URL (see shop-web/tools/pg-local.sh)');
  return url;
}

/** `url` pointed at `database`, and at another user when given. */
function urlFor(url: string, database: string, user?: { name: string; password: string }): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  return u.toString();
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** Makes the app role if missing (no superuser, no BYPASSRLS), then drops, recreates and migrates the template. */
export async function prepareTemplate(ownerUrl: string): Promise<void> {
  await withClient(ownerUrl, async (c) => {
    const has = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE]);
    if (!has.rowCount) {
      await c.query(`CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS`);
    }
    await c.query(`DROP DATABASE IF EXISTS ${TEMPLATE_DB} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${TEMPLATE_DB}`);
  });
  await migrate(urlFor(ownerUrl, TEMPLATE_DB), APP_ROLE);
}

let made = 0;

/** A new database copied from the migrated template, with a Db on it as the app role. */
export async function freshDb(): Promise<TestDb> {
  const base = ownerBaseUrl();
  const name = `myopic_t_${process.pid}_${++made}_${randomBytes(4).toString('hex')}`;
  await withClient(base, async (c) => {
    for (let tries = 1; ; tries++) {
      try {
        await c.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE_DB}`);
        return;
      } catch (e) {
        // 55006: someone is connected to the template for a moment; anything else (or too long) is real
        if ((e as { code?: string }).code !== '55006' || tries >= 50) throw e;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  });
  const ownerUrl = urlFor(base, name);
  const url = urlFor(base, name, { name: APP_ROLE, password: APP_PASSWORD });
  const db = Db.open(url);
  let owner: pg.Pool | undefined;
  let shops = 0;
  return {
    url,
    ownerUrl,
    db,
    async shop(slug = `shop-${++shops}`) {
      owner ??= new pg.Pool({ connectionString: ownerUrl, max: 1 });
      const r = await owner.query<{ id: number }>(
        'INSERT INTO shops (slug, name, created) VALUES ($1, $2, $3) RETURNING id',
        [slug, `Shop ${slug}`, nowIso()],
      );
      return (r.rows[0] as { id: number }).id;
    },
    async drop() {
      await db.close();
      await owner?.end();
      // A closed pool's connections finish closing a moment later: wait for them rather than kill them (a killed
      // one reports an error nobody handles), and force only connections still open after that.
      await withClient(base, async (c) => {
        for (let tries = 1; ; tries++) {
          try {
            await c.query(`DROP DATABASE IF EXISTS ${name}${tries > 50 ? ' WITH (FORCE)' : ''}`);
            return;
          } catch (e) {
            if ((e as { code?: string }).code !== '55006' || tries > 50) throw e; // 55006: still in use
            await new Promise((r) => setTimeout(r, 20));
          }
        }
      });
    },
  };
}
