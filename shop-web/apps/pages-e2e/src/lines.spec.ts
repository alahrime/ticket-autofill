// The desk's lines are Labor or Part, picked first: Add part / Add labor open an entry box with only that kind's
// boxes, Add to bill puts the line in the list and closes the box; a suggestion fills only its own price, and an old
// combined line (price and labor) opens as a Part row and a Labor row, with the same totals.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { car, createTicket, moveTicket, signIn, type Ticket } from './shop';

const SUGG = {
  part: { price: 50, count: 14, low: 45, high: 55, basis: { level: 'model', years: null, make: 'CADILLAC', model: 'XT5', recent: true } },
  labor: { price: 90, count: 1, low: 80, high: 100, basis: { level: 'make', years: null, make: 'CADILLAC', model: 'XT5', recent: false } },
};

async function stubSugg(page: Page, status = 200): Promise<void> {
  await page.route('**/api/price-suggestions*', (route: Route) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status === 200 ? SUGG : { error: 'nope' }) }),
  );
}

async function openTicket(page: Page, body: Record<string, unknown> = {}): Promise<Ticket> {
  await signIn(page.context().request, 'admin', 'Owner Test');
  const t = await createTicket(page.context().request, { ...car(), ...body });
  await page.goto('/admin');
  await page.locator('#board .card', { hasText: t.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
  return t;
}

const rows = (page: Page) => page.locator('#tLines tr');
const last = (page: Page) => rows(page).last();
const entry = (page: Page) => page.locator('#tEntry');
const addBtn = (page: Page, kind: 'part' | 'labor') => page.getByRole('button', { name: kind === 'labor' ? 'Add labor' : 'Add part', exact: true });

async function stored(page: Page, id: number): Promise<Ticket & { lines: Record<string, unknown>[]; totals: Record<string, number> }> {
  const r = await page.context().request.get(`/api/tickets/${id}`);
  expect(r.status()).toBe(200);
  return (await r.json()) as Ticket & { lines: Record<string, unknown>[]; totals: Record<string, number> };
}

/** In the entry box: types the start of the part name until the parts-list hint is loaded, then completes it. */
async function pick(page: Page, name = 'FRONT BRAKE PADS'): Promise<void> {
  const d = entry(page).locator('.d');
  await d.fill(name.slice(0, 11));
  await expect(page.locator(`#part-list option[value="${name}"]`)).toHaveCount(1);
  await d.fill(name);
}

/** Add part / Add labor, the line typed into the entry box, then Add to bill. */
async function addLine(page: Page, kind: 'part' | 'labor', desc: string, charge: string, qty?: string): Promise<void> {
  await addBtn(page, kind).click();
  await entry(page).getByLabel('Description').fill(desc);
  if (qty !== undefined) await entry(page).getByLabel('Qty').fill(qty);
  await entry(page).getByLabel(kind === 'labor' ? 'Labor charge' : 'Price').fill(charge);
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(entry(page)).toHaveCount(0);
}

test('Add labor and Add part open an entry box with only its own boxes; Add to bill puts the line in the list', async ({ page }) => {
  await openTicket(page);
  await expect(page.getByRole('button', { name: 'Add line' })).toHaveCount(0);

  await addBtn(page, 'labor').click();
  await expect(rows(page)).toHaveCount(0); // nothing in the list until it's added
  await expect(entry(page)).toBeVisible();
  await expect(entry(page).getByLabel('Description')).toBeFocused();
  await expect(entry(page).getByLabel('Labor charge')).toBeVisible();
  await expect(entry(page).locator('.q')).toHaveCount(0);
  await expect(entry(page).locator('.p')).toHaveCount(0);
  await expect(entry(page).locator('.kind')).toHaveText('LABOR');
  await expect(entry(page).locator('.kind')).toBeVisible();
  await expect(addBtn(page, 'labor')).toBeHidden(); // no Add buttons while the box is open
  await expect(addBtn(page, 'part')).toBeHidden();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await entry(page).getByLabel('Description').fill('TEST LABOR');
  await entry(page).getByLabel('Labor charge').fill('40.00');
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(entry(page)).toHaveCount(0);
  await expect(addBtn(page, 'labor')).toBeFocused();

  await addBtn(page, 'part').click();
  await expect(entry(page).getByLabel('Description')).toBeFocused();
  await expect(entry(page).getByLabel('Qty')).toHaveValue('1');
  await expect(entry(page).getByLabel('Price')).toBeVisible();
  await expect(entry(page).locator('.l')).toHaveCount(0);
  await expect(entry(page).locator('.kind')).toHaveText('PART');
  await entry(page).getByLabel('Description').fill('TEST PADS');
  await entry(page).getByLabel('Qty').fill('2');
  await entry(page).getByLabel('Price').fill('12.50');
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(entry(page)).toHaveCount(0);
  await expect(addBtn(page, 'part')).toBeFocused();

  await expect(rows(page)).toHaveCount(2);
  const labor = rows(page).nth(0);
  const part = rows(page).nth(1);
  await expect(labor.locator('.kind')).toHaveText('LABOR');
  await expect(labor.locator('.d')).toHaveValue('TEST LABOR');
  await expect(labor.locator('.l')).toHaveValue('40.00');
  await expect(labor.locator('.q')).toHaveCount(0);
  await expect(labor.locator('.p')).toHaveCount(0);
  await expect(part.locator('.kind')).toHaveText('PART');
  await expect(part.locator('.q')).toHaveValue('2');
  await expect(part.locator('.p')).toHaveValue('12.50');
  await expect(part.locator('.l')).toHaveCount(0);
  await expect(part.locator('.lt')).toHaveText('$25.00');
  await expect(page.locator('#tParts')).toHaveText('$25.00');
  await expect(page.locator('#tLabor')).toHaveText('$40.00');
  await expect(page.locator('#tTotal')).toHaveText('$65.00');
  await part.locator('.p').fill('13.00'); // a row in the list stays editable in place
  await expect(part.locator('.lt')).toHaveText('$26.00');
  await expect(page.locator('#tTotal')).toHaveText('$66.00');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#saved')).toHaveText('Saved.');
  const id = Number(/#(\d+)/.exec((await page.locator('#title').textContent()) ?? '')?.[1]);
  const t = await stored(page, id);
  expect(t.lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor']])).toEqual([
    ['TEST LABOR', 1, null, 40],
    ['TEST PADS', 2, 13, null],
  ]);
  await expect(rows(page).nth(0).locator('.kind')).toHaveText('LABOR');
  await expect(rows(page).nth(1).locator('.kind')).toHaveText('PART');
});

test('Oil Change adds its three lines, the labor charge blank and asked for before anything is saved', async ({ page }) => {
  const t = await openTicket(page, { lines: [{ desc: 'WIPERS', price: 10 }] });
  await page.getByRole('button', { name: 'Oil Change' }).click();
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).nth(1).locator('.l')).toBeFocused();
  await expect(rows(page).nth(1).locator('.l')).toHaveValue('');
  await expect(page.locator('#tParts')).toHaveText('$94.94'); // 10 + 19.99 + 5 x 12.99
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.ferr[data-for="lines"]')).toHaveText('Line 2: type the labor charge.');
  expect((await stored(page, t.id)).lines).toHaveLength(1);
  await rows(page).nth(1).locator('.l').fill('45');
  await rows(page).nth(3).locator('.q').fill('6'); // a bigger engine
  if (process.env['LOOK']) await page.locator('#tLines').screenshot({ path: process.env['LOOK'] + '/oil.png' });
  if (process.env['LOOK']) await page.screenshot({ path: process.env['LOOK'] + '/oilpage.png', fullPage: true });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#saved')).toHaveText('Saved.');
  expect((await stored(page, t.id)).lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor']])).toEqual([
    ['WIPERS', 1, 10, null],
    ['OIL CHANGE', 1, null, 45],
    ['OIL FILTER', 1, 19.99, null],
    ['FULLY SYNTHETIC OIL', 6, 12.99, null],
  ]);
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('adding a part then a labor leaves exactly 2 rows and no entry box open', async ({ page }) => {
  const t = await openTicket(page);
  await addLine(page, 'part', 'TEST PADS', '12.50', '2');
  await addLine(page, 'labor', 'TEST LABOR', '40.00');
  await expect(rows(page)).toHaveCount(2);
  await expect(entry(page)).toHaveCount(0);
  await expect(addBtn(page, 'part')).toBeVisible();
  await expect(addBtn(page, 'labor')).toBeVisible();
  expect(await rows(page).locator('.d').evaluateAll((ds) => ds.map((d) => (d as HTMLInputElement).value))).toEqual(['TEST PADS', 'TEST LABOR']);
  await page.getByRole('button', { name: 'Save', exact: true }).click(); // nothing to remove first
  await expect(page.locator('#saved')).toHaveText('Saved.');
  expect((await stored(page, t.id)).lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor']])).toEqual([
    ['TEST PADS', 2, 12.5, null],
    ['TEST LABOR', 1, null, 40],
  ]);
  await expect(rows(page)).toHaveCount(2);
});

test('Enter in the entry box\'s last box adds the line and closes the box', async ({ page }) => {
  await openTicket(page);
  await addBtn(page, 'part').click();
  await entry(page).getByLabel('Description').fill('TEST PADS');
  await entry(page).getByLabel('Price').fill('12.50');
  await entry(page).getByLabel('Price').press('Enter');
  await expect(entry(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(1);
  await expect(last(page).locator('.p')).toHaveValue('12.50');
  await expect(page.locator('#tParts')).toHaveText('$12.50');

  await addBtn(page, 'labor').click();
  await entry(page).getByLabel('Description').fill('TEST LABOR');
  await entry(page).getByLabel('Labor charge').fill('40.00');
  await entry(page).getByLabel('Labor charge').press('Enter');
  await expect(entry(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(2);
  await expect(last(page).locator('.l')).toHaveValue('40.00');
  await expect(page.locator('#tTotal')).toHaveText('$52.50');
});

test('Cancel closes the entry box and adds nothing', async ({ page }) => {
  const t = await openTicket(page);
  await addBtn(page, 'part').click();
  await entry(page).getByLabel('Description').fill('TEST PADS');
  await entry(page).getByLabel('Price').fill('12.50');
  await entry(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(entry(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(0);
  await expect(addBtn(page, 'part')).toBeFocused();
  await expect(addBtn(page, 'labor')).toBeVisible();
  await expect(page.locator('#tTotal')).toHaveText('$0.00');
  await page.getByRole('button', { name: 'Save', exact: true }).click(); // saving after Cancel: still no line
  await expect(page.locator('#saved')).toHaveText('Saved.');
  expect((await stored(page, t.id)).lines).toEqual([]);
  await expect(rows(page)).toHaveCount(0);
});

test('the entry box checks its line as the phone does, and adds nothing until it is right', async ({ page }) => {
  await openTicket(page);
  await addBtn(page, 'labor').click();
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(entry(page).locator('.ferr')).toHaveText('Type a description.');
  await expect(entry(page).getByLabel('Description')).toBeFocused();
  await entry(page).getByLabel('Description').fill('TEST LABOR');
  await entry(page).getByLabel('Description').press('Enter'); // only the last box adds
  await expect(entry(page)).toBeVisible();
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(entry(page).locator('.ferr')).toHaveText('Type the labor charge.');
  await expect(entry(page).getByLabel('Labor charge')).toBeFocused();
  await expect(rows(page)).toHaveCount(0);
  await entry(page).getByRole('button', { name: 'Cancel' }).click();

  await addBtn(page, 'part').click();
  await entry(page).getByLabel('Description').fill('TEST PADS');
  await entry(page).getByLabel('Price').press('Enter');
  await expect(entry(page).locator('.ferr')).toHaveText('Type the part price (0 if none).');
  await expect(entry(page).getByLabel('Price')).toBeFocused();
  await expect(rows(page)).toHaveCount(0);
  await entry(page).getByLabel('Price').fill('0');
  await entry(page).getByLabel('Price').press('Enter');
  await expect(rows(page)).toHaveCount(1);
  await expect(last(page).locator('.p')).toHaveValue('0');
});

test('Save with a line still in the entry box says so and sends nothing', async ({ page }) => {
  const t = await openTicket(page);
  const before = await stored(page, t.id);
  let posts = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/api/tickets')) posts += 1;
  });
  await addBtn(page, 'part').click();
  await entry(page).getByLabel('Description').fill('TEST PADS');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(entry(page).locator('.ferr')).toHaveText('Add this line to the bill, or Cancel it, first.');
  await expect(entry(page).getByLabel('Description')).toBeFocused();
  expect(posts).toBe(0);
  expect((await stored(page, t.id)).version).toBe(before.version);
});

test('a new row left completely empty is ignored on Save', async ({ page }) => {
  const t = await openTicket(page, { lines: [{ desc: 'TEST LABOR', qty: 1, price: null, labor: '40.00' }] });
  await addLine(page, 'part', 'TEST PADS', '12.50');
  await expect(rows(page)).toHaveCount(2);
  await last(page).locator('.d').fill(''); // the new (never saved) row, emptied
  await last(page).locator('.p').fill('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#saved')).toHaveText('Saved.');
  await expect(page.locator('.ferr[data-for="lines"]')).toHaveText('');
  const after = await stored(page, t.id);
  expect(after.lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor']])).toEqual([['TEST LABOR', 1, null, 40]]);
  await expect(rows(page)).toHaveCount(1);
  await expect(page.locator('#tTotal')).toHaveText('$40.00');
});

test('a saved line cleared completely is not deleted silently: Save shows the line error, Remove line deletes it', async ({ page }) => {
  const t = await openTicket(page, {
    lines: [
      { desc: 'TEST PADS', qty: 1, price: '12.50', labor: null },
      { desc: 'TEST LABOR', qty: 1, price: null, labor: '40.00' },
    ],
  });
  const before = await stored(page, t.id);
  await rows(page).nth(0).locator('.d').fill('');
  await rows(page).nth(0).locator('.p').fill('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.ferr[data-for="lines"]')).toHaveText('Line 1: type the part price (0 if none).');
  await expect(rows(page).nth(0).locator('.p')).toBeFocused();
  expect((await stored(page, t.id)).version).toBe(before.version);
  await rows(page).nth(0).getByRole('button', { name: 'Remove line' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#saved')).toHaveText('Saved.');
  expect((await stored(page, t.id)).lines.map((l) => l['desc'])).toEqual(['TEST LABOR']);
});

test('typing in the entry box marks the ticket changed', async ({ page }) => {
  await openTicket(page);
  await addBtn(page, 'part').click();
  await entry(page).getByLabel('Description').fill('TEST PADS');
  await entry(page).getByRole('button', { name: 'Cancel' }).click();
  let asked = '';
  page.once('dialog', (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await page.getByRole('button', { name: 'Back to board' }).click();
  expect(asked).toContain('Leave without saving');
});

test('a parts-list pick on Add labor fills only the labor charge, on Add part only the price', async ({ page }) => {
  await stubSugg(page, 404); // no history: the parts list's own prices ($100 part, $100 labor)
  await openTicket(page);
  await addBtn(page, 'labor').click();
  await pick(page);
  await expect(entry(page).locator('.l')).toHaveValue('100.00');
  await expect(entry(page).locator('.p')).toHaveCount(0);
  await expect(entry(page).locator('.code')).toHaveText('Code FBP');
  await expect(page.locator('#tLabor')).toHaveText('$0.00'); // not on the bill yet
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(last(page).locator('.l')).toHaveValue('100.00');
  await expect(last(page).locator('.code')).toHaveText('Code FBP');
  await expect(page.locator('#tParts')).toHaveText('$0.00');
  await expect(page.locator('#tLabor')).toHaveText('$100.00');

  await addBtn(page, 'part').click();
  await pick(page);
  await expect(entry(page).locator('.p')).toHaveValue('100.00');
  await expect(entry(page).locator('.l')).toHaveCount(0);
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(last(page).locator('.p')).toHaveValue('100.00');
  await expect(page.locator('#tParts')).toHaveText('$100.00');
  await expect(page.locator('#tLabor')).toHaveText('$100.00');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#saved')).toHaveText('Saved.');
  const id = Number(/#(\d+)/.exec((await page.locator('#title').textContent()) ?? '')?.[1]);
  expect((await stored(page, id)).lines.map((l) => [l['code'], l['price'], l['labor']])).toEqual([
    ['FBP', null, 100],
    ['FBP', 100, null],
  ]);
});

test('a suggested price from history fills only the kind, says only that kind, and goes into the list with the line', async ({ page }) => {
  await stubSugg(page);
  await openTicket(page);
  await addBtn(page, 'labor').click();
  await pick(page);
  await expect(entry(page).locator('.l')).toHaveValue('90.00');
  await expect(entry(page).locator('.sugg')).toContainText('Labor: from 1 job');
  await expect(entry(page).locator('.sugg')).not.toContainText('Part:');
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(last(page).locator('.sugg')).toContainText('Labor: from 1 job');

  await addBtn(page, 'part').click();
  await pick(page);
  await expect(entry(page).locator('.p')).toHaveValue('50.00');
  await expect(entry(page).locator('.sugg')).toContainText('Part: from 14 jobs');
  await expect(entry(page).locator('.sugg')).not.toContainText('Labor:');
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(last(page).locator('.p')).toHaveValue('50.00');
  await expect(last(page).locator('.sugg')).toContainText('Part: from 14 jobs');
  await expect(page.locator('#tParts')).toHaveText('$50.00');
  await expect(page.locator('#tLabor')).toHaveText('$90.00');
});

test('an old combined line opens as a Part row and a Labor row, and saves that way with the same totals', async ({ page }) => {
  const t = await openTicket(page, {
    lines: [
      { desc: 'TEST PADS', qty: 1, price: '100.00', labor: '50.00' },
      { desc: 'TEST ROTORS', qty: '1.5', price: '3.33', labor: '0.01', code: 'RBP' }, // 4.995 -> 5.00, half-up
    ],
  });
  const before = await stored(page, t.id);
  expect(before.lines).toHaveLength(2);
  const want = before.totals;

  await expect(rows(page)).toHaveCount(4);
  const kinds = await rows(page).locator('.kind').allTextContents();
  expect(kinds).toEqual(['PART', 'LABOR', 'PART', 'LABOR']);
  await expect(rows(page).nth(0).locator('.d')).toHaveValue('TEST PADS');
  await expect(rows(page).nth(0).locator('.q')).toHaveValue('1');
  await expect(rows(page).nth(0).locator('.p')).toHaveValue('100.00');
  await expect(rows(page).nth(1).locator('.d')).toHaveValue('TEST PADS');
  await expect(rows(page).nth(1).locator('.l')).toHaveValue('50.00');
  await expect(rows(page).nth(2).locator('.q')).toHaveValue('1.5');
  await expect(rows(page).nth(2).locator('.lt')).toHaveText('$5.00');
  await expect(rows(page).nth(3).locator('.l')).toHaveValue('0.01');
  const money = (n: number) => '$' + n.toFixed(2);
  await expect(page.locator('#tParts')).toHaveText(money(want['parts'] as number));
  await expect(page.locator('#tLabor')).toHaveText(money(want['labor'] as number));
  await expect(page.locator('#tTotal')).toHaveText(money(want['total'] as number));
  expect([want['parts'], want['labor'], want['total']]).toEqual([105, 50.01, 155.01]);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#saved')).toHaveText('Saved.');
  const after = await stored(page, t.id);
  expect(after.lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor'], l['code']])).toEqual([
    ['TEST PADS', 1, 100, null, ''],
    ['TEST PADS', 1, null, 50, ''],
    ['TEST ROTORS', 1.5, 3.33, null, 'RBP'],
    ['TEST ROTORS', 1, null, 0.01, ''],
  ]);
  expect(after.totals).toEqual(want);
  await expect(rows(page)).toHaveCount(4);
  await expect(page.locator('#tParts')).toHaveText(money(want['parts'] as number));
  await expect(page.locator('#tLabor')).toHaveText(money(want['labor'] as number));
  await expect(page.locator('#tTotal')).toHaveText(money(want['total'] as number));
});

for (const kind of ['labor', 'part'] as const) {
  test(`a ${kind} row whose charge was cleared shows the field error and nothing is saved`, async ({ page }) => {
    const t = await openTicket(page, {
      lines: [kind === 'labor' ? { desc: 'TEST LABOR', qty: 1, price: null, labor: '40.00' } : { desc: 'TEST PADS', qty: 1, price: '12.50', labor: null }],
    });
    const before = await stored(page, t.id);
    let posts = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/api/tickets')) posts += 1;
    });
    await expect(rows(page)).toHaveCount(1);
    await last(page).locator(kind === 'labor' ? '.l' : '.p').fill(''); // the description stays: not an empty row
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.ferr[data-for="lines"]')).toHaveText(
      kind === 'labor' ? 'Line 1: type the labor charge.' : 'Line 1: type the part price (0 if none).',
    );
    await expect(last(page).locator(kind === 'labor' ? '.l' : '.p')).toBeFocused();
    await expect(page.locator('#saved')).not.toHaveText('Saved.');
    expect(posts).toBe(0);
    expect((await stored(page, t.id)).version).toBe(before.version);

    await last(page).locator(kind === 'labor' ? '.l' : '.p').fill('0');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('#saved')).toHaveText('Saved.');
    await expect(page.locator('.ferr[data-for="lines"]')).toHaveText('');
  });
}

/** Opens ticket `t` on `page`, signed in as the admin in its own context. */
async function openSame(page: Page, t: Ticket): Promise<void> {
  await signIn(page.context().request, 'admin', 'Owner Test');
  await page.goto('/admin');
  await page.locator('#board .card', { hasText: t.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
}

for (const [what, line, kind, saved] of [
  ['price 10 and labor 0', { price: '10.00', labor: '0.00' }, 'PART', [1, 10, null]],
  ['price 0 and labor 50', { price: '0.00', labor: '50.00' }, 'LABOR', [1, null, 50]],
  ['price 0 and labor 0', { price: '0.00', labor: '0.00' }, 'PART', [1, 0, null]],
] as const) {
  test(`a stored line with ${what} is one ${kind} row, and the totals stay after Save`, async ({ page }) => {
    const t = await openTicket(page, { lines: [{ desc: 'TEST PADS', qty: 1, ...line }] });
    const want = (await stored(page, t.id)).totals;
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).locator('.kind')).toHaveText(kind);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('#saved')).toHaveText('Saved.');
    const after = await stored(page, t.id);
    expect(after.lines.map((l) => [l['qty'], l['price'], l['labor']])).toEqual([saved]);
    expect(after.totals).toEqual(want);
    await expect(rows(page)).toHaveCount(1);
  });
}

test('a stored Labor line keeps its qty when saved, and a stale save does not list it as changed', async ({ page, browser }) => {
  const t = await openTicket(page, { lines: [{ desc: 'TEST LABOR', qty: 3, price: null, labor: '50.00' }] });
  const want = (await stored(page, t.id)).totals;
  await expect(rows(page).locator('.kind')).toHaveText('LABOR');
  await expect(page.locator('#tLabor')).toHaveText('$50.00');
  await page.locator('#t-first').fill('JANET'); // the desk is typing ...
  const other = await browser.newContext();
  await signIn(other.request, 'admin', 'Owner Test');
  const cur = await stored(page, t.id); // ... while another device saves the ticket
  expect((await other.request.post(`/api/tickets/${t.id}`, { data: { version: cur.version, request: 'TEST NOTE' } })).status()).toBe(200);
  await other.close();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#unsaved')).toBeVisible();
  await expect(page.locator('#unsaved')).toContainText('First name: JANET');
  await expect(page.locator('#unsaved')).not.toContainText('Lines:'); // the qty-3 labor line is unchanged
  await page.getByRole('button', { name: 'Put my changes back' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#saved')).toHaveText('Saved.');
  const after = await stored(page, t.id);
  expect(after.lines.map((l) => [l['qty'], l['price'], l['labor']])).toEqual([[3, null, 50]]);
  expect(after.totals).toEqual(want);
});

test('Update suggested prices on a Labor row: stale after a make change, refreshed, hidden once typed over', async ({ page }) => {
  const seen: URL[] = [];
  let labor = 90;
  await page.route('**/api/price-suggestions*', (route: Route) => {
    seen.push(new URL(route.request().url()));
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...SUGG, labor: { ...SUGG.labor, price: labor } }) });
  });
  await openTicket(page);
  await addBtn(page, 'labor').click();
  await pick(page);
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(last(page).locator('.l')).toHaveValue('90.00');
  const link = page.getByRole('button', { name: /Update suggested prices/ });
  await expect(link).toHaveCount(0);

  await page.locator('#t-make').fill('Honda');
  await expect(link).toBeVisible();
  labor = 95;
  await link.click();
  await expect(last(page).locator('.l')).toHaveValue('95.00');
  expect(seen).toHaveLength(2);
  expect(seen[1].searchParams.get('make')).toBe('HONDA');
  expect(seen[1].searchParams.get('qty')).toBe('1');
  await expect(link).toHaveCount(0);
  await expect(page.locator('#tLabor')).toHaveText('$95.00');

  await page.locator('#t-make').fill('Acura');
  await expect(link).toBeVisible();
  await last(page).locator('.l').fill('70.00'); // the desk's own charge: nothing left to update
  await expect(link).toHaveCount(0);
});

test('a stale save of a combined line, put back, has one Labor row, not two', async ({ page, browser }) => {
  const t = await openTicket(page, { lines: [{ desc: 'TEST PADS', qty: 1, price: '100.00', labor: '50.00' }] });
  await rows(page).nth(0).locator('.p').fill('120.00'); // B: typing, unsaved
  const ctxA = await browser.newContext();
  const a = await ctxA.newPage();
  await openSame(a, t);
  await a.getByRole('button', { name: 'Save', exact: true }).click(); // A: saved, now split on the server
  await expect(a.locator('#saved')).toHaveText('Saved.');
  await ctxA.close();
  expect((await stored(page, t.id)).lines).toHaveLength(2);

  await page.getByRole('button', { name: 'Save', exact: true }).click(); // B: refused, the version moved on
  await expect(page.locator('#unsaved')).toBeVisible();
  await page.getByRole('button', { name: 'Put my changes back' }).click();
  expect(await rows(page).locator('.kind').allTextContents()).toEqual(['PART', 'LABOR']);
  await expect(rows(page).nth(0).locator('.p')).toHaveValue('120.00');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#saved')).toHaveText('Saved.');
  const after = await stored(page, t.id);
  expect(after.lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor']])).toEqual([
    ['TEST PADS', 1, 120, null],
    ['TEST PADS', 1, null, 50],
  ]);
});

test('the line error is announced', async ({ page }) => {
  await openTicket(page);
  await expect(page.locator('.ferr[data-for="lines"]')).toHaveAttribute('role', 'status');
});

test('a stale save, put back, keeps a new Labor line the other device added beside a combined line it kept', async ({ page, browser }) => {
  const t = await openTicket(page, { lines: [{ desc: 'TEST PADS', qty: 1, price: '100.00', labor: '50.00' }] });
  await rows(page).nth(0).locator('.p').fill('120.00'); // B: typing, unsaved
  const base = await stored(page, t.id);
  const other = await browser.newContext(); // A: an older page, the line kept combined, and a new Labor line
  await signIn(other.request, 'admin', 'Owner Test');
  const r = await other.request.post(`/api/tickets/${t.id}`, {
    data: { version: base.version, lines: [base.lines[0], { desc: 'TEST PADS', qty: 1, price: null, labor: '50.00' }] },
  });
  expect(r.status()).toBe(200);
  await other.close();

  await page.getByRole('button', { name: 'Save', exact: true }).click(); // B: refused
  await expect(page.locator('#unsaved')).toBeVisible();
  await page.getByRole('button', { name: 'Put my changes back' }).click();
  await expect(page.locator('#tErr')).toContainText('with 1 the other device added');
  expect(await rows(page).locator('.kind').allTextContents()).toEqual(['PART', 'LABOR', 'LABOR']);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#saved')).toHaveText('Saved.');
  const after = await stored(page, t.id);
  expect(after.lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor']])).toEqual([
    ['TEST PADS', 1, 120, null],
    ['TEST PADS', 1, null, 50],
    ['TEST PADS', 1, null, 50],
  ]);
});

test('a line still in the entry box stops Approve & print and Add deposit until it is added', async ({ page }) => {
  const t = await openTicket(page, { mechanic: 'Al Fixit', lines: [{ desc: 'TEST PADS', qty: 1, price: '12.50', labor: null }] });
  const before = await stored(page, t.id);
  let posts = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/api/tickets')) posts += 1;
  });
  await addBtn(page, 'labor').click();
  await entry(page).getByLabel('Description').fill('TEST LABOR ENTRY');
  await entry(page).getByLabel('Labor charge').fill('30.00');
  for (const name of ['Approve & print', 'Add deposit']) {
    if (name === 'Add deposit') await page.locator('#d-amount').fill('10');
    await page.getByRole('button', { name, exact: true }).click();
    await expect(entry(page).locator('.ferr')).toHaveText('Add this line to the bill, or Cancel it, first.');
    await expect(entry(page).getByLabel('Description')).toBeFocused();
  }
  await page.waitForTimeout(300);
  expect(posts).toBe(0);
  expect((await stored(page, t.id)).version).toBe(before.version);

  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  // the deposit typed above was never added: it stops Approve & print too, rather than being lost
  await page.getByRole('button', { name: 'Approve & print', exact: true }).click();
  await expect(page.locator('#tErr')).toHaveText('Press Add deposit first, or clear the deposit boxes.');
  expect(posts).toBe(0);
  await page.locator('#d-amount').fill('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await stored(page, t.id)).lines.map((l) => [l['desc'], l['labor']])).toEqual([
    ['TEST PADS', null],
    ['TEST LABOR ENTRY', 30],
  ]);

  // on an approved ticket (a v1 one, sent to billing): Approve & print is held the same way
  const approved = await moveTicket(page.context().request, await stored(page, t.id), 'approved');
  await page.goto('/admin');
  await page.locator('#board .col.approved .card', { hasText: approved.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
  await addBtn(page, 'part').click();
  await entry(page).getByLabel('Description').fill('TEST PART ENTRY');
  await page.getByRole('button', { name: 'Approve & print' }).click();
  await expect(entry(page).locator('.ferr')).toHaveText('Add this line to the bill, or Cancel it, first.');
  expect((await stored(page, t.id)).status).toBe('approved');
});

test('a line still in the entry box stops Send back', async ({ page }) => {
  const r = await page.context().request;
  await signIn(r, 'admin', 'Owner Test');
  const made = await createTicket(r, { ...car(), mechanic: 'Al Fixit', lines: [{ desc: 'TEST PADS', qty: 1, price: '12.50', labor: null }] });
  const working = await (await r.post(`/api/tickets/${made.id}/move`, { data: { version: made.version, to: 'working', mechanic: 'Al Fixit' } })).json();
  const review = await (await r.post(`/api/tickets/${made.id}/move`, { data: { version: (working as Ticket & { version: number }).version, to: 'review' } })).json();
  expect((review as Ticket & { status: string }).status).toBe('review');
  await page.goto('/admin');
  await page.locator('#board .card', { hasText: made.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${made.id}`);
  let asked = 0;
  page.on('dialog', (d) => {
    asked += 1;
    void d.dismiss();
  });
  await addBtn(page, 'part').click();
  await entry(page).getByLabel('Description').fill('TEST PART ENTRY');
  await page.getByRole('button', { name: 'Send back' }).click();
  await expect(entry(page).locator('.ferr')).toHaveText('Add this line to the bill, or Cancel it, first.');
  expect(asked).toBe(0); // not even the note's question
  await entry(page).getByRole('button', { name: 'Cancel' }).click();
  await page.locator('#d-amount').fill('10'); // a deposit typed, not added
  await page.getByRole('button', { name: 'Send back' }).click();
  await expect(page.locator('#tErr')).toHaveText('Press Add deposit first, or clear the deposit boxes.');
  expect(asked).toBe(0);
  expect((await stored(page, made.id)).status).toBe('review');
});
