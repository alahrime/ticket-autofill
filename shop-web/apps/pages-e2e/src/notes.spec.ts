// A part or labor line's optional note (printed under the line on the bill): typed in the desk's entry box or on
// a saved row, or in the phone's line form; stored only when there is one.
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
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click();

test('desk: a note typed in the entry box is saved with the line, can be changed on the row, and cleared', async ({ page }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  const t = await createTicket(page.context().request, car());
  await page.goto('/admin');
  await page.locator('#board .card', { hasText: t.last }).click();
  await expect(page.locator('#title')).toHaveText(`Ticket #${t.id}`);

  await page.getByRole('button', { name: 'Add part', exact: true }).click();
  await expect(entry(page).getByLabel('Note')).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await entry(page).getByLabel('Description').fill('TEST PADS');
  await entry(page).getByLabel('Price').fill('20');
  await entry(page).getByLabel('Note').fill('  customer   supplied  ');
  await entry(page).getByLabel('Note').press('Enter'); // Enter in the note adds the line too
  await expect(entry(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first().getByLabel('Note')).toHaveValue('customer   supplied'); // trimmed; the server squashes the spaces

  await page.getByRole('button', { name: 'Add labor', exact: true }).click();
  await entry(page).getByLabel('Description').fill('TEST LABOR');
  await entry(page).getByLabel('Labor charge').fill('40');
  await entry(page).getByRole('button', { name: 'Add to bill' }).click();
  await save(page);
  await expect.poll(async () => (await stored(page, t.id)).lines.map((l) => l['note'] ?? null)).toEqual(['customer supplied', null]);
  expect('note' in (await stored(page, t.id)).lines[1]).toBe(false); // no note: none stored

  await page.reload();
  await page.locator('#board .card', { hasText: t.last }).click();
  await expect(rows(page).first().getByLabel('Note')).toHaveValue('customer supplied');
  await rows(page).nth(1).getByLabel('Note').fill('rattle at idle');
  await rows(page).first().getByLabel('Note').fill('');
  await save(page);
  await expect.poll(async () => (await stored(page, t.id)).lines.map((l) => l['note'] ?? null)).toEqual([null, 'rattle at idle']);
});

test('phone: the line form takes a note, the card shows it, and editing keeps or clears it', async ({ browser }) => {
  const desk = await browser.newContext();
  await signIn(desk.request, 'admin', 'Owner Test');
  const made = await createTicket(desk.request, car());
  await desk.close();
  const phone = await signedInPage(() => browser.newContext(), 'mechanic', 'Al Fixit');
  const t = await moveTicket(phone.context.request, made, 'working');
  const page = phone.page;
  await page.goto(`/tech#t${t.id}`);
  await expect(page.locator('#jcust')).toBeVisible();

  await page.getByRole('button', { name: 'Add labor' }).click();
  await page.locator('#ldesc').fill('TEST LABOR');
  await page.locator('#llabor').fill('40');
  await page.locator('#lnote').fill('check again in 500 miles');
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();
  const card = page.locator('#lines .card.line').first();
  await expect(card.locator('.lnote')).toHaveText('Note: check again in 500 miles');
  await expect.poll(async () => (await stored(page, t.id)).lines[0]['note']).toBe('check again in 500 miles');

  await card.getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('#lnote')).toHaveValue('check again in 500 miles');
  await page.locator('#lnote').fill('');
  await page.getByRole('button', { name: 'Save line' }).click();
  await expect(page.locator('#lineform')).toBeHidden();
  await expect(card.locator('.lnote')).toHaveCount(0);
  await expect.poll(async () => 'note' in (await stored(page, t.id)).lines[0]).toBe(false);
  await phone.context.close();
});
