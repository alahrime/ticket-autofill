// The Shop settings page end to end, on its own shop (made-up details, own server on a spare port and temp root):
// a new bill header prints on the next bill while an older bill's reprint keeps the header it was made with, and
// the desk's Oil Change button follows the shop's Oil Change lines (none: no button). window.print is stubbed.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { V1_NOTICE } from '@shop/domain';
import { MAIN, REPO, SHOP1_OIL_CHANGE, setupShop } from './global-setup';
import { ADMIN, PASSWORD, PINS, SHOPS, car, createTicket, moveTicket, signIn } from './shop';

const SHOP = { name: 'FIRST NAME MOTORS', address: ['1 MADE-UP RD', 'NOWHERE, ST 00000'], phone: '(555)010-0077', hours: 'MON-FRI 9-5' };

let root = '';
let base = '';
let server: ChildProcess | null = null;
let exited: Promise<void> = Promise.resolve();

/** A spare 127.0.0.1 port, free a moment ago. */
async function sparePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok, fail) => {
    s.once('error', fail);
    s.listen({ host: '127.0.0.1', port: 0 }, ok);
  });
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((ok) => s.close(() => ok()));
  return port;
}

/** The settings shop: its root (the built app, web/), its settings as the owner loads them, the admin, the server. */
async function startShop(): Promise<void> {
  const port = await sparePort();
  base = `http://127.0.0.1:${port}`;
  root = mkdtempSync(join(tmpdir(), 'shop-settings-e2e-'));
  const app = process.env['PAGES_E2E_APP'];
  if (!app || !existsSync(join(app, 'index.html'))) throw new Error('the built admin app is missing (global-setup)');
  cpSync(app, join(root, 'shop-web', 'apps', 'admin-app', 'dist'), { recursive: true });
  cpSync(join(REPO, 'web'), join(root, 'web'), { recursive: true });
  cpSync(join(REPO, 'vehicles.json'), join(root, 'vehicles.json'));
  const env = { ...process.env, SHOP_ROOT: root, SHOP_PORT: String(port), MYOPIC_SHOP: SHOPS.settings };
  setupShop(SHOPS.settings, { shop: SHOP, billNotice: V1_NOTICE, oilChange: SHOP1_OIL_CHANGE }, env);
  const made = spawnSync(process.execPath, [MAIN, 'admin', ADMIN], { env, input: `${PASSWORD}\n${PASSWORD}\n`, encoding: 'utf8' });
  if (made.status !== 0) throw new Error(`admin command failed: ${made.stdout} ${made.stderr}`);
  const child = spawn(process.execPath, [MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server = child;
  let output = '';
  child.stdout?.on('data', (c: Buffer) => (output += c.toString()));
  child.stderr?.on('data', (c: Buffer) => (output += c.toString()));
  exited = new Promise<void>((ok) => child.once('exit', () => ok()));
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`the settings shop stopped (port ${port} in use?): ${output}`);
    if (output.includes('Serving on')) break;
    if (i > 150) throw new Error(`the settings shop didn't start: ${output}`);
    await new Promise((ok) => setTimeout(ok, 100));
  }
}

/** A context on the settings shop, signed in as its admin, with window.print stubbed and counted. */
async function adminContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: base, locale: 'en-US' });
  await context.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed += 1;
    };
  });
  await signIn(context.request, 'admin', ADMIN);
  return context;
}

/** The new tab the click opens, once it shows bill `no` (any 7 digits by default) and has called print. */
async function printTab(context: BrowserContext, click: () => Promise<void>, no = String.raw`\d{7}`): Promise<Page> {
  const before = new Set(context.pages());
  const url = new RegExp(`/bills/${no}/print(\\?|$)`);
  await click();
  let found: Page | undefined;
  await expect
    .poll(() => (found = context.pages().find((p) => !before.has(p) && !p.isClosed() && url.test(p.url()))) !== undefined)
    .toBe(true);
  const tab = found as Page;
  await expect(tab.locator('.copy').first().getByText(/INVOICE : \d{7}/)).toBeVisible();
  await expect.poll(() => tab.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  return tab;
}

/** An approved ticket of Al Fixit's with one line, ready for Approve & print. */
const approved = async (context: BrowserContext) =>
  moveTicket(
    context.request,
    await createTicket(context.request, { ...car(), mechanic: 'Al Fixit', lines: [{ desc: 'TEST PART SET', qty: 1, price: 10, labor: 5 }] }),
    'approved',
  );

/** The shop's settings as an edit (the admin's fields and the version), with `over` on top. */
async function saveSettings(context: BrowserContext, over: Record<string, unknown>): Promise<void> {
  const s = (await (await context.request.get('/api/settings')).json()) as Record<string, unknown>;
  const { name, address, phone, hours, technicianNames, billNotice, oilChange, version } = s;
  const r = await context.request.put('/api/settings', { data: { name, address, phone, hours, technicianNames, billNotice, oilChange, version, ...over } });
  expect(r.status(), await r.text()).toBe(200);
}

test.describe('Shop settings', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ browser }) => {
    await startShop();
    const context = await adminContext(browser);
    const u = await context.request.post('/api/users', { data: { name: 'Al Fixit', role: 'mechanic', secret: PINS['Al Fixit'] } });
    expect(u.status(), await u.text()).toBeLessThan(300);
    // the first number confirmed up front: Approve & print goes straight to the print tab
    const first = await context.request.post('/api/own-bills/first-number', { data: { invoice_no: '1000000' } });
    expect(first.status(), await first.text()).toBe(204);
    await context.close();
  });

  test.afterAll(async () => {
    server?.kill();
    await exited;
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  test("a new bill header prints on the next bill; an older bill's reprint keeps its own", async ({ browser }) => {
    const context = await adminContext(browser);
    // an older bill, made under the first header
    const old = await approved(context);
    const billed = await context.request.post(`/api/tickets/${old.id}/bill`, { data: { version: old.version } });
    expect(billed.status(), await billed.text()).toBe(201);
    const oldNo = ((await billed.json()) as { invoice_no: string }).invoice_no;

    // 1. Menu -> Shop settings; change the bill header's name (kept as typed) and save
    const page = await context.newPage();
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.locator('#linkSettings').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Shop settings' })).toBeVisible();
    const name = page.getByLabel('Shop name', { exact: true });
    await expect(name).toHaveValue('FIRST NAME MOTORS');
    await expect(page.getByRole('region', { name: 'Tax and supplies' })).toContainText(
      'Tax 6% on parts and supplies; labor not taxed. Supplies 5% of parts and labor, at most $20.00.',
    );
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await name.fill('Second Name Motors');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();

    // 2. Approve & print a new bill on the desk
    const t = await approved(context);
    await page.goto('/admin');
    await page.locator('#board .col.approved .card', { hasText: t.last }).click();
    await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
    const tab = await printTab(context, () => page.getByRole('button', { name: 'Approve & print' }).click());

    // 3. the print shows the new name (and the shop's notice)
    const copy = tab.locator('.copy').first();
    await expect(copy.locator('h1.title')).toHaveText('Second Name Motors');
    await expect(copy).toContainText(V1_NOTICE);
    await tab.close();

    // 4. the older bill's reprint keeps its old name
    const reprint = await context.newPage();
    await reprint.goto(`/bills/${oldNo}/print?noprint=1`);
    await expect(reprint.locator('.copy').first().locator('h1.title')).toHaveText('FIRST NAME MOTORS');
    await context.close();
  });

  test("the desk's Oil Change button follows the shop's lines: none, no button", async ({ browser }) => {
    const context = await adminContext(browser);
    const t = await createTicket(context.request, { ...car(), mechanic: 'Al Fixit' });
    const page = await context.newPage();
    const open = async (): Promise<void> => {
      const oil = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/oil-change'); // the lines are in
      await page.goto('/admin');
      expect((await oil).status()).toBe(200);
      await page.locator('#board .card', { hasText: t.last }).click();
      await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
      await expect(page.getByRole('button', { name: 'Add part' })).toBeVisible();
    };
    // the seeded lines: the button adds them
    await open();
    await page.getByRole('button', { name: 'Oil Change' }).click();
    await expect(page.locator('#tLines tr')).toHaveCount(SHOP1_OIL_CHANGE.length);
    // none: no button
    await saveSettings(context, { oilChange: [] });
    page.once('dialog', (d) => void d.accept()); // leaving the typed lines unsaved
    await open();
    await expect(page.getByRole('button', { name: 'Oil Change' })).toHaveCount(0);
    await saveSettings(context, { oilChange: SHOP1_OIL_CHANGE });
    await context.close();
  });

  test("the desk says what a bill adds from the shop's rule: supplies and tax, tax, supplies, or neither", async ({ browser }) => {
    const context = await adminContext(browser);
    const t = await createTicket(context.request, { ...car(), mechanic: 'Al Fixit' });
    const page = await context.newPage();
    page.on('dialog', (d) => void d.accept()); // leaving a half-typed screen
    const RULE = { taxRatePercent: 6, taxLabor: false, taxSupplies: true, suppliesPercent: 5, suppliesCapDollars: 20 };
    const cases: Array<[Record<string, number>, string]> = [
      [{}, 'shop supplies and tax'],
      [{ suppliesPercent: 0 }, 'tax'],
      [{ taxRatePercent: 0 }, 'shop supplies'],
      [{ suppliesPercent: 0, taxRatePercent: 0 }, ''],
    ];
    try {
      for (const [over, adds] of cases) {
        setupShop(SHOPS.settings, { taxRule: { ...RULE, ...over } });
        const loaded = async (hash: string): Promise<void> => {
          await page.goto('about:blank'); // a load each time, not a hash change
          const rule = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/oil-change');
          await page.goto(`${base}/admin${hash}`);
          await rule;
        };
        await loaded('#new');
        const meta = page.locator('#viewTicket .box .meta').first();
        await expect(meta).toHaveText(
          'Type the customer, the car, the technician and every part and labor charge.' + (adds ? ` The bill adds ${adds}.` : ''),
        );
        await loaded('');
        await page.locator('#board .card', { hasText: t.last }).click();
        await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
        await expect(page.locator('#viewTicket .totals + .meta')).toHaveText(
          adds ? `The bill adds ${adds}, and takes off the deposits.` : 'The bill takes off the deposits.',
        );
        await loaded('#new-estimate');
        await expect(page.locator('#title')).toHaveText('New estimate');
        await expect(page.locator('#viewTicket .totals + .meta')).toHaveText(adds ? `The printed estimate adds ${adds}.` : '');
      }
    } finally {
      setupShop(SHOPS.settings, { taxRule: RULE });
      await context.close();
    }
  });

  test("a failed Oil Change load is tried again by the desk's poll: the button comes back", async ({ browser }) => {
    const context = await adminContext(browser);
    const t = await createTicket(context.request, { ...car(), mechanic: 'Al Fixit' });
    const page = await context.newPage();
    let asked = 0;
    await page.route('**/api/oil-change', async (route) => {
      asked += 1;
      if (asked === 1) await route.fulfill({ status: 500, json: { error: 'made-up failure' } });
      else await route.continue();
    });
    await page.goto('/admin');
    await page.locator('#board .card', { hasText: t.last }).click();
    await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
    await expect(page.getByRole('button', { name: 'Oil Change' })).toBeVisible(); // after the next poll's retry
    expect(asked).toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(9000); // two more polls: loaded, so no more asking
    expect(asked).toBe(2);
    await context.close();
  });
});
