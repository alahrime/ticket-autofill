// Row-level security: every shop-owned table is walled off by shop_id, forced, and the app role can't get round it.
// sessions is the one platform table with a shop_id: a request reads it to find its shop before any shop is set.
import { freshDb } from '@shop/pg-testing';
import { Db, type Q } from '../src/pg/db';

jest.setTimeout(30_000);

const PLATFORM_WITH_SHOP_ID = ['sessions'];
const NOW = '2026-12-10T09:00:00';

/** One made-up row per shop table, for shop $1. */
const ROWS: Record<string, string> = {
  users: `INSERT INTO users (shop_id, id, name, role, hash, created) VALUES ($1, 1, 'Al Fixit', 'mechanic', 'x', '${NOW}')`,
  tickets: `INSERT INTO tickets (shop_id, id, status, data, updated) VALUES ($1, 1, 'open', '{"a": 1}', '${NOW}')`,
  shop_counters: 'INSERT INTO shop_counters (shop_id) VALUES ($1)',
  invoice_finals: `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by) VALUES ($1, 1, '9000001', 'typed', '${NOW}', 'admin#1')`,
  invoice_unlinked: `INSERT INTO invoice_unlinked (shop_id, ticket_id, invoice_no) VALUES ($1, 1, '9000002')`,
  own_bill_revisions: `INSERT INTO own_bill_revisions (shop_id, invoice_no, revision, snapshot, at, "by") VALUES ($1, '1', 1, '{}', '${NOW}', 'admin#1')`,
  own_bill_counter: `INSERT INTO own_bill_counter (shop_id, next_no, confirmed_at, confirmed_by) VALUES ($1, 1, '${NOW}', 'admin#1')`,
  own_bill_deletions: `INSERT INTO own_bill_deletions (shop_id, invoice_no, ticket_id, deleted_at, deleted_by, total, reason) VALUES ($1, '2', 1, '${NOW}', 'admin#1', 0, 'test')`,
  job_map: `INSERT INTO job_map (shop_id, im_code, job, made_by, made_at) VALUES ($1, 'BRK', 'brakes', 'admin#1', '${NOW}')`,
  legacy_invoices: `INSERT INTO legacy_invoices (shop_id, invoice_no, "date", "key", name, "first", "last", phone, plate, address, parts, labor,
      supplies, discount, deposit, tax, total, balance, tax_rate, hash, lines_hash, first_seen, updated_at)
    VALUES ($1, '9000001', '2026-11-20', '', 'JANE DOE', 'JANE', 'DOE', '', '', '', 0, 0, 0, 0, 0, 0, 0, 0, 0, '', '', '${NOW}', '${NOW}')`,
  legacy_lines: `INSERT INTO legacy_lines (shop_id, invoice_no, line_no, code, description, kind, qty, unit, amount, vehicle, make, model, trim)
    VALUES ($1, '9000001', 1, 'BRK', 'BRAKE PADS', 'part', 1, 100, 100, '', '', '', '')`,
  legacy_imports: `INSERT INTO legacy_imports (shop_id, started, finished, ok, tries, invoices, lines, added, changed, gone)
    VALUES ($1, '${NOW}', '${NOW}', 1, 1, 0, 0, 0, 0, 0)`,
};

let t: Awaited<ReturnType<typeof freshDb>>;
let shopTables: string[];
beforeAll(async () => {
  t = await freshDb();
  shopTables = (
    await t.db.platform((q) =>
      q.rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.columns
         WHERE table_schema = 'public' AND column_name = 'shop_id' ORDER BY table_name`,
      ),
    )
  )
    .map((r) => r.table_name)
    .filter((n) => !PLATFORM_WITH_SHOP_ID.includes(n));
});
afterAll(() => t?.drop());

const count = async (q: Q, table: string): Promise<number> =>
  (await q.one<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))?.n ?? -1;

/** Shop A with one row in every shop table. */
async function shopWithRows(): Promise<number> {
  const a = await t.shop();
  await t.db.withShop(a, async (q) => {
    for (const table of shopTables) await q.run(ROWS[table] as string, [a]);
  });
  return a;
}

test('every shop table has a sample row here', () => {
  expect(shopTables.length).toBeGreaterThan(0);
  expect(Object.keys(ROWS).sort()).toEqual(shopTables);
});

test('every table with a shop_id column has RLS enabled and forced', async () => {
  const rows = await t.db.platform((q) =>
    q.rows<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1) ORDER BY c.relname`,
      [shopTables],
    ),
  );
  expect(rows.map((r) => r.relname)).toEqual(shopTables);
  for (const r of rows) expect(r).toEqual({ relname: r.relname, relrowsecurity: true, relforcerowsecurity: true });
});

test('the app role owns nothing and cannot bypass RLS', async () => {
  const got = await t.db.platform(async (q) => ({
    me: (await q.one<{ u: string }>('SELECT current_user AS u'))?.u,
    role: await q.one(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'myopic_app'`),
    owned: (
      await q.one<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'myopic_app'`,
      )
    )?.n,
  }));
  expect(got).toEqual({ me: 'myopic_app', role: { rolsuper: false, rolbypassrls: false }, owned: 0 });
});

test("a shop sees none of another shop's rows in any shop table", async () => {
  const a = await shopWithRows();
  const b = await t.shop();
  for (const table of shopTables) expect([table, await t.db.withShop(a, (q) => count(q, table))]).toEqual([table, 1]);
  for (const table of shopTables) expect([table, await t.db.withShop(b, (q) => count(q, table))]).toEqual([table, 0]);
  for (const table of shopTables) {
    await expect(t.db.withShop(b, (q) => q.run(ROWS[table] as string, [a]))).rejects.toThrow(/row-level security/);
  }
  // nothing B tried was kept
  for (const table of shopTables) expect([table, await t.db.withShop(a, (q) => count(q, table))]).toEqual([table, 1]);
});

test('with no shop set, shop tables read as empty', async () => {
  const a = await shopWithRows();
  const one = Db.open(t.url, { max: 1 }); // the same session that just had a shop set
  try {
    await one.withShop(a, (q) => count(q, 'tickets'));
    for (const table of shopTables) expect([table, await one.platform((q) => count(q, table))]).toEqual([table, 0]);
  } finally {
    await one.close();
  }
  for (const table of shopTables) expect([table, await t.db.platform((q) => count(q, table))]).toEqual([table, 0]);
});
