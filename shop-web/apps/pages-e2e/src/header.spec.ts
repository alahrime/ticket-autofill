// The header on the desk and the admin app: New ticket and Bill history big and first, everything else in the ☰
// menu (opens and closes with its button, Escape or a click outside); /admin#new, #users, #deleted open that screen.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './shop';

const menuButton = (page: Page) => page.getByRole('button', { name: 'Menu' });

async function desk(page: Page, hash = ''): Promise<void> {
  await signIn(page.context().request, 'admin', 'Owner Test');
  await page.goto(`/admin${hash}`);
  if (!hash) await expect(page.locator('#linkBills')).toBeVisible(); // the upkeep status has loaded
}

test('desk: New ticket and Bill history are big and visible; the rest is in the menu', async ({ page }) => {
  await desk(page);
  const header = page.getByRole('banner');
  await expect(header.getByRole('button', { name: 'New ticket' })).toBeVisible();
  await expect(header.getByRole('link', { name: 'Bill history' })).toBeVisible();
  for (const name of ['Technicians & admins', 'Deleted', 'Sign out']) await expect(header.getByRole('button', { name })).toBeHidden();
  const big = await header.getByRole('button', { name: 'New ticket' }).boundingBox();
  expect(big?.height).toBeGreaterThanOrEqual(52);

  await menuButton(page).click();
  await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true');
  for (const name of ['Technicians & admins', 'Deleted', 'Sign out']) await expect(header.getByRole('button', { name })).toBeVisible();
  await expect(header.getByRole('link', { name: 'Job mapping' })).toHaveCount(0);
  await expect(header.getByText('Signed in as Owner Test')).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(header.getByRole('button', { name: 'Deleted' })).toBeHidden();
  await expect(menuButton(page)).toBeFocused();

  await menuButton(page).click();
  await page.locator('main').click({ position: { x: 5, y: 5 } }); // outside closes it
  await expect(header.getByRole('button', { name: 'Deleted' })).toBeHidden();

  await menuButton(page).click();
  await header.getByRole('button', { name: 'Technicians & admins' }).click();
  await expect(page.locator('#title')).toHaveText('Technicians & admins');
  await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false'); // picking closes it
});

test('desk: #new, #users and #deleted open that screen, once', async ({ page }) => {
  await desk(page, '#new');
  await expect(page.locator('#title')).toHaveText('New ticket');
  await expect(page).toHaveURL(/\/admin$/);
  // its text boxes type in capitals
  for (const k of ['first', 'last', 'street', 'city', 'state', 'plate', 'vin', 'make', 'model']) {
    await page.locator(`#t-${k}`).pressSequentially('ab c');
    await expect(page.locator(`#t-${k}`)).toHaveValue('AB C');
  }
  await page.locator('#d-note').pressSequentially('paid at desk');
  await expect(page.locator('#d-note')).toHaveValue('PAID AT DESK');
  page.on('dialog', (d) => void d.accept());
  await page.goto('/admin#users');
  await expect(page.locator('#title')).toHaveText('Technicians & admins');
  await page.goto('/admin#deleted');
  await expect(page.locator('#title')).toHaveText('Deleted');
});

test('phone width: the two big buttons share a row with the menu, nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await desk(page);
  const a = await page.getByRole('button', { name: 'New ticket' }).boundingBox();
  const b = await page.getByRole('link', { name: 'Bill history' }).boundingBox();
  const m = await menuButton(page).boundingBox();
  const mid = (r: typeof a) => (r ? r.y + r.height / 2 : -1);
  expect(Math.abs(mid(a) - mid(b))).toBeLessThan(2);
  expect(Math.abs(mid(a) - mid(m))).toBeLessThan(2);
  expect(a?.height).toBeLessThan(60); // one line of text each
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.goto('/bills');
  await expect(page.getByRole('heading', { level: 1, name: 'Bill history' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('Bill history: the same header; its menu reaches the desk screens', async ({ page }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  await page.goto('/bills');
  await expect(page.getByRole('link', { name: 'New ticket' })).toHaveAttribute('href', '/admin#new');
  await expect(page.getByRole('link', { name: 'Bill history' })).toHaveAttribute('aria-current', 'page');
  await menuButton(page).click();
  await page.getByRole('link', { name: 'Deleted' }).click();
  await expect(page.locator('#title')).toHaveText('Deleted');
});
