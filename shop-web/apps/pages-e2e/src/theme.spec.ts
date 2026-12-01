// The dark theme on a 375x812 phone: the desk board, a desk ticket with its lines and the entry box open, the
// technician's job view and Bill history have no serious or critical axe findings (colour contrast included), the
// pages ask for dark native controls, and the printed bill stays black on white. With DARK_SHOTS set to a folder,
// each screen is also saved there as dark-*.png (made-up data only).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { join } from 'node:path';
import { car, createTicket, moveTicket, signIn, type Ticket } from './shop';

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
  const [display, label] = await results
    .locator('tbody td')
    .first()
    .evaluate((td) => [getComputedStyle(td).display, getComputedStyle(td, '::before').content]);
  expect([display, label]).toEqual(['flex', '"Date"']); // a card, its fields named
  await noSerious(page);
  await shot(page, 'bill-history');
  await context.close();
});

test('the print page stays black on white: the dark theme never reaches .bill-print', async ({ browser }) => {
  const { context, page } = await phone(browser, 'admin', 'Owner Test');
  await page.addInitScript(() => {
    window.print = () => undefined;
  });
  await page.goto('/bills/9000010/print');
  await expect(page.getByRole('alert')).toBeVisible();
  const c = await page.evaluate(() => {
    const s = (e: Element, p = '') => getComputedStyle(e, p || null);
    const bill = document.querySelector('.bill-print') as Element;
    return {
      scheme: s(document.documentElement).colorScheme,
      html: s(document.documentElement).backgroundColor,
      body: s(document.body).backgroundColor,
      ink: s(bill).color,
      paper: s(bill).backgroundColor,
    };
  });
  expect(c).toEqual({ scheme: 'light', html: 'rgb(255, 255, 255)', body: 'rgb(255, 255, 255)', ink: 'rgb(0, 0, 0)', paper: 'rgb(255, 255, 255)' });
  await noSerious(page);
  await context.close();
});
