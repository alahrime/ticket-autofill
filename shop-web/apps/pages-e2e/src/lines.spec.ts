// The desk's lines are Labor or Part, picked first: each row has only its own boxes, a suggestion fills only its
// own price, and an old combined line (price and labor) opens as a Part row and a Labor row, with the same totals.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { car, createTicket, signIn, type Ticket } from './shop';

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

async function stored(page: Page, id: number): Promise<Ticket & { lines: Record<string, unknown>[]; totals: Record<string, number> }> {
  const r = await page.context().request.get(`/api/tickets/${id}`);
  expect(r.status()).toBe(200);
  return (await r.json()) as Ticket & { lines: Record<string, unknown>[]; totals: Record<string, number> };
}

/** Types the start of the part name until the parts-list hint is loaded, then completes it. */
async function pick(page: Page, name = 'FRONT BRAKE PADS'): Promise<void> {
  const d = last(page).locator('.d');
  await d.fill(name.slice(0, 11));
  await expect(page.locator(`#part-list option[value="${name}"]`)).toHaveCount(1);
  await d.fill(name);
}

test('Add labor and Add part replace Add line; each row has only its own boxes and a kind tag', async ({ page }) => {
  await openTicket(page);
  await expect(page.getByRole('button', { name: 'Add line' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Add labor' }).click();
  const labor = rows(page).nth(0);
  await expect(labor.locator('.d')).toBeFocused();
  await expect(labor.locator('.d')).toBeVisible();
  await expect(labor.locator('.l')).toBeVisible();
  await expect(labor.locator('.q')).toHaveCount(0);
  await expect(labor.locator('.p')).toHaveCount(0);
  await expect(labor.locator('.kind')).toHaveText('LABOR');
  await expect(labor.locator('.kind')).toBeVisible();

  await page.getByRole('button', { name: 'Add part' }).click();
  const part = rows(page).nth(1);
  await expect(part.locator('.d')).toBeFocused();
  await expect(part.locator('.q')).toBeVisible();
  await expect(part.locator('.p')).toBeVisible();
  await expect(part.locator('.lt')).toBeVisible();
  await expect(part.locator('.l')).toHaveCount(0);
  await expect(part.locator('.kind')).toHaveText('PART');
  await expect(part.locator('.kind')).toBeVisible();

  await labor.locator('.d').fill('TEST LABOR');
  await labor.locator('.l').fill('40.00');
  await part.locator('.d').fill('TEST PADS');
  await part.locator('.q').fill('2');
  await part.locator('.p').fill('12.50');
  await expect(part.locator('.lt')).toHaveText('$25.00');
  await expect(page.locator('#tParts')).toHaveText('$25.00');
  await expect(page.locator('#tLabor')).toHaveText('$40.00');
  await expect(page.locator('#tTotal')).toHaveText('$65.00');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#saved')).toHaveText('Saved.');
  const id = Number(/#(\d+)/.exec((await page.locator('#title').textContent()) ?? '')?.[1]);
  const t = await stored(page, id);
  expect(t.lines.map((l) => [l['desc'], l['qty'], l['price'], l['labor']])).toEqual([
    ['TEST LABOR', 1, null, 40],
    ['TEST PADS', 2, 12.5, null],
  ]);
  await expect(rows(page).nth(0).locator('.kind')).toHaveText('LABOR');
  await expect(rows(page).nth(1).locator('.kind')).toHaveText('PART');
});

test('a parts-list pick on a Labor row fills only the labor charge, on a Part row only the price', async ({ page }) => {
  await stubSugg(page, 404); // no history: the parts list's own prices ($100 part, $100 labor)
  await openTicket(page);
  await page.getByRole('button', { name: 'Add labor' }).click();
  await pick(page);
  await expect(last(page).locator('.l')).toHaveValue('100.00');
  await expect(last(page).locator('.p')).toHaveCount(0);
  await expect(page.locator('#tParts')).toHaveText('$0.00');
  await expect(page.locator('#tLabor')).toHaveText('$100.00');

  await page.getByRole('button', { name: 'Add part' }).click();
  await pick(page);
  await expect(last(page).locator('.p')).toHaveValue('100.00');
  await expect(last(page).locator('.l')).toHaveCount(0);
  await expect(page.locator('#tParts')).toHaveText('$100.00');
  await expect(page.locator('#tLabor')).toHaveText('$100.00');
});

test('a suggested price from history fills only the row kind, and says only that kind', async ({ page }) => {
  await stubSugg(page);
  await openTicket(page);
  await page.getByRole('button', { name: 'Add labor' }).click();
  await pick(page);
  await expect(last(page).locator('.l')).toHaveValue('90.00');
  await expect(last(page).locator('.sugg')).toContainText('Labor: from 1 job');
  await expect(last(page).locator('.sugg')).not.toContainText('Part:');

  await page.getByRole('button', { name: 'Add part' }).click();
  await pick(page);
  await expect(last(page).locator('.p')).toHaveValue('50.00');
  await expect(last(page).locator('.sugg')).toContainText('Part: from 14 jobs');
  await expect(last(page).locator('.sugg')).not.toContainText('Labor:');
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
  test(`a ${kind} row with no charge shows the field error and nothing is saved`, async ({ page }) => {
    const t = await openTicket(page);
    const before = await stored(page, t.id);
    let posts = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/api/tickets')) posts += 1;
    });
    await page.getByRole('button', { name: kind === 'labor' ? 'Add labor' : 'Add part' }).click();
    await last(page).locator('.d').fill(kind === 'labor' ? 'TEST LABOR' : 'TEST PADS');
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
  await page.getByRole('button', { name: 'Add labor' }).click();
  await pick(page);
  await expect(last(page).locator('.l')).toHaveValue('90.00');
  const link = page.getByRole('button', { name: /Update suggested prices/ });
  await expect(link).toHaveCount(0);

  await page.locator('#t-make').fill('Honda');
  await expect(link).toBeVisible();
  labor = 95;
  await link.click();
  await expect(last(page).locator('.l')).toHaveValue('95.00');
  expect(seen).toHaveLength(2);
  expect(seen[1].searchParams.get('make')).toBe('Honda');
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
