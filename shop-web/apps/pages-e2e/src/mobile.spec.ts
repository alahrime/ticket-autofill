// Both pages on an iPhone-size screen (375x812): every box is big enough to tap without the page zooming (font
// >= 16px, >= 44px tall), nothing scrolls sideways, a line's boxes stack, and make / model are a searchable
// combobox (filter by typing, tap or keyboard to pick, Escape closes, a make not on the list is kept).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './global-setup';
import { car, createTicket, moveTicket, signedInPage, signIn, type Ticket } from './shop';

const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true };
const CARS = JSON.parse(readFileSync(join(REPO, 'vehicles.json'), 'utf8')) as Record<
  string,
  Record<string, [number, number]>
>;
const HONDA = Object.keys(CARS['HONDA'] ?? {});
const HONDA_1995 = Object.entries(CARS['HONDA'] ?? {})
  .filter(([, [a, b]]) => a <= 1995 && 1995 <= b)
  .map(([m]) => m);

const phone = (browser: Browser) => (): Promise<BrowserContext> => browser.newContext(PHONE);

/** Every visible text box, select and textarea under `root`: [what it is, font px, height px]. */
function boxes(root: Locator): Promise<Array<[string, number, number]>> {
  return root.evaluate((r) =>
    [...r.querySelectorAll('input, select, textarea')]
      .filter((e) => !['checkbox', 'radio', 'hidden'].includes((e as HTMLInputElement).type))
      .filter((e) => (e as HTMLElement).offsetParent !== null)
      .map((e) => {
        const b = e.getBoundingClientRect();
        const name = e.id || e.getAttribute('name') || e.className || e.tagName;
        return [name, parseFloat(getComputedStyle(e).fontSize), b.height] as [string, number, number];
      }),
  );
}

async function expectTappable(root: Locator): Promise<void> {
  const found = await boxes(root);
  expect(found.length).toBeGreaterThan(0);
  for (const [name, font, height] of found) {
    expect(font, `${name} font-size`).toBeGreaterThanOrEqual(16);
    expect(height, `${name} height`).toBeGreaterThanOrEqual(44);
  }
}

async function expectNoSideways(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
}

/** The boxes of one line stack: one per row, each the row's full width. */
async function expectStacked(row: Locator, sel: string[]): Promise<void> {
  // measured at one moment: the phone's line form scrolls into view smoothly
  const [rowWidth, found] = await row.evaluate((r, ss) => {
    const at = (e: Element | null) => (e ? e.getBoundingClientRect() : null);
    return [r.getBoundingClientRect().width, ss.map((s) => at(r.querySelector(s))).map((b) => b && { y: b.y, w: b.width, h: b.height })];
  }, sel);
  let lastY = -Infinity;
  for (const [i, s] of sel.entries()) {
    const b = found[i];
    expect(b, s).toBeTruthy();
    if (!b) return;
    expect(b.w, `${s} full width`).toBeGreaterThanOrEqual(rowWidth * 0.85);
    expect(b.y, `${s} below the one before`).toBeGreaterThan(lastY);
    lastY = b.y + b.h - 1;
  }
}

/** The options a combobox shows now. */
async function shown(page: Page, box: Locator): Promise<string[]> {
  await expect(box).toHaveAttribute('aria-expanded', 'true');
  const id = await box.getAttribute('aria-controls');
  const list = page.locator(`[id="${id}"]`);
  await expect(list).toHaveAttribute('role', 'listbox');
  await expect(list).toBeVisible();
  return list.getByRole('option').allTextContents();
}

async function deskTicket(browser: Browser, body: Record<string, unknown> = {}): Promise<{ page: Page; t: Ticket; close: () => Promise<void> }> {
  const context = await browser.newContext(PHONE);
  await signIn(context.request, 'admin', 'Owner Test');
  const t = await createTicket(context.request, { ...car(), ...body });
  const page = await context.newPage();
  await page.goto('/admin');
  await page.locator('#board .card', { hasText: t.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
  return { page, t, close: () => context.close() };
}

const LINES = [
  { desc: 'TEST PADS', qty: 2, price: 12.5, labor: null },
  { desc: 'TEST LABOR', qty: 1, price: null, labor: 40 },
];

test('desk at 375px: boxes >= 16px and >= 44px tall, no sideways scroll, a line stacks with its tag', async ({ browser }) => {
  const { page, close } = await deskTicket(browser, { lines: LINES });
  await expect(page.locator('#tLines tr')).toHaveCount(2);
  await expectTappable(page.locator('#viewTicket'));
  await expectNoSideways(page);
  const part = page.locator('#tLines tr').nth(0);
  const labor = page.locator('#tLines tr').nth(1);
  await expect(part.locator('.kind')).toBeVisible();
  await expect(part.locator('.kind')).toHaveText('PART');
  await expect(labor.locator('.kind')).toBeVisible();
  await expect(labor.locator('.kind')).toHaveText('LABOR');
  await expectStacked(part, ['.d', '.q', '.p']);
  await expectStacked(labor, ['.d', '.l']);
  await expect(part.locator('.q')).toHaveAttribute('inputmode', 'decimal');
  await expect(part.locator('.p')).toHaveAttribute('inputmode', 'decimal');
  await expect(labor.locator('.l')).toHaveAttribute('inputmode', 'decimal');
  for (const b of await page.locator('#tLines button:visible').all()) {
    expect((await b.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  // the entry box for a new line too: its boxes stack, its buttons are tappable
  await page.getByRole('button', { name: 'Add part' }).click();
  const entry = page.locator('#tEntry');
  await expect(entry).toBeVisible();
  await expectTappable(page.locator('#viewTicket'));
  await expectTappable(entry);
  await expectStacked(entry, ['.d', '.q', '.p']);
  await expect(entry.locator('.q')).toHaveAttribute('inputmode', 'decimal');
  await expect(entry.locator('.p')).toHaveAttribute('inputmode', 'decimal');
  for (const b of await entry.locator('button:visible').all()) {
    expect((await b.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await expectNoSideways(page);
  await entry.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Add labor' }).click();
  await expectTappable(entry);
  await expectStacked(entry, ['.d', '.l']);
  await expect(entry.locator('.l')).toHaveAttribute('inputmode', 'decimal');
  await expectNoSideways(page);
  await entry.getByLabel('Description').fill('TEST LABOR');
  // and the board
  page.once('dialog', (d) => void d.accept()); // leave the typed line unsaved
  await page.getByRole('button', { name: 'Back to board' }).click();
  await expectNoSideways(page);
  await close();
});

test('phone at 375px: the line forms and the new-customer form have boxes >= 16px and >= 44px tall', async ({ browser }) => {
  const desk = await browser.newContext();
  await signIn(desk.request, 'admin', 'Owner Test');
  const made = await createTicket(desk.request, { ...car(), lines: LINES });
  await desk.close();
  const { context, page } = await signedInPage(phone(browser), 'mechanic', 'Al Fixit');
  const t = await moveTicket(context.request, made, 'working');
  await page.goto(`/tech#t${t.id}`);
  await expect(page.locator('#jcust')).toBeVisible();
  await expectTappable(page.locator('#job'));
  await expectNoSideways(page);

  await page.getByRole('button', { name: 'Add part' }).click();
  await expect(page.locator('#lineform')).toBeVisible();
  await expectTappable(page.locator('#lineform'));
  await expectStacked(page.locator('#lineform'), ['#ldesc', '#lqty', '#lprice']);
  await expect(page.locator('#lqty')).toHaveAttribute('inputmode', 'decimal');
  await expect(page.locator('#lprice')).toHaveAttribute('inputmode', 'decimal');
  await expectNoSideways(page);
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Add labor' }).click();
  await expectTappable(page.locator('#lineform'));
  await expect(page.locator('#llabor')).toHaveAttribute('inputmode', 'decimal');
  await expectNoSideways(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  for (const b of await page.locator('#lines button:visible').all()) {
    expect((await b.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }

  await page.locator('#back').click();
  await page.getByRole('button', { name: 'New customer' }).click();
  await expectTappable(page.locator('#custform'));
  await expectNoSideways(page);
  await context.close();
});

/** The make / model combobox, the same on both pages. `save` saves the form; returns the make it sent. */
async function comboChecks(page: Page, root: Locator, save: () => Promise<string>): Promise<void> {
  const make = root.getByRole('combobox', { name: 'Make' });
  const model = root.getByRole('combobox', { name: 'Model' });
  const year = root.getByLabel('Year');
  await expect(root.locator('datalist#make-list, datalist#model-list')).toHaveCount(0);
  await expect(page.locator('#make-list, #model-list')).toHaveCount(0);
  await expect(make).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('listbox', { name: 'Make choices', includeHidden: true })).toHaveCount(1);
  await expect(page.getByRole('listbox', { name: 'Model choices', includeHidden: true })).toHaveCount(1);

  // typing "hon" lists HONDA; tapping it sets it
  await year.fill('');
  await make.fill('hon');
  expect(await shown(page, make)).toEqual(['HONDA']);
  await page.getByRole('option', { name: 'HONDA' }).tap();
  await expect(make).toHaveValue('HONDA');
  await expect(make).toHaveAttribute('aria-expanded', 'false');

  // the model lists only HONDA's; with year 1995 only those built then
  // (focus alone doesn't open it; a tap on the focused box does, and Alt+ArrowDown does)
  await model.fill('');
  await model.press('Escape');
  await year.focus();
  await model.focus();
  await expect(model).toBeFocused();
  await expect(model).toHaveAttribute('aria-expanded', 'false');
  await model.tap();
  expect((await shown(page, model)).sort()).toEqual([...HONDA].sort());
  await model.press('Escape');
  await year.fill('1995');
  await model.focus();
  await expect(model).toHaveAttribute('aria-expanded', 'false');
  await model.press('Alt+ArrowDown');
  expect((await shown(page, model)).sort()).toEqual([...HONDA_1995].sort());
  await expect(model).not.toHaveAttribute('aria-activedescendant', /.+/); // Alt+ArrowDown opens, highlights nothing

  // axe on the open list
  const id = (await model.getAttribute('aria-controls')) as string;
  const axe = await new AxeBuilder({ page }).include(`[id="${id}"]`).include(`[aria-controls="${id}"]`).analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);

  // ArrowDown moves the highlight (aria-activedescendant, aria-selected); Enter picks it
  await model.press('ArrowDown');
  const first = page.locator(`[id="${id}"] [role="option"]`).first();
  const firstId = (await first.getAttribute('id')) as string;
  await expect(model).toHaveAttribute('aria-activedescendant', firstId);
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await model.press('ArrowDown');
  const second = page.locator(`[id="${id}"] [role="option"]`).nth(1);
  await expect(model).toHaveAttribute('aria-activedescendant', (await second.getAttribute('id')) as string);
  await expect(first).toHaveAttribute('aria-selected', 'false');
  await model.press('ArrowUp');
  await expect(model).toHaveAttribute('aria-activedescendant', firstId);
  const want = (await first.textContent()) as string;
  await model.press('Enter');
  await expect(model).toHaveValue(want);
  await expect(model).toHaveAttribute('aria-expanded', 'false');
  await expect(model).not.toHaveAttribute('aria-activedescendant', /.+/);

  // Escape closes the list
  await model.fill('C');
  await expect(model).toHaveAttribute('aria-expanded', 'true');
  await model.press('Escape');
  await expect(model).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator(`[id="${id}"]`)).toBeHidden();
  await expect(model).toHaveValue('C'); // what was typed stays
  await model.fill(want);

  // a make not on the list is kept as typed
  await make.fill('TESTMAKE');
  expect(await page.locator(`[id="${await make.getAttribute('aria-controls')}"] [role="option"]`).count()).toBe(0);
  await expect(make).toHaveAttribute('aria-expanded', 'false');
  await expect(make).toHaveValue('TESTMAKE');
  expect(await save()).toBe('TESTMAKE');
}

test('desk: make and model are a searchable combobox (touch, keyboard, Escape, a make not listed)', async ({ browser }) => {
  const { page, t, close } = await deskTicket(browser);
  await expect(page.getByRole('combobox', { name: 'Make' })).toBeVisible();
  await comboChecks(page, page.locator('#tFields'), async () => {
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('#saved')).toHaveText('Saved.');
    const r = await page.context().request.get(`/api/tickets/${t.id}`);
    return ((await r.json()) as Ticket)['make'] as string;
  });
  await close();
});

test('phone: make and model are a searchable combobox; Enter in the open list does not check in', async ({ browser }) => {
  const { context, page } = await signedInPage(phone(browser), 'mechanic', 'Bo Wrench');
  await page.getByRole('button', { name: 'New customer' }).click();
  const form = page.locator('#custform');
  const c = car();
  await form.getByLabel('First name').fill(c['first'] as string);
  await form.getByLabel('Last name').fill(c['last'] as string);
  await form.getByLabel('Phone').fill(c['phone'] as string);
  await form.getByLabel('Plate').fill(c['plate'] as string);
  await form.getByLabel('What the customer wants done').fill(c['request'] as string);
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/tickets')) posts.push((r.postDataJSON() as { make: string }).make);
  });
  await comboChecks(page, form, async () => {
    expect(posts).toEqual([]); // no Enter above checked the customer in
    await form.getByRole('button', { name: 'Check in' }).click();
    await expect(page.locator('#cerr')).toHaveText('');
    await expect(page.locator('#msg')).toContainText('Checked in');
    return posts[0] as string;
  });
  expect(posts).toHaveLength(1);
  await context.close();
});

/** Tap Make, then tap where the Model box is: the tap reaches Model (no list over it), and Make is unchanged. */
async function tapThrough(page: Page, root: Locator): Promise<void> {
  const make = root.getByRole('combobox', { name: 'Make' });
  const model = root.getByRole('combobox', { name: 'Model' });
  await make.evaluate((e) => e.scrollIntoView({ block: 'center' })); // Make and the Model box below it both on screen
  const before = await make.inputValue();
  await make.tap();
  await expect(make).toBeFocused();
  await expect(make).toHaveAttribute('aria-expanded', 'false');
  const b = await model.boundingBox();
  if (!b) throw new Error('no Model box');
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  await expect(model).toBeFocused();
  await expect(make).toHaveValue(before);
  await expect(model).toHaveAttribute('aria-expanded', 'false');
  // and programmatic focus doesn't open it either
  await make.focus();
  await expect(make).toHaveAttribute('aria-expanded', 'false');
}

test('desk at 375px: tapping Make and then Model reaches Model; Make is unchanged', async ({ browser }) => {
  const { page, close } = await deskTicket(browser);
  const make = page.getByRole('combobox', { name: 'Make' });
  await make.fill(''); // an empty Make: the whole list is what would cover Model
  await make.press('Escape');
  await page.getByLabel('Plate').focus();
  await tapThrough(page, page.locator('#tFields'));
  await close();
});

test('phone at 375px: tapping Make and then Model reaches Model; Make is unchanged', async ({ browser }) => {
  const { context, page } = await signedInPage(phone(browser), 'mechanic', 'Bo Wrench');
  await page.getByRole('button', { name: 'New customer' }).click();
  await expect(page.locator('#custform')).toBeVisible();
  await tapThrough(page, page.locator('#custform'));
  await context.close();
});
