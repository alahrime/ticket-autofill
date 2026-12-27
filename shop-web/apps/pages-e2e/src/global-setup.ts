// Starts the fake Google (@shop/oidc-testing) with every made-up person of every shop, and the built shop server
// (apps/api/dist/main.js) on a fresh Postgres database (from TEST_DATABASE_URL, as the api tests do; DATABASE_URL then
// points every server this run starts at it, and OIDC_ISSUER and the made-up Google client at the fake, technicians'
// sign-in on) and a fresh temp SHOP_ROOT: a copy of web/ and vehicles.json, the admin app built into the temp root
// (shop-web/apps/admin-app/dist there, where config.app looks), the admin and two technicians invited with the
// server's own `invite` command and signed in through the Google flow, Bill history's made-up data (two old InvoMax
// bills seeded into the main shop's legacy_invoices, and two filled XKS-4827 tickets, one linked), and the main shop's
// settings and parts catalog (the repo's parts.csv) loaded with the server's `shop-setup` command. Returns the teardown.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type APIRequestContext, request } from '@playwright/test';
import { V1_NOTICE } from '@shop/domain';
import { startFakeGoogle } from '@shop/oidc-testing';
import { freshDb, prepareTemplate, seedLegacy, type TestDb } from '@shop/pg-testing';
import { account, ADMIN, BASE, NEWCOMER, PORT, SHOP_NAME, SHOPS, type ShopSlug, signIn, TECHS } from './shop';

export const REPO = resolve(__dirname, '../../../..'); // the folder holding web/
export const MAIN = resolve(__dirname, '../../api/dist/main.js');
const SHOP_WEB = resolve(__dirname, '../../..');
const VITE = join(SHOP_WEB, 'node_modules', 'vite', 'bin', 'vite.js');

/** Local YYYY-MM-DD, `days` from today. */
function day(days = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** A v1 InvoMax link of shop `shopId`, as the old linking made it, straight into invoice_finals. */
function linkOldBill(pg: TestDb, shopId: number, ticketId: number, invoiceNo: string): Promise<number> {
  return pg.db.withShop(shopId, (q) =>
    q.run(
      `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by)
       VALUES ($1, $2, $3, 'invomax', $4, 'auto')`,
      [shopId, ticketId, invoiceNo, `${day()}T09:00:00`],
    ),
  );
}

/** Shop 1's Oil Change lines (its owner's prices), as its setup file gives them. */
export const SHOP1_OIL_CHANGE = [
  { kind: 'labor', desc: 'OIL CHANGE', qty: 1, price: null, labor: null },
  { kind: 'part', desc: 'OIL FILTER', qty: 1, price: 19.99, labor: null },
  { kind: 'part', desc: 'FULLY SYNTHETIC OIL', qty: 5, price: 12.99, labor: null },
];

/**
 * Sets shop `slug`'s settings with the server's own `shop-setup` command, from a shop-settings.json in v1's format
 * (and `partsCsv` as its parts.csv, when given) written to a temp folder (removed after), on the run's database
 * (env's DATABASE_URL).
 */
export function setupShop(
  slug: string,
  settings: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
  partsCsv?: string,
): void {
  const folder = mkdtempSync(join(tmpdir(), 'shop-setup-e2e-'));
  try {
    writeFileSync(join(folder, 'shop-settings.json'), JSON.stringify(settings));
    if (partsCsv !== undefined) writeFileSync(join(folder, 'parts.csv'), partsCsv);
    const r = spawnSync(process.execPath, [MAIN, 'shop-setup', '--shop', slug, folder], { env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`shop-setup failed: ${r.stdout} ${r.stderr}`);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * Invites `name` (account(shop, name)'s email) to shop `slug` with the server's own `invite` command, on the run's
 * database (env's DATABASE_URL).
 */
export function invite(slug: ShopSlug, name: string, role: 'admin' | 'technician', env: NodeJS.ProcessEnv = process.env): void {
  const r = spawnSync(process.execPath, [MAIN, 'invite', '--shop', slug, account(slug, name).email, '--role', role], { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`invite failed: ${r.stdout} ${r.stderr}`);
}

/** Where config.app looks for the built admin app under a shop root. */
export const appDist = (root: string): string => join(root, 'shop-web', 'apps', 'admin-app', 'dist');

/** apps/admin-app built straight into the temp root (the repo's own dist/ is left alone). */
function buildAdminApp(root: string): void {
  const out = appDist(root);
  const r = spawnSync(process.execPath, [VITE, 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: join(SHOP_WEB, 'apps', 'admin-app'),
    encoding: 'utf8',
  });
  if (r.status !== 0 || !existsSync(join(out, 'index.html'))) throw new Error(`admin-app build failed: ${r.stdout} ${r.stderr}`);
}

type Api = (path: string, body?: unknown) => Promise<unknown>;

/** A request context on the main shop signed in as `name`. */
async function signedIn(role: 'admin' | 'mechanic', name: string): Promise<APIRequestContext> {
  const ctx = await request.newContext({ baseURL: BASE });
  await signIn(ctx, role, name);
  return ctx;
}

/** A filled ticket for Jane Testcase's XKS-4827 (BRAKE PADS: $100 parts, $50 labor) -> its id. */
async function filledTicket(api: Api, request: string): Promise<number> {
  let t = (await api('/api/tickets', {
    first: 'Jane',
    last: 'Testcase',
    phone: '(555)010-0000',
    year: '2019',
    make: 'Cadillac',
    model: 'XT5',
    plate: 'XKS-4827',
    request,
    mechanic: 'Al Fixit',
    lines: [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }],
  })) as { id: number; version: number };
  for (const to of ['approved', 'filled'])
    t = (await api(`/api/tickets/${t.id}/move`, { version: t.version, to })) as { id: number; version: number };
  return t.id;
}

/**
 * Until the server we spawned is the one answering: it printed its own "Serving on" (only after its listen
 * succeeded) and is still running. Something else already on the port makes ours exit: that fails here.
 */
async function waitUp(server: ChildProcess, output: () => string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(`the shop server stopped (port ${PORT} in use?): ${output()}`);
    if (output().includes('Serving on')) {
      try {
        if ((await fetch(BASE + '/')).ok && server.exitCode === null) return;
      } catch {
        // not answering yet
      }
    }
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error(`the shop server didn't start on ${BASE}: ${output()}`);
}

/** A new database copied from a freshly migrated template, with the run's shops in it, and the main shop's id. */
async function shopsDb(): Promise<{ pg: TestDb; main: number }> {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url) throw new Error('Set TEST_DATABASE_URL (see shop-web/tools/pg-local.sh)');
  await prepareTemplate(url);
  const pg = await freshDb();
  try {
    const ids: Record<string, number> = {};
    for (const slug of Object.values(SHOPS)) ids[slug] = await pg.shop(slug);
    return { pg, main: ids[SHOPS.main] as number };
  } catch (e) {
    await pg.drop();
    throw e;
  }
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  if (!existsSync(MAIN)) throw new Error(`${MAIN} is missing: run npx nx run api:build`);
  const { pg, main } = await shopsDb();
  const google = await startFakeGoogle().catch(async (e: unknown) => {
    await pg.drop();
    throw e;
  });
  for (const shop of Object.values(SHOPS)) for (const name of [ADMIN, ...TECHS, NEWCOMER]) google.addAccount(account(shop, name));
  // the workers see these too: every server this run starts uses this database and signs in through the fake Google
  process.env['DATABASE_URL'] = pg.url;
  process.env['OIDC_ISSUER'] = google.issuer;
  process.env['GOOGLE_CLIENT_ID'] = 'made-up-client-id';
  process.env['GOOGLE_CLIENT_SECRET'] = 'made-up-client-secret';
  process.env['MYOPIC_TECH_SIGNIN'] = 'on'; // so the technician pages stay tested
  const root = mkdtempSync(join(tmpdir(), 'shop-pages-e2e-'));
  try {
    buildAdminApp(root);
  } catch (e) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    await pg.drop();
    await google.stop();
    throw e;
  }
  process.env['PAGES_E2E_APP'] = appDist(root); // the workers see it: a spec's own shop copies the built app
  cpSync(join(REPO, 'web'), join(root, 'web'), { recursive: true });
  copyFileSync(join(REPO, 'vehicles.json'), join(root, 'vehicles.json'));
  // The old InvoMax bills, made up, as v1's import stored them (plate already a key), in the main shop's legacy_invoices.
  // Job mapping gets more unmapped groups from the second LABOR lines (generic: one group per description's words).
  const JANE = { name: 'JANE DOE', phone: '(555)010-0000', plate: 'XKS4827', vehicle: '' };
  await seedLegacy(pg.db, main, [
    { no: '9000001', date: '2026-11-20', ...JANE, parts: 12000, labor: 9000, total: 21000, lines: [
      { code: 'LABOR', desc: 'REPLACE FRONT PADS', kind: 'labor', qty: 1, unit: 9000 },
      { code: 'LABOR', desc: 'REPLACE REAR BRAKE PADS', kind: 'labor', qty: 1, unit: 8000 },
    ] },
    // two days before the tickets are filled: an old bill no ticket is linked to
    { no: '9000002', date: day(-2), ...JANE, parts: 10000, labor: 5000, total: 15000, lines: [
      { code: 'PADS', desc: 'BRAKE PAD SET', kind: 'part', qty: 1, unit: 10000 },
      { code: 'LABOR', desc: 'REPLACE FRONT PADS', kind: 'labor', qty: 1, unit: 9000 },
    ] },
  ]);
  const env = { ...process.env, SHOP_ROOT: root, SHOP_PORT: String(PORT), APP_ORIGIN: BASE };
  // The main shop's settings, as its owner loads them: a made-up header, two names-only technicians (one new, one an
  // account already has: listed once), v1's notice and shop 1's Oil Change lines; and the repo's parts.csv as its
  // catalog (the hints and the suggestions' catalog prices).
  setupShop(SHOPS.main, {
    shop: { name: SHOP_NAME, address: ['100 MAIN ST', 'ANYTOWN, ST 00000'], phone: '(555)010-0000', hours: 'MON-FRI 8-5' },
    technicianNames: ['TEST TECH ONE', ' al fixit '],
    billNotice: V1_NOTICE,
    oilChange: SHOP1_OIL_CHANGE,
  }, env, readFileSync(join(REPO, 'parts.csv'), 'utf8'));

  invite(SHOPS.main, ADMIN, 'admin', env);
  for (const name of TECHS) invite(SHOPS.main, name, 'technician', env);

  const server = spawn(process.execPath, [MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  server.stdout.on('data', (c: Buffer) => (output += c.toString()));
  server.stderr.on('data', (c: Buffer) => (output += c.toString()));
  const exited = new Promise<void>((ok) => server.once('exit', () => ok()));
  try {
    await waitUp(server, () => output);
    // each first sign-in accepts its invite: the technicians are members (and on the desk's list) from here on
    for (const name of TECHS) await (await signedIn('mechanic', name)).dispose();
    const admin = await signedIn('admin', ADMIN);
    const api: Api = async (path, body) => {
      const r = body === undefined ? await admin.get(path) : await admin.post(path, { data: body });
      if (!r.ok()) throw new Error(`${path}: ${r.status()} ${await r.text()}`);
      return r.json();
    };
    // Bill history: one XKS-4827 ticket linked to bill 9000001 (a v1 link, written straight into Postgres: nothing
    // makes one now), one with no bill
    const linked = await filledTicket(api, 'brakes squeak (linked)');
    await linkOldBill(pg, main, linked, '9000001');
    await filledTicket(api, 'brakes squeak (no bill)');
    await admin.dispose();
  } catch (e) {
    server.kill();
    await exited;
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    await pg.drop();
    await google.stop();
    throw e;
  }

  return async () => {
    server.kill();
    await exited;
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    await pg.drop();
    await google.stop();
  };
}
