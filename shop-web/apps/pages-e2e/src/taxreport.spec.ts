// The Monthly Tax Gross Income report in the real app: its button on both headers, live dates, print, phone width;
// and the optional address boxes on the desk's ticket.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { car, scrollsSideways, signIn } from './shop';

test('from the desk button; the preview follows the dates; no axe violations', async ({ page }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  await page.goto('/admin');
  await page.getByRole('banner').getByRole('link', { name: 'Monthly Tax Gross Income' }).click();
  await expect(page).toHaveURL(/\/tax-report$/);
  const sheet = page.getByRole('article', { name: 'Monthly Tax Gross Income Report' });
  await expect(sheet).toBeVisible();
  await page.getByLabel('Start date').fill('2026-11-01');
  await page.getByLabel('End date').fill('2026-11-20');
  await expect(page).toHaveURL(/from=2026-11-01&to=2026-11-20/);
  await expect(sheet).toContainText('11/01/2026 – 11/20/2026');
  await expect(sheet.getByRole('row', { name: /9000001/ })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('prints the sheet alone; a phone never scrolls sideways', async ({ page }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/tax-report?from=2026-11-01&to=2026-11-30');
  const sheet = page.getByRole('article', { name: 'Monthly Tax Gross Income Report' });
  await expect(sheet).toBeVisible();
  expect(await scrollsSideways(page)).toBe(false);
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('banner')).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Print report' })).toBeHidden();
  await expect(sheet).toBeVisible();
});

test('a ticket saves with no address, and keeps one typed', async ({ page }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  const c = car();
  await page.goto('/admin#new');
  for (const k of ['first', 'last', 'phone', 'year', 'make', 'model']) await page.locator(`#t-${k}`).fill(c[k] as string);
  await page.locator('#t-model').press('Tab');
  await page.getByRole('button', { name: 'Save ticket' }).click();
  await expect(page.locator('#flash')).toBeVisible();
  const mine = async () => {
    const r = await (await page.context().request.get('/api/tickets')).json();
    return r.tickets.find((t: { last: string }) => t.last === (c['last'] as string).toUpperCase());
  };
  await expect.poll(mine).toBeTruthy();
  expect(await mine()).not.toHaveProperty('street');
  await page.goto(`/admin`);
  await page.getByText((c['last'] as string).toUpperCase()).first().click();
  await page.getByLabel('Street address (optional)').fill('1 test st');
  await page.getByLabel('City (optional)').fill('testville');
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(async () => (await mine()).street).toBe('1 TEST ST');
  expect((await mine()).city).toBe('TESTVILLE');
});
