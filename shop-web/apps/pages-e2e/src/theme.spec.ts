// The dark theme on a 375x812 phone: the desk board, a desk ticket with its lines and the entry box open, the
// technician's job view and Bill history have no serious or critical axe findings (colour contrast included), the
// pages ask for dark native controls, and the printed bill stays black on white. With DARK_SHOTS set to a folder,
// each screen is also saved there as dark-*.png (made-up data only).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { join } from 'node:path';
import { car, createTicket, moveTicket, SHOP_NAME, signIn, type Ticket } from './shop';

const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, locale: 'en-US' };
const SHOTS = process.env['DARK_SHOTS'];
const LINES = [
  { desc: 'FRONT BRAKE PADS', qty: 1, price: '89.95', labor: null, code: 'FBP' },
  { desc: 'REPLACE FRONT PADS', qty: 1, price: null, labor: '120.00' },
  { desc: 'OIL FILTER', qty: 2, price: '8.50', labor: null },
];

/** Serious or critical axe findings (contrast is one of axe's default rules): none allowed. */
async function noSerious(page: Page): Promise<void> {
  const r = await new AxeBuilder({ page }).analyze();
  expect(r.passes.some((p) => p.id === 'color-contrast') || r.incomplete.some((p) => p.id === 'color-contrast')).toBe(true);
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

async function dark(page: Page): Promise<void> {
  const [scheme, bg] = await page.evaluate(() => [getComputedStyle(document.documentElement).colorScheme, getComputedStyle(document.body).backgroundColor]);
  expect(scheme).toBe('dark');
  expect(bg).toBe('rgb(15, 20, 25)');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
}

async function shot(page: Page, name: string, fullPage = true): Promise<void> {
  if (!SHOTS) return;
  await page.evaluate(() => window.scrollTo(0, 0)); // the sticky top bar at the top of the full-page picture
  await page.screenshot({ path: join(SHOTS, `dark-${name}.png`), fullPage });
}

async function phone(browser: Browser, role: 'admin' | 'mechanic', name: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(PHONE);
  await signIn(context.request, role, name);
  return { context, page: await context.newPage() };
}

async function deskTicket(context: BrowserContext, body: Record<string, unknown>): Promise<Ticket> {
  return createTicket(context.request, { ...car(), first: 'JANE', last: 'DOE', phone: '(555)010-0000', plate: 'XKS-4827', ...body });
}

test('desk board at 375px: dark, no serious axe findings', async ({ browser }) => {
  const { context, page } = await phone(browser, 'admin', 'Owner Test');
  await deskTicket(context, { lines: LINES, mechanic: 'Al Fixit' });
  await page.goto('/admin');
  await expect(page.locator('#board .card').first()).toBeVisible();
  await dark(page);
  // the top bar: New ticket, Bill history and the menu in one row, the estimate's and the tax report's buttons under
  // them (own billing is always on in v2, so Estimate shows), nothing hidden off the side
  const bar = await page.locator('header .tools').evaluate((t) => {
    const shown = [...t.children].filter((c) => (c as HTMLElement).offsetParent !== null);
    return {
      rows: new Set(shown.map((c) => Math.round(c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2))).size,
      overflows: t.scrollWidth > t.clientWidth,
      shown: shown.map((c) => (c.classList.contains('menu') ? c.querySelector('button')?.getAttribute('aria-label') : c.textContent?.trim())),
    };
  });
  expect(bar).toEqual({ rows: 3, overflows: false, shown: ['New ticket', 'Estimate', 'Bill history', 'Monthly Tax Gross Income', 'Menu'] });
  // the shop's name is known by now (/api/me answered) but has no room at this width: hidden, so still 3 rows
  await expect(page.locator('#shopName')).toHaveText(SHOP_NAME);
  await expect(page.locator('#shopName')).toBeHidden();
  await noSerious(page);
  await shot(page, 'desk-board', false); // the board holds every test's tickets: the first screenful
  await context.close();
});

test('desk ticket at 375px with lines and the entry box open: dark, no serious axe findings', async ({ browser }) => {
  const { context, page } = await phone(browser, 'admin', 'Owner Test');
  const t = await deskTicket(context, { lines: LINES });
  await page.goto('/admin');
  await page.locator('#board .card', { hasText: t.last }).first().click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
  await expect(page.locator('#tLines tr')).toHaveCount(3);
  await page.getByRole('button', { name: 'Add part', exact: true }).click();
  await page.locator('#tEntry').getByLabel('Description').fill('CABIN AIR FILTER');
  await page.locator('#tEntry').getByLabel('Price').fill('24.00');
  await dark(page);
  await noSerious(page);
  await shot(page, 'desk-ticket');
  await context.close();
});

test('technician job view at 375px: dark, no serious axe findings', async ({ browser }) => {
  const desk = await browser.newContext();
  await signIn(desk.request, 'admin', 'Owner Test');
  const made = await deskTicket(desk, { lines: LINES, request: 'FRONT BRAKES GRIND. CHECK OIL.' });
  await desk.close();
  const { context, page } = await phone(browser, 'mechanic', 'Bo Wrench');
  const t = await moveTicket(context.request, made, 'working');
  await page.goto(`/tech#t${t.id}`);
  await expect(page.locator('#jcust')).toBeVisible();
  await expect(page.locator('#lines .line')).toHaveCount(3);
  await dark(page);
  await noSerious(page);
  await shot(page, 'phone-job');
  await context.close();
});

test('Bill history at 375px: dark, each bill a card, no serious axe findings', async ({ browser }) => {
  const { context, page } = await phone(browser, 'admin', 'Owner Test');
  await page.goto('/bills?tag=XKS-4827');
  const results = page.getByRole('table', { name: /bills/i });
  await expect(results.getByRole('row', { name: /9000001/ })).toBeVisible();
  await dark(page);
  // a card: the bill's number on top, its total in big type
  const card = await results
    .locator('tbody tr')
    .first()
    .evaluate((tr) => [getComputedStyle(tr).display, parseFloat(getComputedStyle((tr as HTMLTableRowElement).cells[5] as Element).fontSize)]);
  expect(card[0]).toBe('grid');
  expect(card[1]).toBeGreaterThanOrEqual(20);
  await noSerious(page);
  await shot(page, 'bill-history');
  await context.close();
});

/** A made-up bill, as the API sends it (print.spec.ts's typical one, shortened). */
const BILL = {
  invoice_no: '9000010',
  revision: 1,
  date: '2026-11-23',
  time: '14:22',
  customer: { first: 'JANE', last: 'DOE', phone: '(555)010-0000' },
  vehicle: { year: '2019', make: 'CADILLAC', model: 'XT5', plate: 'XKS-4827', vin: '1GYKNCRS5KZ000000', odometer: '48215' },
  mechanic: 'AL FIXIT',
  labor: [{ desc: 'REPLACE FRONT PADS', amount: 120 }],
  parts: [
    { desc: 'FRONT BRAKE PADS', qty: 1, price: 89.95, total: 89.95 },
    { desc: 'OIL FILTER', qty: 2, price: 8.5, total: 17 },
  ],
  amounts: { parts: 106.95, labor: 120, supplies: 11.35, tax: 7.28, total: 245.58, deposit: 0, balance: 245.58 },
  shop: { name: 'TEST AUTO SERVICE', address: ['100 MAIN ST', 'ANYTOWN, VA 22000'], phone: '(555)010-0001', hours: 'MON–FRI 8:00 AM – 6:00 PM' },
};

test('the printed bill stays black on white: none of the dark theme reaches .bill-print', async ({ browser }) => {
  const { context, page } = await phone(browser, 'admin', 'Owner Test');
  await page.route('**/api/own-bills/*', (route) => route.fulfill({ json: { bill: BILL, revisions: [], ticket_id: 1 } }));
  await page.goto('/bills/9000010/print?noprint=1');
  await expect(page.locator('.bill-print .sheet').first()).toBeVisible();
  const look = () =>
    page.evaluate(() => {
      const s = (e: Element) => getComputedStyle(e);
      const bill = document.querySelector('.bill-print') as Element;
      const all = (sel: string) => [...bill.querySelectorAll(sel)];
      const uniq = (xs: string[]) => [...new Set(xs)];
      return {
        scheme: s(document.documentElement).colorScheme,
        html: s(document.documentElement).backgroundColor,
        body: s(document.body).backgroundColor,
        paper: s(bill).backgroundColor,
        ink: s(bill).color,
        thCase: uniq(all('th').map((e) => s(e).textTransform)),
        thSpacing: uniq(all('th').map((e) => s(e).letterSpacing)),
        topBorder: uniq(all('.top').map((e) => s(e).borderBottomStyle)),
        topShadow: uniq(all('.top').map((e) => s(e).boxShadow)),
        notesBorder: uniq(all('.notes').map((e) => s(e).borderTopStyle)),
        notesBg: uniq(all('.notes').map((e) => s(e).backgroundColor)),
        notesDisplay: uniq(all('.notes').map((e) => s(e).display)),
      };
    });
  const want = {
    scheme: 'light',
    html: 'rgb(255, 255, 255)',
    body: 'rgb(255, 255, 255)',
    paper: 'rgb(255, 255, 255)',
    ink: 'rgb(0, 0, 0)',
    thCase: ['none'],
    thSpacing: ['normal'],
    topBorder: ['none'],
    topShadow: ['none'],
    notesBorder: ['none'],
    notesBg: ['rgba(0, 0, 0, 0)'],
    notesDisplay: ['block'],
  };
  expect(await page.locator('.bill-print th').count()).toBeGreaterThan(0);
  expect(await page.locator('.bill-print .top').count()).toBeGreaterThan(0);
  expect(await page.locator('.bill-print .notes').count()).toBeGreaterThan(0);
  expect(await look()).toEqual(want); // a phone's width: the app's under-600px rules are on
  await page.setViewportSize({ width: 900, height: 1100 });
  expect(await look()).toEqual(want); // the desk's width
  await page.emulateMedia({ media: 'print' });
  expect(await look()).toEqual(want); // on paper
  await page.emulateMedia({ media: 'screen' });
  await noSerious(page);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'print-preview.png'), fullPage: true });
  await context.close();
});
