// The Postgres foundation: Db's transactions, the migration runner and the test seed for old bills. Each file gets
// its own database, copied from the template globalSetup (test/pg-setup.ts) migrated.
import pg from 'pg';
import { freshDb, seedLegacy } from '@shop/pg-testing';
import { runMigrateCommand } from '../src/cli';
import { Db } from '../src/pg/db';
import { migrate, pending } from '../src/pg/migrate';
import { MIGRATIONS } from '../src/pg/migrations';

jest.setTimeout(30_000);

let t: Awaited<ReturnType<typeof freshDb>>;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(() => t?.drop());

const setting = "SELECT current_setting('app.shop_id', true) AS s";

test('withShop sets app.shop_id only inside its transaction', async () => {
  const shop = await t.shop();
  const one = Db.open(t.url, { max: 1 }); // one connection: the next call runs on the same session
  try {
    const inside = await one.withShop(shop, (q) => q.one<{ s: string | null }>(setting));
    expect(inside?.s).toBe(String(shop));
    const after = await one.platform((q) => q.one<{ s: string | null }>(setting));
    expect(after?.s ?? '').toBe('');
  } finally {
    await one.close();
  }
});

test("an idle connection that drops is reported to Db.open's onError, and the pool goes on", async () => {
  const errors: Error[] = [];
  const one = Db.open(t.url, { max: 1, onError: (e) => void errors.push(e) });
  try {
    const pid = (await one.platform((q) => q.one<{ pid: number }>('SELECT pg_backend_pid() AS pid')))?.pid;
    await asOwner(t.ownerUrl, `SELECT pg_terminate_backend(${Number(pid)})`);
    for (let i = 0; i < 50 && !errors.length; i++) await new Promise((ok) => setTimeout(ok, 20));
    expect(errors.map((e) => (e as { code?: string }).code)).toEqual(['57P01']); // admin_shutdown
    expect(await one.platform((q) => q.one('SELECT 1 AS n'))).toEqual({ n: 1 }); // a new connection
  } finally {
    await one.close();
  }
});

test('a throw inside withShop rolls everything back', async () => {
  const shop = await t.shop();
  const boom = new Error('boom');
  await expect(
    t.db.withShop(shop, async (q) => {
      const n = await q.run(
        `INSERT INTO tickets (shop_id, id, status, data, updated) VALUES ($1, 1, 'open', '{}', '2026-12-10T09:00:00')`,
        [shop],
      );
      expect(n).toBe(1);
      throw boom;
    }),
  ).rejects.toBe(boom);
  const rows = await t.db.withShop(shop, (q) => q.rows('SELECT id FROM tickets'));
  expect(rows).toEqual([]);
});

test('a failed statement caught inside withShop or platform still fails the call, and nothing is kept', async () => {
  const shop = await t.shop();
  const insert = `INSERT INTO tickets (shop_id, id, status, data, updated) VALUES ($1, 7, 'open', '{}', '2026-12-10T09:00:00')`;
  await expect(
    t.db.withShop(shop, async (q) => {
      await q.run(insert, [shop]);
      await q.run(insert, [shop]).catch(() => 0); // duplicate key, swallowed: the transaction is aborted
      return 'ok';
    }),
  ).rejects.toThrow(/rolled back/);
  expect(await t.db.withShop(shop, (q) => q.rows('SELECT id FROM tickets'))).toEqual([]);

  // platform: a session row (made in its shop: sessions takes no writes without one) deleted, then a failed statement
  const token = `tok-${shop}`;
  const session = `INSERT INTO sessions (token_hash, shop_id, user_id, role, expires, created) VALUES ($1, $2, 1, 'admin', 0, 0)`;
  await t.db.withShop(shop, (q) => q.run(session, [token, shop]));
  await expect(
    t.db.platform(async (q) => {
      expect(await q.run('DELETE FROM sessions WHERE token_hash = $1', [token])).toBe(1);
      await q.run('SELECT 1 / 0').catch(() => 0); // swallowed: the transaction is aborted
      return 'ok';
    }),
  ).rejects.toThrow(/rolled back/);
  expect(await t.db.platform((q) => q.rows('SELECT token_hash FROM sessions WHERE token_hash = $1', [token]))).toEqual([
    { token_hash: token },
  ]); // the delete wasn't kept
});

test('migrate is idempotent', async () => {
  expect(await migrate(t.ownerUrl)).toEqual([]);
});

/** `sql` on `url` as the owner. */
async function asOwner(url: string, sql: string): Promise<void> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}

test('pending: what schema_migrations lacks, read as the app role; all of them when it is missing or unreadable', async () => {
  const d = await freshDb();
  try {
    expect(await pending(d.db)).toEqual([]);
    await asOwner(d.ownerUrl, "DELETE FROM schema_migrations WHERE name = '002_own_bill_deletions_seq'");
    expect(await pending(d.db)).toEqual(['002_own_bill_deletions_seq']);
    await asOwner(d.ownerUrl, 'REVOKE SELECT ON schema_migrations FROM myopic_app'); // a database from before 003
    expect(await pending(d.db)).toEqual(MIGRATIONS.map((m) => m.name));
    await asOwner(d.ownerUrl, 'DROP TABLE schema_migrations');
    expect(await pending(d.db)).toEqual(MIGRATIONS.map((m) => m.name));
  } finally {
    await d.drop();
  }
});

test('the migrate command: applies what is missing as the owner, then has nothing to do; no DATABASE_OWNER_URL: exit 1', async () => {
  const d = await freshDb();
  const out: string[] = [];
  const io = { out: (x: string) => void out.push(x), prompt: () => Promise.reject(new Error('no prompts')) };
  try {
    expect(await runMigrateCommand(io, '')).toBe(1);
    expect(out.pop()).toBe('Set DATABASE_OWNER_URL to the Postgres database (as its owner) to migrate it.');
    await asOwner(d.ownerUrl, "DELETE FROM schema_migrations WHERE name = '003_schema_migrations_readable'");
    expect(await runMigrateCommand(io, d.ownerUrl)).toBe(0);
    expect(out.pop()).toBe('Applied 003_schema_migrations_readable.');
    expect(await runMigrateCommand(io, d.ownerUrl)).toBe(0);
    expect(out.pop()).toBe('The database is up to date; nothing applied.');
    expect(await pending(d.db)).toEqual([]);
  } finally {
    await d.drop();
  }
});

test('seedLegacy fills the derived columns as the v1 import did', async () => {
  const shop = await t.shop();
  await seedLegacy(
    t.db,
    shop,
    [
      {
        no: '9000001', date: '2026-11-20', name: 'JANE  Q DOE', phone: '(555) 010-0000', plate: 'XKS-4827', vehicle: '19 Cadillac XT5 Sport',
        total: 25000, lines: [{ code: 'BRK', desc: 'BRAKE PADS', qty: 1.5, unit: 3333 }, { code: 'LAB', desc: 'LABOR', qty: 1, unit: 10000, kind: 'labor' }],
      },
      { no: '9000002', date: null, name: 'SAM', phone: '', plate: '', vehicle: 'MYSTERY CAR', total: 0, lines: [], first: 'S', last: 'AM' },
    ],
    { vehicles: { CADILLAC: { XT5: [2017, 2027] } } },
  );
  const got = await t.db.withShop(shop, async (q) => ({
    invoices: await q.rows(
      `SELECT invoice_no, "date", name, "first", "last", phone, plate, plate_norm, parts, labor, total, gone_at, source
       FROM legacy_invoices ORDER BY invoice_no`,
    ),
    lines: await q.rows(
      'SELECT invoice_no, line_no, kind, qty, unit, amount, vehicle, year, make, model, trim FROM legacy_lines ORDER BY invoice_no, line_no',
    ),
    imports: await q.rows('SELECT ok, tries, invoices, lines, added, changed, gone FROM legacy_imports'),
  }));
  expect(got.invoices).toEqual([
    {
      invoice_no: '9000001', date: '2026-11-20', name: 'JANE  Q DOE', first: 'JANE Q', last: 'DOE', phone: '5550100000', plate: 'XKS-4827',
      plate_norm: 'XKS4827', parts: 5000, labor: 10000, total: 25000, gone_at: '', source: 'invomax',
    },
    {
      invoice_no: '9000002', date: '', name: 'SAM', first: 'S', last: 'AM', phone: '', plate: '', plate_norm: '', parts: 0, labor: 0,
      total: 0, gone_at: '', source: 'invomax',
    },
  ]);
  expect(got.lines).toEqual([
    { invoice_no: '9000001', line_no: 1, kind: 'part', qty: 1.5, unit: 3333, amount: 5000, vehicle: '19 Cadillac XT5 Sport', year: 2019, make: 'CADILLAC', model: 'XT5', trim: 'Sport' },
    { invoice_no: '9000001', line_no: 2, kind: 'labor', qty: 1, unit: 10000, amount: 10000, vehicle: '19 Cadillac XT5 Sport', year: 2019, make: 'CADILLAC', model: 'XT5', trim: 'Sport' },
  ]);
  expect(got.imports).toEqual([{ ok: 1, tries: 1, invoices: 2, lines: 2, added: 2, changed: 0, gone: 0 }]);
});

test('006 adds the catalog position to a table that already has rows (they read as position 0)', async () => {
  const d = await freshDb();
  try {
    const shop = await d.shop();
    // the database as 005 left it, with a catalog row in it
    await asOwner(d.ownerUrl, "ALTER TABLE parts_catalog DROP COLUMN position; DELETE FROM schema_migrations WHERE name = '006_parts_catalog_position'");
    await d.db.withShop(shop, (q) =>
      q.run("INSERT INTO parts_catalog (shop_id, code, description) VALUES (current_setting('app.shop_id')::int, 'ZQ1', 'MADE-UP PART')"),
    );
    expect(await migrate(d.ownerUrl)).toEqual(['006_parts_catalog_position']);
    expect(await d.db.withShop(shop, (q) => q.rows('SELECT code, position FROM parts_catalog'))).toEqual([{ code: 'ZQ1', position: 0 }]);
    // and a new row must give its own
    await expect(
      d.db.withShop(shop, (q) => q.run("INSERT INTO parts_catalog (shop_id, code) VALUES (current_setting('app.shop_id')::int, 'ZQ2')")),
    ).rejects.toThrow(/position/);
  } finally {
    await d.drop();
  }
});

test('007 adds the sign-in tables to a database that already has rows', async () => {
  const d = await freshDb();
  try {
    const shop = await d.shop();
    // the database as 006 left it, with a user, their session and the shop's counter in it
    await asOwner(
      d.ownerUrl,
      `DROP TABLE audit_log, signins, rate_limits, passkeys, invites, memberships, people;
       ALTER TABLE sessions DROP COLUMN person_id, DROP COLUMN confirmed_at, DROP COLUMN last_seen,
         DROP COLUMN challenge, DROP COLUMN challenge_at;
       REVOKE UPDATE ON sessions FROM myopic_app;
       DELETE FROM schema_migrations WHERE name = '007_sign_in'`,
    );
    await d.db.withShop(shop, async (q) => {
      await q.run('INSERT INTO shop_counters (shop_id, next_user) VALUES ($1, 5)', [shop]);
      await q.run("INSERT INTO users (shop_id, id, name, role, hash, created) VALUES ($1, 4, 'Al Fixit', 'admin', 'x', '')", [shop]);
      await q.run("INSERT INTO sessions (token_hash, shop_id, user_id, role, expires, created) VALUES ('old', $1, 4, 'admin', 4e9, 0)", [shop]);
    });
    expect(await migrate(d.ownerUrl)).toEqual(['007_sign_in']);
    await d.db.withShop(shop, async (q) => {
      expect(await q.rows('SELECT token_hash, user_id, person_id, confirmed_at, last_seen, challenge, challenge_at FROM sessions')).toEqual([
        { token_hash: 'old', user_id: 4, person_id: null, confirmed_at: null, last_seen: null, challenge: null, challenge_at: null },
      ]);
      expect(await q.run('UPDATE sessions SET last_seen = 1, challenge = $1, challenge_at = 2', ['made-up'])).toBe(1);
      expect(await q.rows('SELECT id, name FROM users')).toEqual([{ id: 4, name: 'Al Fixit' }]);
      expect(await q.rows('SELECT next_user FROM shop_counters')).toEqual([{ next_user: 5 }]);
      expect(await q.rows('SELECT id FROM memberships')).toEqual([]);
    });
  } finally {
    await d.drop();
  }
});
