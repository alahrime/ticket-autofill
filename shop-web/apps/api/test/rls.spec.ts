// Row-level security: every table with a shop_id is walled off by it, forced, and the app role can't get round it
// (no grants beyond the planned ones, no views or SECURITY DEFINER functions that would run as the owner). sessions
// is walled too, but with no shop set its rows can be read and deleted: a request finds its shop from its token.
// The audit log is walled and append-only. memberships and invites have a no-shop read for the person signing in
// (people.spec.ts).
import { freshDb } from '@shop/pg-testing';
import { Db, type Q } from '../src/pg/db';
import { APPEND_ONLY, SHOP_TABLES } from '../src/pg/migrations';

jest.setTimeout(30_000);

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
  shop_settings: `INSERT INTO shop_settings (shop_id, name, updated) VALUES ($1, 'MADE-UP MOTORS', '${NOW}')`,
  shop_logos: `INSERT INTO shop_logos (shop_id, type, bytes, updated) VALUES ($1, 'image/png', '\\x89504e47'::bytea, '${NOW}')`,
  parts_catalog: `INSERT INTO parts_catalog (shop_id, code, description, aliases, sided, part_price, labor_price, position)
    VALUES ($1, 'BRK', 'BRAKE PADS', '', true, 4999, 8000, 0)`,
  memberships: `WITH p AS (INSERT INTO people (sub, email, name, created)
      VALUES (gen_random_uuid()::text, 'al@example.test', 'Al Fixit', '${NOW}') RETURNING id)
    INSERT INTO memberships (shop_id, id, person_id, role, created) SELECT $1, 1, id, 'admin', '${NOW}' FROM p`,
  invites: `INSERT INTO invites (shop_id, email_norm, role, created, expires) VALUES ($1, 'bo@example.test', 'admin', '${NOW}', '${NOW}')`,
  passkeys: `INSERT INTO passkeys (shop_id, membership_id, credential_id, public_key, counter, label, created)
    VALUES ($1, 1, 'cred-1', '\\x0102'::bytea, 0, 'Phone', '${NOW}')`,
  audit_log: `INSERT INTO audit_log (shop_id, at, actor, action) VALUES ($1, '${NOW}', 'member#1', 'signin.ok')`,
  sessions: `INSERT INTO sessions (token_hash, shop_id, user_id, role, expires, created) VALUES ('tok-' || $1::text, $1::int, 1, 'admin', 4e9, 0)`,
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
    .map((r) => r.table_name);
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
    const del = t.db.withShop(b, (q) => q.run(`DELETE FROM ${table}`));
    if ((APPEND_ONLY as readonly string[]).includes(table)) await expect(del).rejects.toThrow(/permission denied/);
    else expect([table, await del]).toEqual([table, 0]);
  }
  // nothing B tried was kept
  for (const table of shopTables) expect([table, await t.db.withShop(a, (q) => count(q, table))]).toEqual([table, 1]);
});

test('with no shop set, shop tables read as empty (sessions aside: below)', async () => {
  const a = await shopWithRows();
  const one = Db.open(t.url, { max: 1 }); // the same session that just had a shop set
  try {
    await one.withShop(a, (q) => count(q, 'tickets'));
    for (const table of SHOP_TABLES) expect([table, await one.platform((q) => count(q, table))]).toEqual([table, 0]);
  } finally {
    await one.close();
  }
  for (const table of SHOP_TABLES) expect([table, await t.db.platform((q) => count(q, table))]).toEqual([table, 0]);
  expect(shopTables.filter((n) => !(SHOP_TABLES as readonly string[]).includes(n))).toEqual([...APPEND_ONLY, 'sessions']);
});

test('append-only tables: no UPDATE or DELETE grant or policy, and a row with no shop is invisible in a shop', async () => {
  const a = await t.shop();
  expect(APPEND_ONLY).toEqual(['audit_log']);
  for (const table of APPEND_ONLY) {
    const got = await t.db.platform(async (q) => ({
      grants: await q.rows(
        `SELECT p FROM unnest(ARRAY['UPDATE', 'DELETE', 'TRUNCATE']) p WHERE has_table_privilege(current_user, $1, p)`,
        [table],
      ),
      policies: await q.rows('SELECT cmd FROM pg_policies WHERE tablename = $1 ORDER BY cmd', [table]),
    }));
    expect(got).toEqual({ grants: [], policies: [{ cmd: 'INSERT' }, { cmd: 'SELECT' }] });
    await t.db.platform((q) => q.run(`INSERT INTO ${table} (shop_id, at, actor, action) VALUES (NULL, '${NOW}', 'x', 'signin.refused')`));
    expect(await t.db.withShop(a, (q) => count(q, table))).toBe(0);
    expect(await t.db.platform((q) => count(q, table))).toBe(0);
  }
});

test("sessions: a shop never sees, deletes or writes another shop's; with no shop set a token is found and deleted, never added or changed", async () => {
  const a = await t.shop();
  const b = await t.shop();
  const ins = 'INSERT INTO sessions (token_hash, shop_id, user_id, role, expires, created) VALUES ($1, $2, 1, $3, 4e9, 0)';
  await t.db.withShop(a, (q) => q.run(ins, [`a-${a}`, a, 'admin']));
  await t.db.withShop(b, (q) => q.run(ins, [`b-${b}`, b, 'admin']));
  const find = (q: Q, tok: string) => q.rows('SELECT shop_id FROM sessions WHERE token_hash = $1', [tok]);
  const touch = (q: Q, tok: string) => q.run('UPDATE sessions SET last_seen = 1 WHERE token_hash = $1', [tok]);
  // in A's transaction: B's row is invisible, and can't be deleted, updated or added to
  await t.db.withShop(a, async (q) => {
    expect(await find(q, `b-${b}`)).toEqual([]);
    expect(await find(q, `a-${a}`)).toEqual([{ shop_id: a }]);
    expect(await q.run('DELETE FROM sessions WHERE token_hash = $1', [`b-${b}`])).toBe(0);
    expect(await q.run(`DELETE FROM sessions WHERE shop_id = $1`, [b])).toBe(0);
    expect(await touch(q, `b-${b}`)).toBe(0);
    expect(await touch(q, `a-${a}`)).toBe(1); // its own
  });
  await expect(t.db.withShop(a, (q) => q.run(ins, [`x-${b}`, b, 'admin']))).rejects.toThrow(/row-level security/);
  // with no shop set: the token lookup finds either shop's row (that's how a request finds its shop)
  await t.db.platform(async (q) => {
    expect(await find(q, `a-${a}`)).toEqual([{ shop_id: a }]);
    expect(await find(q, `b-${b}`)).toEqual([{ shop_id: b }]);
  });
  await expect(t.db.platform((q) => q.run(ins, [`p-${a}`, a, 'admin']))).rejects.toThrow(/row-level security/);
  expect(await t.db.platform((q) => touch(q, `b-${b}`))).toBe(0);
  expect(await t.db.withPerson(1, 'al@example.test', (q) => touch(q, `b-${b}`))).toBe(0);
  expect(await t.db.withShop(b, (q) => q.rows('SELECT last_seen FROM sessions'))).toEqual([{ last_seen: null }]); // nothing changed it
  expect(await t.db.platform((q) => q.run('DELETE FROM sessions WHERE token_hash = $1', [`b-${b}`]))).toBe(1); // logout
  expect(await t.db.withShop(b, (q) => find(q, `b-${b}`))).toEqual([]);
  expect(await t.db.withShop(a, (q) => find(q, `a-${a}`))).toEqual([{ shop_id: a }]);
});

/** The app role's privileges as migrations 001-007 grant them: nothing more, nothing less. */
const PLANNED = [
  ...SHOP_TABLES.flatMap((table) => ['DELETE', 'INSERT', 'SELECT', 'UPDATE'].map((p) => `${table} ${p}`)),
  ...['rate_limits', 'signins'].flatMap((table) => ['DELETE', 'INSERT', 'SELECT', 'UPDATE'].map((p) => `${table} ${p}`)),
  'audit_log INSERT',
  'audit_log SELECT',
  'people INSERT',
  'people SELECT',
  'people UPDATE',
  'schema_migrations SELECT',
  'sessions DELETE',
  'sessions INSERT',
  'sessions SELECT',
  'sessions UPDATE',
  'shops SELECT',
].sort();

test("the app role's privileges on tables, columns and sequences are exactly the planned ones; PUBLIC has none", async () => {
  const got = await t.db.platform(async (q) => ({
    relations: (
      await q.rows<{ g: string }>(
        `SELECT c.relname || ' ' || a.privilege_type AS g
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a
         WHERE n.nspname = 'public' AND a.grantee = 'myopic_app'::regrole`,
      )
    )
      .map((r) => r.g)
      .sort(),
    columns: await q.rows(
      `SELECT c.relname, t.attname FROM pg_attribute t JOIN pg_class c ON c.oid = t.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(t.attacl) a
       WHERE n.nspname = 'public' AND a.grantee IN ('myopic_app'::regrole, 0)`,
    ),
    public: await q.rows(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a
       WHERE n.nspname = 'public' AND a.grantee = 0`,
    ),
  }));
  expect(got).toEqual({ relations: PLANNED, columns: [], public: [] });
});

test('public has no views that run as their owner and no SECURITY DEFINER functions', async () => {
  const got = await t.db.platform(async (q) => ({
    views: await q.rows(
      `SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND (c.relkind = 'm'
         OR (c.relkind = 'v' AND NOT coalesce('security_invoker=true' = ANY(c.reloptions), false)
                             AND NOT coalesce('security_invoker=on' = ANY(c.reloptions), false)))`,
    ),
    definers: await q.rows(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef`,
    ),
  }));
  expect(got).toEqual({ views: [], definers: [] });
});
