// Line text is typed and stored in capitals, and a part's "Add as labor" (right-click on the desk, a button on the
// phone) opens the Labor entry with "INSTALL: <the part>" typed in, ready for the charge.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { car, createTicket, moveTicket, signedInPage, signIn, type Ticket } from './shop';

type Stored = Ticket & { lines: Record<string, unknown>[] };

async function stored(page: Page, id: number): Promise<Stored> {
  const r = await page.context().request.get(`/api/tickets/${id}`);
  expect(r.status()).toBe(200);
  return (await r.json()) as Stored;
}

const entry = (page: Page) => page.locator('#tEntry');
const rows = (page: Page) => page.locator('#tLines tr');

test('desk: typing is in capitals; right-click a part, Add as labor, fills INSTALL: <part>', async ({ page }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  const t = await createTicket(page.context().request, car());
  await page.goto('/admin');
  await page.locator('#board .card', { hasText: t.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
  await expect(page.getByText('Tip: right-click a part to add its install labor.')).toBeVisible();

  await page.getByRole('button', { name: 'Add part', exact: true }).click();
  await entry(page).getByLabel('Description').pressSequentially('left control arm');
  await expect(entry(page).getByLabel('Description')).toHaveValue('LEFT CONTROL ARM');
  await entry(page).getByLabel('Price').fill('80');
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await expect(rows(page)).toHaveCount(1);

  await rows(page).first().click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Part line' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Add as labor' })).toBeFocused();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await rows(page).first().click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Add as labor' }).click();
  await expect(menu).toHaveCount(0);
  await expect(entry(page).getByLabel('Description')).toHaveValue('INSTALL: LEFT CONTROL ARM');
  await expect(entry(page).getByLabel('Labor charge')).toBeFocused();
  await page.keyboard.type('60');
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect
    .poll(async () => (await stored(page, t.id)).lines.map((l) => [l['desc'], l['price'], l['labor']]))
    .toEqual([
      ['LEFT CONTROL ARM', 80, null],
      ['INSTALL: LEFT CONTROL ARM', null, 60],
    ]);

  await rows(page).nth(1).click({ button: 'right' }); // a labor line: no menu of ours
  await expect(menu).toHaveCount(0);
});

test('lowercase sent to the server is stored in capitals', async ({ page }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  const t = await createTicket(page.context().request, car());
  const r = await page.context().request.post(`/api/tickets/${t.id}`, {
    data: { version: t.version, lines: [{ desc: 'brake pads', qty: 1, price: 40, note: 'customer supplied' }] },
  });
  expect(r.status()).toBe(200);
  const line = (await stored(page, t.id)).lines[0];
  expect([line['desc'], line['note']]).toEqual(['BRAKE PADS', 'CUSTOMER SUPPLIED']);
});

test('phone: a part card has Add as labor, which opens the Labor form with INSTALL: <part>', async ({ browser }) => {
  const desk = await browser.newContext();
  await signIn(desk.request, 'admin', 'Owner Test');
  const made = await createTicket(desk.request, car());
  await desk.close();
  const phone = await signedInPage(() => browser.newContext(), 'mechanic', 'Al Fixit');
  const t = await moveTicket(phone.context.request, made, 'working');
  const page = phone.page;
  await page.goto(`/tech#t${t.id}`);
  await expect(page.locator('#jcust')).toBeVisible();

  await page.getByRole('button', { name: 'Add part' }).click();
  await page.locator('#ldesc').pressSequentially('test strut');
  await expect(page.locator('#ldesc')).toHaveValue('TEST STRUT');
  await page.locator('#lprice').fill('50');
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();

  const card = page.locator('#lines .card.line').first();
  await card.getByRole('button', { name: 'Add as labor' }).click();
  await expect(page.locator('#ldesc')).toHaveValue('INSTALL: TEST STRUT');
  await expect(page.locator('#llabor')).toBeFocused();
  expect((await new AxeBuilder({ page }).include('#lines').include('#lineform').analyze()).violations).toEqual([]);
  await page.locator('#llabor').fill('45');
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();
  await expect
    .poll(async () => (await stored(page, t.id)).lines.map((l) => [l['desc'], l['labor']]))
    .toEqual([
      ['TEST STRUT', null],
      ['INSTALL: TEST STRUT', 45],
    ]);
  await expect(page.locator('#lines .card.line').nth(1).getByRole('button', { name: 'Add as labor' })).toHaveCount(0);
});

test('desk: customer fields on the left, vehicle on the right, as InvoMax; no request or notes boxes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page.context().request, 'admin', 'Owner Test');
  const t = await createTicket(page.context().request, car());
  await page.goto('/admin');
  await page.locator('#board .card', { hasText: t.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);
  await expect(page.getByLabel('What the customer wants done')).toHaveCount(0);
  await expect(page.locator('#t-notes, #t-request')).toHaveCount(0);
  const customer = page.getByRole('group', { name: 'Customer' });
  const vehicle = page.getByRole('group', { name: 'Vehicle' });
  for (const l of ['First name', 'Last name', 'Phone', 'Technician']) await expect(customer.getByLabel(l, { exact: true })).toBeVisible();
  for (const l of ['Year', 'Make', 'Model', 'Plate', 'VIN', 'Odometer']) await expect(vehicle.getByLabel(l, { exact: true }).first()).toBeVisible();
  const left = (await customer.boundingBox())!;
  const right = (await vehicle.boundingBox())!;
  expect(left.x + left.width).toBeLessThan(right.x); // side by side
  expect((await new AxeBuilder({ page }).include('#tFields').analyze()).violations).toEqual([]);

  await page.getByLabel('Phone', { exact: true }).fill('(555)010-0001'); // saving still works, and keeps what was stored
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await stored(page, t.id)).phone).toBe('(555)010-0001');
});
