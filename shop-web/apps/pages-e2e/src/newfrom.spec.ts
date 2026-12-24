// Bill history's "New bill for this customer" lands on /admin#new-from=<key>: a new ticket with that bill's
// customer and car typed in, nothing saved yet, and the address back to /admin.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './shop';

const FIELDS = { first: 'JANE', last: 'DOE', phone: '(555)010-0000', street: '1 TEST ST', city: 'TESTVILLE', state: 'VA', zip: '22000', plate: 'XKS-4827', year: '2015', make: 'HONDA', model: 'CIVIC LX' };

async function stub(page: Page, status = 200): Promise<string[]> {
  const asked: string[] = [];
  await page.route('**/api/invoices/*/new-ticket', (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status === 200 ? FIELDS : { error: 'no such bill' }) });
  });
  return asked;
}

test('opens a new ticket with the customer and car filled in, unsaved', async ({ page }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  const asked = await stub(page);
  await page.goto('/admin#new-from=im9000123');
  await expect(page.locator('#title')).toHaveText('New ticket');
  for (const [k, v] of Object.entries(FIELDS)) await expect(page.locator(`#t-${k}`)).toHaveValue(v);
  await expect(page.locator('#t-odometer')).toBeFocused();
  expect(asked).toEqual(['/api/invoices/im9000123/new-ticket']);
  await expect(page).toHaveURL(/\/admin$/); // taken once
  const r = await page.context().request.get('/api/tickets?status=waiting');
  expect(JSON.stringify(await r.json())).not.toContain('CIVIC LX'); // nothing saved

  page.once('dialog', (d) => d.dismiss()); // leaving asks first: typed in for the desk
  await page.getByRole('button', { name: /board/i }).first().click();
  await expect(page.locator('#title')).toHaveText('New ticket');
});

test('an unknown bill says so and opens nothing; a bad key is ignored', async ({ page }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  const asked = await stub(page, 404);
  await page.goto('/admin#new-from=im9999999');
  await expect(page.locator('#flash')).toContainText("Couldn't start a ticket for that customer: no such bill");
  await expect(page.locator('#viewTicket')).toBeHidden();
  await page.goto('/admin#new-from=x"><b>');
  await expect(page.locator('#board')).toBeVisible();
  expect(asked).toEqual(['/api/invoices/im9999999/new-ticket']);
});
