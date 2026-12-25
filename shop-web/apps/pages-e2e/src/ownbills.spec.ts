// Our own bills on the desk page (web/admin.html), end to end: Approve & print, the first invoice number, the
// print page in a new tab, Reprint, Fix bill and Save & reprint, and Bill history's "Revised". This runs its own
// shop (made-up shop details, made-up old InvoMax bills 9000001-9000005 in its legacy_invoices) on a spare port and
// temp root, beside the shared test shop. Own billing is always on. window.print is stubbed: no print window ever opens.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Db } from '@shop/pg';
import { type SeedInvoice, seedLegacy } from '@shop/pg-testing';
import { V1_NOTICE } from '@shop/domain';
import { MAIN, REPO, setupShop } from './global-setup';
import { ADMIN, PASSWORD, PINS, SHOPS, car, createTicket, moveTicket, signIn } from './shop';

const SHOP = {
  name: 'TEST AUTO REPAIR',
  address: ['100 MAIN ST', 'ANYTOWN, ST 00000'],
  phone: '(555)010-0000',
  hours: 'MON-FRI 8-5',
};

function day(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let root = '';
let OWN = '';
let server: ChildProcess | null = null;
let exited: Promise<void> = Promise.resolve();

/** A spare 127.0.0.1 port, free a moment ago (never 8081 nor the shared test shop's). */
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

/** Old bills into shop `slug`'s legacy_invoices, in the run's database (DATABASE_URL, as the app role). */
async function seedShopLegacy(slug: string, invoices: SeedInvoice[]): Promise<void> {
  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL is missing (global-setup)');
  const db = Db.open(url, { max: 1 });
  try {
    const shop = await db.platform((q) => q.one<{ id: number }>('SELECT id FROM shops WHERE slug = $1', [slug]));
    if (!shop) throw new Error(`no shop ${slug}`);
    await seedLegacy(db, shop.id, invoices);
  } finally {
    await db.close();
  }
}

/** The own-bills shop: its root, the admin, its old bills, and the server answering. */
async function startOwnShop(): Promise<void> {
  const port = await sparePort();
  OWN = `http://127.0.0.1:${port}`;
  root = mkdtempSync(join(tmpdir(), 'shop-ownbills-e2e-'));
  const app = process.env['PAGES_E2E_APP'];
  if (!app || !existsSync(join(app, 'index.html'))) throw new Error('the built admin app is missing (global-setup)');
  cpSync(app, join(root, 'shop-web', 'apps', 'admin-app', 'dist'), { recursive: true });
  cpSync(join(REPO, 'web'), join(root, 'web'), { recursive: true });
  for (const f of ['parts.csv', 'vehicles.json']) cpSync(join(REPO, f), join(root, f));
  const nos = ['9000001', '9000002', '9000003', '9000004', '9000005'];
  const old = nos.map((no) => ({
    no, date: day(-1), name: 'JOHN DOE', phone: '(555)010-0000', plate: 'TST0001', vehicle: '', parts: 1000, labor: 1000, total: 2000,
    lines: [{ code: 'LABOR', desc: 'TEST LABOR', kind: 'labor' as const, qty: 1, unit: 1000 }],
  }));
  // the old bills, in the shop's legacy_invoices: own bills number above them; Bill history and job mapping read them
  await seedShopLegacy(SHOPS.ownBills, old);
  const env = { ...process.env, SHOP_ROOT: root, SHOP_PORT: String(port), MYOPIC_SHOP: SHOPS.ownBills }; // its own accounts
  setupShop(SHOPS.ownBills, { shop: SHOP, billNotice: V1_NOTICE }, env);
  const made = spawnSync(process.execPath, [MAIN, 'admin', ADMIN], { env, input: `${PASSWORD}\n${PASSWORD}\n`, encoding: 'utf8' });
  if (made.status !== 0) throw new Error(`admin command failed: ${made.stdout} ${made.stderr}`);
  const child = spawn(process.execPath, [MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server = child;
  let output = '';
  child.stdout?.on('data', (c: Buffer) => (output += c.toString()));
  child.stderr?.on('data', (c: Buffer) => (output += c.toString()));
  exited = new Promise<void>((ok) => child.once('exit', () => ok()));
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`the own-billing shop stopped (port ${port} in use?): ${output}`);
    if (output.includes('Serving on')) break;
    if (i > 150) throw new Error(`the own-billing shop didn't start: ${output}`);
    await new Promise((ok) => setTimeout(ok, 100));
  }
}

/** A context on the own-billing shop, signed in as the admin, with window.print stubbed and counted. */
async function ownContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: OWN, locale: 'en-US' });
  await context.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed += 1;
    };
  });
  await signIn(context.request, 'admin', ADMIN);
  return context;
}

test.describe('own billing on', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ browser }) => {
    await startOwnShop();
    const context = await browser.newContext({ baseURL: OWN });
    await signIn(context.request, 'admin', ADMIN);
    const r = await context.request.post('/api/users', { data: { name: 'Al Fixit', role: 'mechanic', secret: PINS['Al Fixit'] } });
    expect(r.status(), await r.text()).toBeLessThan(300);
    await context.close();
  });

  test.afterAll(async () => {
    server?.kill();
    await exited;
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const ANY_NO = String.raw`\d{7}`; // printTab's `no` is a pattern: any bill number

  /** The new tab the click opens, once it shows the bill (a blank tab opened and closed before it is skipped). */
  async function printTab(context: BrowserContext, click: () => Promise<void>, no: string): Promise<Page> {
    const before = new Set(context.pages());
    const url = new RegExp(`/bills/${no}/print(\\?|$)`);
    await click();
    let found: Page | undefined;
    await expect
      .poll(() => (found = context.pages().find((p) => !before.has(p) && !p.isClosed() && url.test(p.url()))) !== undefined)
      .toBe(true);
    const tab = found as Page;
    await expect(tab.locator('.copy').first().getByText(new RegExp(`INVOICE : ${no}`))).toBeVisible();
    await expect.poll(() => tab.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
    return tab;
  }

  const totalOf = (tab: Page) => tab.locator('.copy').first().locator('table.totals tr', { hasText: /^TOTAL/ });

  test('Approve & print, the first number, Reprint, Fix bill, Save & reprint and Revised', async ({ browser }) => {
    const context = await ownContext(browser);
    const page = await context.newPage();
    await page.goto('/admin');
    await expect(page.locator('#linkBills')).toBeVisible();

    // 1. JANE DOE, typed on a new ticket: one part line, one labor line, the mechanic
    await page.getByRole('button', { name: 'New ticket' }).click();
    await page.locator('#t-first').fill('JANE');
    await page.locator('#t-last').fill('DOE');
    await page.locator('#t-phone').fill('(555)010-0000');
    await page.locator('#t-plate').fill('XKS-4827');
    await page.locator('#t-year').fill('2019');
    await page.locator('#t-make').fill('CADILLAC');
    await page.locator('#t-model').fill('XT5');
    await page.locator('#t-mechanic').selectOption('Al Fixit');
    await expect(page.getByRole('button', { name: 'Send to billing' })).toHaveCount(0);
    await expect(page.locator('#viewTicket')).not.toContainText(/\bnull\b/); // no stray "null" in the action row
    await page.getByRole('button', { name: 'Add part' }).click();
    const entry = page.locator('#tEntry');
    await entry.getByLabel('Description').fill('TEST PART XKS');
    await entry.getByLabel('Qty').fill('1');
    await entry.getByLabel('Price').fill('100.00');
    await entry.getByRole('button', { name: 'Add to bill' }).click();
    await page.getByRole('button', { name: 'Add labor' }).click();
    await entry.getByLabel('Description').fill('TEST LABOR XKS');
    await entry.getByLabel('Labor charge').fill('50.00');
    await entry.getByRole('button', { name: 'Add to bill' }).click();
    await expect(page.locator('#tLines tr')).toHaveCount(2);

    // 2. Approve & print: saved, the first number asked once
    await page.getByRole('button', { name: 'Approve & print' }).click();
    const dlg = page.getByRole('dialog', { name: 'First invoice number: 9000006. Use it?' });
    await expect(dlg).toBeVisible({ timeout: 30_000 });
    expect(context.pages()).toHaveLength(1); // no tab in front of the question: "Use it" opens it
    await expect(dlg.getByLabel('Invoice number')).toHaveValue('9000006');
    await expect(dlg.getByLabel('Invoice number')).toBeFocused();
    await expect(dlg).toContainText('The highest number used is old bill #9000005 of '); // where it came from
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await dlg.getByLabel('Invoice number').fill('9000005'); // at or below InvoMax's highest: refused here first
    await dlg.getByRole('button', { name: 'Use it' }).click();
    await expect(dlg).toContainText('Type 7 digits: 9000006 or higher.');
    await dlg.getByLabel('Invoice number').fill('9000006');

    // 3. the print page in a new tab: the bill and its total (parts 100 + labor 50 + supplies 7.50 + tax 6.45)
    const tab = await printTab(context, () => dlg.getByRole('button', { name: 'Use it' }).click(), '9000006');
    await expect(totalOf(tab)).toContainText('163.95');
    await tab.close();

    // 4. the ticket is filled, and billed by us
    await expect(page.locator('#viewTicket .status')).toHaveText('filled');
    await expect(page.locator('#viewTicket')).toContainText('Billed as #9000006');
    const id = Number(/#(\d+)/.exec((await page.locator('#title').textContent()) ?? '')?.[1]);
    const t = (await (await context.request.get(`/api/tickets/${id}`)).json()) as { status: string };
    expect(t.status).toBe('filled');
    await expect(page.getByRole('button', { name: 'Fix bill' })).toBeVisible();
    await expect(page.locator('#btnDelete')).toHaveCount(0); // an issued invoice: never deleted (the server says 409 too)

    // Reprint: the same bill again
    const again = await printTab(context, () => page.getByRole('button', { name: 'Reprint' }).click(), '9000006');
    await expect(totalOf(again)).toContainText('163.95');
    await again.close();

    // 5. Fix bill: labor 60.00, Save & reprint -> the same number, the new total (100 + 60 + 8.00 + 6.48)
    await page.getByRole('button', { name: 'Fix bill' }).click();
    await expect(page.getByRole('button', { name: 'Save & reprint' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve & print' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Fix bill' })).toHaveCount(0);
    await page.locator('#tLines tr').last().locator('.l').fill('60.00');
    const fixed = await printTab(context, () => page.getByRole('button', { name: 'Save & reprint' }).click(), '9000006');
    await expect(totalOf(fixed)).toContainText('174.48');
    await fixed.close();
    await expect(page.locator('#viewTicket')).toContainText('Billed as #9000006');
    await expect(page.getByRole('button', { name: 'Fix bill' })).toBeVisible();

    // Bill history's Fix bill link: /admin#fix=<no> opens it the same way
    await page.goto('/admin#fix=9000006');
    await expect(page.getByRole('button', { name: 'Save & reprint' })).toBeVisible();
    await expect(page.locator('#tLines tr').last().locator('.l')).toHaveValue('60.00');

    // 6. Bill history marks it Revised
    await page.goto('/bills?tag=XKS-4827');
    await page.getByRole('button', { name: 'Open bill 9000006' }).click();
    await expect(page.getByText(/Revised \d{4}-\d\d-\d\d/)).toBeVisible();
    // ... lists the original, and prints it as it was stored (the total before the fix)
    await expect(page.getByRole('list', { name: 'Earlier revisions' })).toContainText(/Revision 1: \d{4}-\d\d-\d\d \d\d:\d\d by admin#\d+ \(the original\)/);
    const original = await printTab(context, () => page.getByRole('link', { name: 'Print revision 1' }).click(), '9000006');
    await expect(totalOf(original)).toContainText('163.95');
    await original.close();
    await context.close();
  });

  test('a deposit on a new ticket before any save, then more in Fix bill: on the bill each time, the original unchanged', async ({ browser }) => {
    const context = await ownContext(browser);
    const page = await context.newPage();
    const posts: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/api/')) posts.push(new URL(r.url()).pathname);
    });
    const deposit = async (amount: string): Promise<void> => {
      await page.locator('#d-amount').fill(amount);
      await page.getByRole('button', { name: 'Add deposit' }).click();
    };
    const row = (tab: Page, label: RegExp) => tab.locator('.copy').first().locator('table.totals tr', { hasText: label });
    await page.goto('/admin');
    await expect(page.locator('#linkBills')).toBeVisible();
    await page.getByRole('button', { name: 'New ticket' }).click();
    const c = car();
    for (const k of ['first', 'last', 'phone', 'year', 'make', 'model', 'plate']) await page.locator(`#t-${k}`).fill(c[k] as string);
    await page.locator('#t-mechanic').selectOption('Al Fixit');
    await page.getByRole('button', { name: 'Add labor' }).click();
    await page.locator('#tEntry').getByLabel('Description').fill('TEST LABOR XKS');
    await page.locator('#tEntry').getByLabel('Labor charge').fill('200.00');
    await page.locator('#tEntry').getByRole('button', { name: 'Add to bill' }).click();

    // staged: shown and counted, nothing sent; one added by mistake comes off again
    await deposit('50');
    await deposit('7');
    await expect(page.locator('#tDeps')).toHaveText('$57.00');
    await page.getByRole('button', { name: 'Remove deposit of $7.00' }).click();
    await expect(page.locator('#tDeps')).toHaveText('$50.00');
    await expect(page.locator('#t-last')).toHaveValue((c['last'] as string).toUpperCase()); // the typing is untouched
    expect(posts).toEqual([]);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    // typed but not added: nothing is saved or billed until it is added or cleared
    await page.locator('#d-amount').fill('9');
    for (const name of ['Save ticket', 'Approve & print']) {
      await page.getByRole('button', { name }).click();
      await expect(page.locator('#tErr')).toHaveText('Press Add deposit first, or clear the deposit boxes.');
    }
    expect(posts).toEqual([]);
    await page.locator('#d-amount').fill('');
    await page.getByRole('button', { name: 'Save ticket' }).click();
    await expect(page.locator('#title')).toHaveText(/^Ticket #\d+/);
    await expect(page.locator('#tDepBox .deps tr')).toHaveCount(1);
    const tab = await printTab(context, () => page.getByRole('button', { name: 'Approve & print' }).click(), ANY_NO);
    await expect(row(tab, /^Deposit/)).toContainText('50.00');
    await tab.close();
    const no = await billedAs(page);

    // Fix bill: one more; it waits for Save & reprint
    posts.length = 0;
    await page.getByRole('button', { name: 'Fix bill' }).click();
    await deposit('25.50');
    await expect(page.locator('#tDeps')).toHaveText('$75.50');
    expect(posts).toEqual([]);
    await page.locator('#d-amount').fill('9');
    await page.getByRole('button', { name: 'Save & reprint' }).click();
    await expect(page.locator('#tErr')).toHaveText('Press Add deposit first, or clear the deposit boxes.');
    expect(posts).toEqual([]);
    await page.locator('#d-amount').fill('');
    const fixed = await printTab(context, () => page.getByRole('button', { name: 'Save & reprint' }).click(), no);
    await expect(row(fixed, /^Deposit/)).toContainText('75.50');
    await fixed.close();
    // ... and the first one taken off in another fix
    await page.getByRole('button', { name: 'Fix bill' }).click();
    await page.getByRole('button', { name: 'Remove deposit of $50.00' }).click();
    const again = await printTab(context, () => page.getByRole('button', { name: 'Save & reprint' }).click(), no);
    await expect(row(again, /^Deposit/)).toContainText('25.50');
    await again.close();
    const got = async (rev: number) =>
      ((await (await context.request.get(`/api/own-bills/${no}?rev=${rev}`)).json()) as { bill: { amounts: { deposit: number } } }).bill.amounts.deposit;
    expect([await got(1), await got(2), await got(3)]).toEqual([50, 75.5, 25.5]);
    await context.close();
  });

  test('a fix refused for a newer copy keeps its deposit; leaving the fix, or a new ticket, drops it', async ({ browser }) => {
    const context = await ownContext(browser);
    const page = await context.newPage();
    page.on('dialog', (d) => void d.accept());
    const t = await billable(context);
    const billed = await context.request.post(`/api/tickets/${t.id}/bill`, { data: { version: t.version } });
    const no = ((await billed.json()) as { invoice_no: string }).invoice_no;
    await page.goto(`/admin#fix=${no}`);
    await page.locator('#d-amount').fill('5');
    await page.getByRole('button', { name: 'Add deposit' }).click();
    const other = await context.request.post(`/api/own-bills/${no}/fix`, { data: { version: t.version + 1, fields: { odometer: '777' } } });
    expect(other.status(), await other.text()).toBe(200);
    await page.getByRole('button', { name: 'Save & reprint' }).click();
    await expect(page.locator('#tErr')).toContainText('showing the current ticket');
    await expect(page.locator('#t-odometer')).toHaveValue('777');
    await expect(page.locator('#tDeps')).toHaveText('$5.00');
    await page.getByRole('button', { name: 'New ticket' }).or(page.locator('#btnBoard')).first().click();
    if (await page.getByRole('button', { name: 'New ticket' }).isVisible()) await page.getByRole('button', { name: 'New ticket' }).click();
    await expect(page.locator('#title')).toHaveText('New ticket');
    await expect(page.locator('#tDeps')).toHaveText('$0.00');
    await page.goto('/admin');
    await page.goto(`/admin#fix=${no}`);
    await expect(page.locator('#tDeps')).toHaveText('$0.00');
    await context.close();
  });

  test('a ticket already billed says so and offers Reprint; no tab is left open', async ({ browser }) => {
    const context = await ownContext(browser);
    const page = await context.newPage();
    const t = await createTicket(context.request, {
      ...car(),
      mechanic: 'Al Fixit',
      lines: [{ desc: 'TEST PART XKS', qty: 1, price: 10, labor: 0 }],
    });
    await page.route('**/api/tickets/*/bill', (route) =>
      route.fulfill({ status: 409, json: { error: 'already billed as #9000006', invoice_no: '9000006' } }),
    );
    await page.goto('/admin');
    await page.locator('#board .card', { hasText: t.last }).click();
    await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
    await page.getByRole('button', { name: 'Approve & print' }).click();
    await expect(page.locator('#tErr')).toContainText('Already billed as #9000006');
    await expect.poll(() => context.pages().filter((p) => !p.isClosed()).length).toBe(1);
    await printTab(context, () => page.getByRole('button', { name: 'Reprint' }).click(), '9000006');
    await context.close();
  });

  /** A waiting ticket that can be billed (mechanic, one line), made through the API. */
  const billable = (context: BrowserContext) =>
    createTicket(context.request, { ...car(), mechanic: 'Al Fixit', lines: [{ desc: 'TEST PART XKS', qty: 1, price: 10, labor: 5 }] });

  /** The number in "Billed as #N" on the open ticket. */
  async function billedAs(page: Page): Promise<string> {
    await expect(page.locator('#viewTicket')).toContainText(/Billed as #\d{7}/);
    return /Billed as #(\d{7})/.exec((await page.locator('#viewTicket').textContent()) ?? '')?.[1] ?? '';
  }

  test('an approved ticket (Sent to billing) gets Approve & print (and no Mark filled), and bills', async ({ browser }) => {
    const context = await ownContext(browser);
    const t = await moveTicket(context.request, await billable(context), 'approved');
    const page = await context.newPage();
    await page.goto('/admin');
    await page.locator('#board .col.approved .card', { hasText: t.last }).click();
    await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
    await expect(page.getByRole('button', { name: 'Approve & print' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mark filled' })).toHaveCount(0); // v2 has no way to bill by hand
    const tab = await printTab(context, () => page.getByRole('button', { name: 'Approve & print' }).click(), ANY_NO);
    const no = await billedAs(page);
    await expect(tab.locator('.copy').first().getByText(`INVOICE : ${no}`)).toBeVisible();
    await expect(page.locator('#viewTicket .status')).toHaveText('filled');
    await context.close();
  });

  test('a line still in the entry box stops Approve & print and Save & reprint until it is added', async ({ browser }) => {
    const context = await ownContext(browser);
    const t = await billable(context);
    const page = await context.newPage();
    const sent: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/api/')) sent.push(new URL(r.url()).pathname);
    });
    await page.goto('/admin');
    await page.locator('#board .card', { hasText: t.last }).click();
    await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
    const entry = page.locator('#tEntry');
    const refused = async (button: string): Promise<void> => {
      const pages = context.pages().length;
      await page.getByRole('button', { name: button }).click();
      await expect(entry.locator('.ferr')).toHaveText('Add this line to the bill, or Cancel it, first.');
      await expect(entry.getByLabel('Description')).toBeFocused();
      await page.waitForTimeout(300);
      expect(sent).toEqual([]);
      expect(context.pages()).toHaveLength(pages); // no print tab
    };

    // Approve & print, the ticket otherwise unchanged: refused, then billed with the line once it's added
    await page.getByRole('button', { name: 'Add labor' }).click();
    await entry.getByLabel('Description').fill('TEST LABOR ENTRY');
    await entry.getByLabel('Labor charge').fill('25.00');
    await refused('Approve & print');
    await entry.getByRole('button', { name: 'Add to bill' }).click();
    const tab = await printTab(context, () => page.getByRole('button', { name: 'Approve & print' }).click(), ANY_NO);
    await expect(tab.locator('.copy').first()).toContainText('TEST LABOR ENTRY');
    const no = await billedAs(page);
    await tab.close();

    // Fix bill -> Save & reprint: the same
    sent.length = 0;
    await page.getByRole('button', { name: 'Fix bill' }).click();
    await expect(page.getByRole('button', { name: 'Save & reprint' })).toBeVisible();
    await page.getByRole('button', { name: 'Add part' }).click();
    await entry.getByLabel('Description').fill('TEST PART ENTRY');
    await entry.getByLabel('Price').fill('7.00');
    await refused('Save & reprint');
    await entry.getByRole('button', { name: 'Add to bill' }).click();
    const fixed = await printTab(context, () => page.getByRole('button', { name: 'Save & reprint' }).click(), no);
    await expect(fixed.locator('.copy').first()).toContainText('TEST PART ENTRY');
    await context.close();
  });

  test('a ticket billed on another device shows Reprint and Fix bill here, from the server', async ({ browser }) => {
    const other = await ownContext(browser);
    const t = await billable(other);
    const context = await ownContext(browser); // a fresh browser: nothing about the bill in its memory
    const page = await context.newPage();
    await page.goto('/admin');
    await page.locator('#board .card', { hasText: t.last }).click();
    await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
    const r = await other.request.post(`/api/tickets/${t.id}/bill`, { data: { version: t.version } });
    expect(r.status(), await r.text()).toBe(201);
    const { invoice_no: no } = (await r.json()) as { invoice_no: string };
    // the page's poll sees it filled; the bill number comes from GET /api/own-bills/by-ticket/:id
    await expect(page.locator('#viewTicket .status')).toHaveText('filled', { timeout: 20_000 });
    await expect(page.locator('#viewTicket')).toContainText(`Billed as #${no}`);
    await expect(page.getByRole('button', { name: 'Fix bill' })).toBeVisible();
    await printTab(context, () => page.getByRole('button', { name: 'Reprint' }).click(), no);
    await other.close();
    await context.close();
  });

  test('the bill made but its reply lost: the page asks the server and shows the bill', async ({ browser }) => {
    const context = await ownContext(browser);
    const t = await billable(context);
    const page = await context.newPage();
    await page.route('**/api/tickets/*/bill', async (route) => {
      await route.fetch(); // the server bills it ...
      await route.abort('connectionreset'); // ... and the reply never arrives
    });
    await page.goto('/admin');
    await page.locator('#board .card', { hasText: t.last }).click();
    await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
    await printTab(context, () => page.getByRole('button', { name: 'Approve & print' }).click(), ANY_NO);
    await billedAs(page);
    await expect(page.locator('#tErr')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Reprint' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Fix bill' })).toBeVisible();
    await context.close();
  });

  /** Opens t's card (on the board) and bills it with Approve & print -> the bill's number. */
  async function billAtDesk(context: BrowserContext, page: Page, last: string): Promise<string> {
    await page.locator('#board .card', { hasText: last }).click();
    await expect(page.getByRole('button', { name: 'Approve & print' })).toBeVisible();
    const tab = await printTab(context, () => page.getByRole('button', { name: 'Approve & print' }).click(), ANY_NO);
    await tab.close();
    return billedAs(page);
  }

  test('Delete bill at the desk: back in Approved, the number skipped and noted, billed again with a higher one', async ({ browser }) => {
    const context = await ownContext(browser);
    const t = await billable(context);
    const page = await context.newPage();
    await page.goto('/admin');
    const no = await billAtDesk(context, page, t.last);
    // Bill history lists the bill (so that it is gone from there after the delete below means something)
    const listed = await context.newPage();
    await listed.goto(`/bills?name=${t.last}`);
    await expect(listed.getByRole('button', { name: `Open bill ${no}` })).toBeVisible();
    await listed.close();

    // Delete bill beside Reprint and Fix bill
    const row = page.locator('#viewTicket .actions', { has: page.getByRole('button', { name: 'Reprint' }) });
    await expect(row.getByRole('button', { name: 'Fix bill' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Delete bill' })).toBeVisible();

    // the confirm box: the number, the customer, the total and a reason; Cancel does nothing
    const got = (await (await context.request.get(`/api/own-bills/${no}`)).json()) as { bill: { amounts: { total: number } } };
    const total = `$${got.bill.amounts.total.toFixed(2)}`;
    // two taps while the bill is being asked for: asked once, one box
    let asked = 0;
    await page.route(`**/api/own-bills/${no}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      asked += 1;
      await new Promise((ok) => setTimeout(ok, 400));
      await route.continue();
    });
    await page.getByRole('button', { name: 'Delete bill' }).click();
    await page.getByRole('button', { name: 'Delete bill' }).click();
    const dlg = page.getByRole('dialog', { name: new RegExp(`Delete bill #${no}`) });
    await expect(dlg).toBeVisible();
    expect(asked).toBe(1);
    await page.unroute(`**/api/own-bills/${no}`);
    await expect(dlg).toContainText(t.last);
    await expect(dlg).toContainText(total);
    await expect(dlg.getByLabel('Reason (optional)')).toHaveAttribute('maxlength', '200');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await expect(dlg).toBeHidden();
    await expect(page.locator('#viewTicket .status')).toHaveText('filled');

    await page.getByRole('button', { name: 'Delete bill' }).click();
    await dlg.getByLabel('Reason (optional)').fill('  TEST  ');
    await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.locator('#flash')).toHaveText(`Bill #${no} deleted. Its ticket is back in Approved.`);
    await expect(page.locator('#viewTicket .status')).toHaveText('approved');
    await expect(page.getByRole('button', { name: 'Approve & print' })).toBeVisible();
    for (const name of ['Reprint', 'Fix bill', 'Delete bill']) await expect(page.getByRole('button', { name })).toHaveCount(0);
    await expect(page.locator('#viewTicket')).not.toContainText(`Billed as #${no}`);

    // the board's Approved column has it
    await page.locator('#btnBoard').click();
    await expect(page.locator('#board .col.approved .card', { hasText: t.last })).toBeVisible();

    // Bill history no longer lists the number; Deleted bills does, with the reason
    const history = await context.newPage();
    await history.goto(`/bills?name=${t.last}`);
    await expect(history.getByText(/No bills match|Page 1 of/)).toBeVisible();
    await expect(history.getByRole('button', { name: `Open bill ${no}` })).toHaveCount(0);
    const deleted = history.getByRole('region', { name: 'Deleted bills' });
    await expect(deleted.getByRole('row', { name: new RegExp(no) })).toContainText('TEST');
    await expect(deleted.getByRole('row', { name: new RegExp(no) })).toContainText(total);
    await history.close();

    // Approve & print again: a new, higher number
    await page.locator('#board .col.approved .card', { hasText: t.last }).click();
    const tab = await printTab(context, () => page.getByRole('button', { name: 'Approve & print' }).click(), ANY_NO);
    await tab.close();
    const next = await billedAs(page);
    expect(Number(next)).toBeGreaterThan(Number(no));
    await context.close();
  });

  test('Delete bill in Bill history: the confirm box (no axe violations), then back to the list with the note', async ({ browser }) => {
    const context = await ownContext(browser);
    const t = await billable(context);
    const r = await context.request.post(`/api/tickets/${t.id}/bill`, { data: { version: t.version } });
    expect(r.status(), await r.text()).toBe(201);
    const { invoice_no: no } = (await r.json()) as { invoice_no: string };
    const page = await context.newPage();
    await page.goto(`/bills?name=${t.last}`);
    await page.getByRole('button', { name: `Open bill ${no}` }).click();
    await page.getByRole('button', { name: 'Delete bill' }).click();
    const box = page.getByRole('alertdialog', { name: `Delete bill #${no}?` });
    await expect(box.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled(); // the ticket's version is in
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await box.getByLabel('Reason (optional)').fill('TEST');
    await box.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText(`Bill #${no} deleted. Its ticket is back in Approved.`)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/bills\\?name=${t.last}$`));
    await expect(page.getByRole('region', { name: 'Deleted bills' }).getByRole('row', { name: new RegExp(no) })).toContainText('TEST');
    const now = (await (await context.request.get(`/api/tickets/${t.id}`)).json()) as { status: string };
    expect(now.status).toBe('approved');
    await context.close();
  });

  test('a bill deleted on another device: Reprint, Fix bill or Delete bill here says so and shows the ticket approved', async ({ browser }) => {
    const context = await ownContext(browser);
    const other = await ownContext(browser);
    const t = await billable(context);
    const page = await context.newPage();
    await page.goto('/admin');
    await page.locator('#board .card', { hasText: t.last }).click();
    for (const name of ['Reprint', 'Fix bill', 'Delete bill']) {
      await expect(page.getByRole('button', { name: 'Approve & print' })).toBeVisible();
      const tab = await printTab(context, () => page.getByRole('button', { name: 'Approve & print' }).click(), ANY_NO);
      await tab.close();
      const no = await billedAs(page);
      // the other device deletes it; this page still shows the bill (a filled ticket isn't polled)
      const now = (await (await other.request.get(`/api/tickets/${t.id}`)).json()) as { version: number };
      const r = await other.request.delete(`/api/own-bills/${no}`, { data: { version: now.version } });
      expect(r.status(), await r.text()).toBe(200);
      await page.getByRole('button', { name }).click();
      await expect(page.locator('#tErr')).toContainText('This bill was deleted');
      await expect(page.locator('#viewTicket .status')).toHaveText('approved');
      for (const b of ['Reprint', 'Fix bill', 'Delete bill']) await expect(page.getByRole('button', { name: b })).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect.poll(() => context.pages().filter((p) => !p.isClosed()).length).toBe(1); // Reprint's tab closed again
    }
    await other.close();
    await context.close();
  });

  test('an estimate: printed, found again, agreed with a line and a deposit added, billed; then in Bill history and the tax report', async ({ browser }, info) => {
    const context = await ownContext(browser);
    const page = await context.newPage();
    const c = car();
    const last = (c['last'] as string).toUpperCase();
    const labor = async (desc: string, charge: string, button: string): Promise<void> => {
      await page.getByRole('button', { name: 'Add labor' }).click();
      await page.locator('#tEntry').getByLabel('Description').fill(desc);
      await page.locator('#tEntry').getByLabel('Labor charge').fill(charge);
      await page.locator('#tEntry').getByRole('button', { name: button }).click();
    };
    /** The new tab a click opens, once it has printed. */
    const opens = async (click: () => Promise<void>): Promise<Page> => {
      const [tab] = await Promise.all([context.waitForEvent('page'), click()]);
      await expect.poll(() => tab.evaluate(() => (window as unknown as { printed: number }).printed).catch(() => 0)).toBe(1);
      return tab;
    };

    // from the desk's header to a new estimate: no technician needed, no deposits, no way to bill it yet
    await page.goto('/admin');
    await page.getByRole('banner').getByRole('link', { name: 'Estimate' }).click();
    await expect(page.locator('#title')).toHaveText('New estimate'); // the form itself, no page in between
    await expect(page).toHaveURL(/\/admin$/);
    // the ones made before are a link away, there and in the menu
    await page.getByRole('link', { name: 'Saved estimates' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Saved estimates' })).toBeVisible();
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('banner').getByRole('link', { name: 'Saved estimates' }).click();
    await expect(page).toHaveURL(/\/estimates$/);
    await page.getByRole('banner').getByRole('link', { name: 'Estimate', exact: true }).click();
    await expect(page.locator('#title')).toHaveText('New estimate');
    // typed something: the link asks first, and No keeps the form
    // every text box types in capitals, the caret staying where it was
    for (const k of ['last', 'street', 'city', 'state', 'plate', 'vin', 'make', 'model']) {
      await page.locator(`#t-${k}`).pressSequentially('ab c');
      await expect(page.locator(`#t-${k}`)).toHaveValue('AB C');
    }
    await page.locator('#t-first').pressSequentially('kpt');
    await page.locator('#t-first').press('ArrowLeft');
    await page.locator('#t-first').press('ArrowLeft');
    await page.locator('#t-first').pressSequentially('e');
    page.once('dialog', (d) => void d.dismiss());
    await page.getByRole('link', { name: 'Saved estimates' }).click();
    await expect(page.locator('#t-first')).toHaveValue('KEPT');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    if (process.env['LOOK']) await page.screenshot({ path: process.env['LOOK'] + '/newest.png' });
    for (const k of ['first', 'last', 'phone', 'year', 'make', 'model', 'plate']) await page.locator(`#t-${k}`).fill(c[k] as string);
    await expect(page.locator('#tDepBox')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Approve & print' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Save & print' }).click(); // nothing on it yet: said, not printed
    await expect(page.locator('.ferr[data-for="lines"]')).toHaveText('Add the parts and labor first.');
    await labor('TEST LABOR XKS', '100.00', 'Add to estimate');

    // Save & print: the paper
    const paper = await opens(() => page.getByRole('button', { name: 'Save & print' }).click());
    const copy = paper.locator('.copy').first();
    await expect(paper.locator('.copy')).toHaveCount(2);
    await expect(copy.getByText('This is an estimate').first()).toBeVisible();
    await expect(copy).not.toContainText(/STORAGE|BALANCE DUE|INVOICE|Continued/);
    await expect(copy.locator('table.totals')).toContainText('105.30'); // 100 + supplies 5 + tax 0.30
    await paper.emulateMedia({ media: 'print' });
    expect(((await paper.locator('.sheet').first().boundingBox())?.height ?? 0) / 96).toBeLessThanOrEqual(8.91);
    await info.attach('estimate', { body: await paper.screenshot({ path: info.outputPath('estimate.png'), fullPage: true }), contentType: 'image/png' });
    expect((await new AxeBuilder({ page: paper }).analyze()).violations).toEqual([]);
    await paper.close();
    const id = Number(/E-(\d+)/.exec((await page.locator('#title').textContent()) ?? '')?.[1]);

    // it is on no board, in no search and in no report
    await page.getByRole('button', { name: 'Back to board' }).click();
    await expect(page.locator('#board')).not.toContainText(last);
    const found = async (): Promise<number> =>
      ((await (await context.request.get(`/api/invoices?name=${last}`)).json()) as { total: number }).total;
    const taxed = async (): Promise<string> => (await context.request.get(`/api/reports/tax?from=${day(0)}&to=${day(0)}`)).text();
    expect(await found()).toBe(0);
    expect(await taxed()).not.toContain(last);

    // the customer calls back: found by name, and it opens
    await page.goto('/estimates');
    await page.getByRole('searchbox', { name: 'Find' }).fill(last);
    await expect(page.getByRole('link', { name: /^Open estimate/ })).toHaveCount(1);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole('link', { name: `Open estimate E-${id}` }).click();
    await expect(page.locator('#title')).toHaveText(`Estimate E-${id}`);

    // agreed, then back: what was added since is not kept
    page.on('dialog', (d) => void d.accept());
    const deposit = async (): Promise<void> => {
      await page.locator('#d-amount').fill('20');
      await page.locator('#d-note').fill('paid at desk');
      await expect(page.locator('#d-note')).toHaveValue('PAID AT DESK');
      await page.getByRole('button', { name: 'Add deposit' }).click();
    };
    await page.getByRole('button', { name: 'Customer approved' }).click();
    await deposit();
    await page.getByRole('button', { name: 'Back to estimate' }).click();
    await expect(page.getByRole('button', { name: 'Customer approved' })).toBeVisible();
    const stored = async (): Promise<{ status: string; deposits: unknown[]; version: number }> =>
      (await context.request.get(`/api/tickets/${id}`)).json();
    expect(await stored()).toMatchObject({ status: 'estimate', deposits: [] });

    // agreed: a technician, one more line and a deposit, then the bill
    await page.getByRole('button', { name: 'Customer approved' }).click();
    await page.getByRole('button', { name: 'Approve & print' }).click(); // no technician yet: asked for, nothing billed
    await expect(page.locator('.ferr[data-for="mechanic"]')).toHaveText('Pick the technician who did the work.');
    await page.locator('#t-mechanic').selectOption('Al Fixit');
    await labor('EXTRA LABOR', '50.00', 'Add to bill');
    await deposit();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    const bill = await printTab(context, () => page.getByRole('button', { name: 'Approve & print' }).click(), ANY_NO);
    await expect(totalOf(bill)).toContainText('157.95'); // 150 + supplies 7.50 + tax 0.45
    await expect(bill.locator('table.totals').first()).toContainText('137.95'); // less the deposit
    await expect(bill.getByText(new RegExp(`^Previously estimate E-${id}, \\d\\d/\\d\\d/\\d\\d$`))).toHaveCount(2);
    await bill.emulateMedia({ media: 'print' });
    expect(((await bill.locator('.sheet').first().boundingBox())?.height ?? 0) / 96).toBeLessThanOrEqual(8.91);
    await bill.screenshot({ path: info.outputPath('bill.png'), fullPage: true });
    await bill.close();
    await expect(page.locator('#viewTicket')).toContainText('Billed as #');

    // now it counts, and is no longer an estimate
    expect(await found()).toBe(1);
    expect(await taxed()).toContain(last);
    await page.goto('/estimates');
    await expect(page.getByRole('status')).toBeVisible();
    await expect(page.getByRole('link', { name: `Open estimate E-${id}` })).toHaveCount(0);
    await page.goto(`/bills?name=${last}`);
    await page.getByRole('button', { name: /^Open bill/ }).click();
    await expect(page.getByText(`Previously estimate E-${id}, ${day(0)}`)).toBeVisible();
    await context.close();
  });

  test('an estimate: found again and fixed (customer, price, a part added) is kept, the customer says no (deleted, restored); a phone never scrolls sideways', async ({ browser }) => {
    const context = await ownContext(browser);
    const page = await context.newPage();
    const t = await createTicket(context.request, { ...car(), estimate: true, lines: [{ desc: 'TEST LABOR XKS', labor: 100 }] });
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/estimates');
    await expect(page.getByRole('link', { name: `Open estimate E-${t.id}` })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    if (process.env['LOOK']) await page.screenshot({ path: process.env['LOOK'] + '/list-phone.png' });
    await page.getByRole('link', { name: `Edit estimate E-${t.id}` }).click();
    await page.locator('#tLines tr .l').fill('80.00');
    await page.locator('#t-first').fill('FIXED');
    await page.getByRole('button', { name: 'Add part' }).click();
    const entry = page.locator('#tEntry');
    await entry.getByLabel('Description').fill('ADDED PART');
    await entry.getByLabel('Price').fill('25.00');
    await entry.getByRole('button', { name: 'Add to estimate' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('#saved')).toHaveText('Saved.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: new RegExp(`Delete estimate E-${t.id}`) });
    await expect(dlg).toContainText('Deleted estimates can be restored for 14 days.');
    await dlg.getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('#flash')).toContainText(`Deleted estimate E-${t.id}`);
    await page.goto('/admin#deleted');
    await page.getByRole('button', { name: `Restore ticket #${t.id}` }).click();
    await expect(page.locator('#flash')).toContainText('to Estimates');
    await page.goto(`/admin#estimate=${t.id}`);
    await expect(page.locator('#tLines tr .l')).toHaveValue('80.00');
    await expect(page.locator('#t-first')).toHaveValue('FIXED');
    await expect(page.locator('#tLines tr .p')).toHaveValue('25.00');
    await context.close();
  });
});

test('a v1 ticket filled on the shop PC has no Delete bill (nor Reprint or Fix bill)', async ({ page }) => {
  const request = page.context().request;
  await signIn(request, 'admin', ADMIN);
  const made = await createTicket(request, { ...car(), mechanic: 'Al Fixit', lines: [{ desc: 'TEST PART XKS', qty: 1, price: 10, labor: 5 }] });
  const t = await moveTicket(request, made, 'approved');
  await page.goto('/admin');
  await page.locator('#board .col.approved .card', { hasText: t.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
  await moveTicket(request, t, 'filled'); // marked filled, as v1 did once billed on the shop PC: the page's poll shows it
  await expect(page.locator('#viewTicket .status')).toHaveText('filled', { timeout: 20_000 });
  await expect(page.locator('#viewTicket')).toContainText('Billed on the shop PC.');
  for (const name of ['Delete bill', 'Reprint', 'Fix bill']) await expect(page.getByRole('button', { name })).toHaveCount(0);
});

test('a ticket shows Approve & print at once, never Send to billing', async ({ page }) => {
  const requests: string[] = [];
  const errors: string[] = [];
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  await signIn(page.context().request, 'admin', ADMIN);
  const t = await createTicket(page.context().request, { ...car(), mechanic: 'Al Fixit' });
  expect(t.status).toBe('waiting');
  await page.goto('/admin');
  await page.locator('#board .card', { hasText: t.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
  await expect(page.locator('#btnApprovePrint')).toBeVisible();
  let attached = true;
  try {
    await page.waitForSelector('button:has-text("Send to billing")', { state: 'attached', timeout: 1000 });
  } catch {
    attached = false; // timed out: never there
  }
  expect(attached).toBe(false);
  expect(requests.filter((p) => p.startsWith('/api/upkeep'))).toEqual([]);
  expect(errors).toEqual([]);
});

test('a v1 approved ticket still offers Approve & print', async ({ page }) => {
  const request = page.context().request;
  await signIn(request, 'admin', ADMIN);
  // as global-setup seeds its tickets: made through the API, then moved (here only to approved, "sent to billing" in v1)
  const t = await moveTicket(request, await createTicket(request, { ...car(), mechanic: 'Al Fixit', lines: [{ desc: 'TEST PART XKS', qty: 1, price: 10, labor: 5 }] }), 'approved');
  expect(t.status).toBe('approved');
  await page.goto('/admin');
  await page.locator('#board .col.approved .card', { hasText: t.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
  await expect(page.locator('#btnApprovePrint')).toBeVisible();
});

test('the board shows Estimate, Bill history and the tax report, Saved estimates in the menu, and no upkeep footer', async ({ page }) => {
  await signIn(page.context().request, 'admin', ADMIN);
  await page.goto('/admin');
  for (const id of ['#linkEstimates', '#linkBills', '#linkTax']) await expect(page.locator(id)).toBeVisible(); // own billing is always on
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.locator('#linkSavedEst')).toBeVisible();
  await expect(page.locator('#linkJobs')).toHaveCount(0); // Job mapping left the menu (v1's December change)
  await expect(page.locator('#upkeep')).toHaveCount(0);
});
