// The phone's lines match the desk: a Part form (qty, price each, no labor) and a Labor form (a charge, no qty or
// price), a pick fills only that kind's price, and an old combined line shows (and saves) as a Part then a Labor line.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { car, createTicket, moveTicket, signedInPage, signIn, type Ticket } from './shop';

type Stored = Ticket & { lines: Record<string, unknown>[]; totals: Record<string, number> };

/** A ticket made at the desk (with `lines`), accepted by Al, open on his phone. */
async function openJob(browser: Browser, lines: unknown[] = []): Promise<{ page: Page; t: Ticket; close: () => Promise<void> }> {
  const desk = await browser.newContext();
  await signIn(desk.request, 'admin', 'Owner Test');
  const made = await createTicket(desk.request, { ...car(), lines });
  await desk.close();
  const phone = await signedInPage(() => browser.newContext(), 'mechanic', 'Al Fixit');
  const t = await moveTicket(phone.context.request, made, 'working');
  await phone.page.goto(`/tech#t${t.id}`);
  await expect(phone.page.locator('#jcust')).toBeVisible();
  return { page: phone.page, t, close: () => phone.context.close() };
}

async function stored(page: Page, id: number): Promise<Stored> {
  const r = await page.context().request.get(`/api/tickets/${id}`);
  expect(r.status()).toBe(200);
  return (await r.json()) as Stored;
}

const cards = (page: Page) => page.locator('#lines .card.line');
const shape = (t: Stored) => t.lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor']]);

test('the Part form has no Labor box, the Labor form no Qty or Price box; each saves only its own price', async ({ browser }) => {
  const { page, t, close } = await openJob(browser);
  await page.getByRole('button', { name: 'Add part' }).click();
  await expect(page.locator('#lftitle')).toHaveText('Add part');
  await expect(page.locator('#lqty')).toBeVisible();
  await expect(page.locator('#lprice')).toBeVisible();
  await expect(page.locator('#llabor')).toBeHidden();
  await page.locator('#ldesc').fill('TEST PADS');
  await page.locator('#lqty').fill('2');
  await page.locator('#lprice').fill('12.50');
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();

  await page.getByRole('button', { name: 'Add labor' }).click();
  await expect(page.locator('#lftitle')).toHaveText('Add labor');
  await expect(page.locator('#llabor')).toBeVisible();
  await expect(page.locator('#lqty')).toBeHidden();
  await expect(page.locator('#lprice')).toBeHidden();
  await page.locator('#ldesc').fill('TEST LABOR');
  await page.locator('#llabor').fill('40');
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();

  await expect(cards(page)).toHaveCount(2);
  expect(await cards(page).locator('.kind').allTextContents()).toEqual(['PART', 'LABOR']);
  const s = await stored(page, t.id);
  expect(shape(s)).toEqual([
    ['TEST PADS', 2, 12.5, null],
    ['TEST LABOR', 1, null, 40],
  ]);
  await close();
});

test('a parts-list pick fills only the price of the form: price on a Part, labor on a Labor', async ({ browser }) => {
  const { page, t, close } = await openJob(browser);
  await page.getByRole('button', { name: 'Add labor' }).click();
  await page.locator('#ldesc').fill('FRONT BRAKE');
  const hint = page.locator('#hints button', { hasText: 'FRONT BRAKE PADS' });
  await expect(hint).toContainText('Labor $100.00');
  await expect(hint).not.toContainText('Part');
  await hint.click();
  await expect(page.locator('#ldesc')).toHaveValue('FRONT BRAKE PADS');
  await expect(page.locator('#llabor')).toHaveValue('100.00');
  await expect(page.locator('#lprice')).toHaveValue('');
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();

  await page.getByRole('button', { name: 'Add part' }).click();
  await page.locator('#ldesc').fill('FRONT BRAKE');
  await expect(hint).toContainText('Part $100.00');
  await expect(hint).not.toContainText('Labor');
  await hint.click();
  await expect(page.locator('#lprice')).toHaveValue('100.00');
  await expect(page.locator('#llabor')).toHaveValue('');
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();

  const s = await stored(page, t.id);
  expect(s.lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor'], l['code']])).toEqual([
    ['FRONT BRAKE PADS', 1, null, 100, 'FBP'], // as on the desk: the pick's code rides along
    ['FRONT BRAKE PADS', 1, 100, null, 'FBP'],
  ]);
  await close();
});

const COMBINED = [
  { desc: 'TEST PADS', qty: 1, price: '100.00', labor: '50.00', code: 'PADS' },
  { desc: 'TEST ROTORS', qty: '1.5', price: '3.33', labor: '0.01' },
];

test('a combined line shows as a Part line then a Labor line; editing the Part saves them split, same totals', async ({ browser }) => {
  const { page, t, close } = await openJob(browser, COMBINED);
  const want = (await stored(page, t.id)).totals;
  await expect(cards(page)).toHaveCount(4);
  expect(await cards(page).locator('.kind').allTextContents()).toEqual(['PART', 'LABOR', 'PART', 'LABOR']);
  await expect(cards(page).nth(0)).toContainText('1 × $100.00');
  await expect(cards(page).nth(0)).not.toContainText('$50.00');
  await expect(cards(page).nth(1)).toContainText('TEST PADS');
  await expect(cards(page).nth(1)).toContainText('$50.00');
  await expect(cards(page).nth(1)).not.toContainText('$100.00');

  await cards(page).nth(0).getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('#lftitle')).toHaveText('Edit part');
  await expect(page.locator('#lprice')).toHaveValue('100.00');
  await expect(page.locator('#llabor')).toBeHidden();
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();

  const after = await stored(page, t.id);
  expect(after.lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor'], l['code']])).toEqual([
    ['TEST PADS', 1, 100, null, 'PADS'],
    ['TEST PADS', 1, null, 50, ''],
    ['TEST ROTORS', 1.5, 3.33, null, ''],
    ['TEST ROTORS', 1, null, 0.01, ''],
  ]);
  expect(after.totals).toEqual(want);
  expect([want['parts'], want['labor'], want['total']]).toEqual([105, 50.01, 155.01]);
  await expect(cards(page)).toHaveCount(4);
  await close();
});

test('editing the Labor half of a combined line changes only the labor, and stores the line split', async ({ browser }) => {
  const { page, t, close } = await openJob(browser, COMBINED.slice(0, 1));
  await cards(page).nth(1).getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('#lftitle')).toHaveText('Edit labor');
  await expect(page.locator('#llabor')).toHaveValue('50.00');
  await expect(page.locator('#lprice')).toBeHidden();
  await page.locator('#llabor').fill('60');
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();
  const after = await stored(page, t.id);
  expect(shape(after)).toEqual([
    ['TEST PADS', 1, 100, null],
    ['TEST PADS', 1, null, 60],
  ]);
  expect([after.totals['parts'], after.totals['labor']]).toEqual([100, 60]);
  await close();
});

test('removing one half of a combined line keeps the other', async ({ browser }) => {
  const { page, t, close } = await openJob(browser, COMBINED.slice(0, 1));
  page.on('dialog', (d) => d.accept());
  await cards(page).nth(1).getByRole('button', { name: 'Remove' }).click();
  await expect(cards(page)).toHaveCount(1);
  expect(shape(await stored(page, t.id))).toEqual([['TEST PADS', 1, 100, null]]);
  await close();
});

for (const [what, line, kind, saved] of [
  ['price 10 and labor 0', { price: '10.00', labor: '0.00' }, 'PART', [1, 10, null]],
  ['price 0 and labor 50', { price: '0.00', labor: '50.00' }, 'LABOR', [1, null, 50]],
  ['price 0 and labor 0', { price: '0.00', labor: '0.00' }, 'PART', [1, 0, null]],
] as const) {
  test(`a stored line with ${what} is one ${kind} line, and saving keeps the totals`, async ({ browser }) => {
    const { page, t, close } = await openJob(browser, [{ desc: 'TEST PADS', qty: 1, ...line }]);
    const want = (await stored(page, t.id)).totals;
    await expect(cards(page)).toHaveCount(1);
    await expect(cards(page).locator('.kind')).toHaveText(kind);
    await cards(page).getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('#lftitle')).toHaveText(kind === 'PART' ? 'Edit part' : 'Edit labor');
    await page.getByRole('button', { name: 'Save line' }).click();
    await expect(page.locator('#lineform')).toBeHidden();
    const after = await stored(page, t.id);
    expect(after.lines.map((l) => [l['qty'], l['price'], l['labor']])).toEqual([saved]);
    expect(after.totals).toEqual(want);
    await close();
  });
}

test('a stored Labor line keeps its qty when edited and saved', async ({ browser }) => {
  const { page, t, close } = await openJob(browser, [{ desc: 'TEST LABOR', qty: 3, price: null, labor: '50.00' }]);
  await cards(page).getByRole('button', { name: 'Edit' }).click();
  await page.locator('#llabor').fill('55');
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();
  expect(shape(await stored(page, t.id))).toEqual([['TEST LABOR', 3, null, 55]]);
  await close();
});

test('a mechanic still never sees deposits or bill buttons', async ({ browser }) => {
  const { page, close } = await openJob(browser, COMBINED);
  await expect(cards(page)).toHaveCount(4);
  await expect(page.locator('body')).not.toContainText(/deposit/i);
  await expect(page.getByRole('button', { name: /bill|deposit|approve|print/i })).toHaveCount(0);
  await close();
});
