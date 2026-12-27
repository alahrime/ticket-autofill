// Admin passkeys in the browser, with Chromium's virtual authenticator (CDP's WebAuthn domain, the user verified):
// the first sign-in lands on /passkey, the admin enrols, changes a setting, confirms in the dialog, and the save goes
// through; the desk's own dialog does the same for a bill fix. Its own shop and server at http://localhost:<port> (a passkey's relying party must be a name, never an
// IP address); made-up people and settings only.
import { type ChildProcess, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { V1_NOTICE } from '@shop/domain';
import { invite, MAIN, REPO, setupShop } from './global-setup';
import { ADMIN, car, pickAccount, SHOPS } from './shop';

let root = '';
let base = '';
let server: ChildProcess | null = null;
let exited: Promise<void> = Promise.resolve();

/** A spare loopback port, free a moment ago. */
async function sparePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok, fail) => {
    s.once('error', fail);
    s.listen({ host: '127.0.0.1', port: 0 }, ok);
  });
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((ok) => s.close(() => ok()));
  return port;
}

test.beforeAll(async () => {
  const port = await sparePort();
  base = `http://localhost:${port}`;
  root = mkdtempSync(join(tmpdir(), 'shop-passkey-e2e-'));
  const app = process.env['PAGES_E2E_APP'];
  if (!app || !existsSync(join(app, 'index.html'))) throw new Error('the built admin app is missing (global-setup)');
  cpSync(app, join(root, 'shop-web', 'apps', 'admin-app', 'dist'), { recursive: true });
  cpSync(join(REPO, 'web'), join(root, 'web'), { recursive: true });
  cpSync(join(REPO, 'vehicles.json'), join(root, 'vehicles.json'));
  const env = { ...process.env, SHOP_ROOT: root, SHOP_PORT: String(port), APP_ORIGIN: base };
  setupShop(SHOPS.passkeys, { shop: { name: 'PASSKEY TEST MOTORS', address: ['1 MADE-UP RD'], phone: '(555)010-0001', hours: '' }, technicianNames: ['TEST TECH ONE'], billNotice: V1_NOTICE }, env);
  invite(SHOPS.passkeys, ADMIN, 'admin', env);
  const child = spawn(process.execPath, [MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server = child;
  let output = '';
  child.stdout?.on('data', (c: Buffer) => (output += c.toString()));
  child.stderr?.on('data', (c: Buffer) => (output += c.toString()));
  exited = new Promise<void>((ok) => child.once('exit', () => ok()));
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`the passkey shop stopped (port ${port} in use?): ${output}`);
    if (output.includes('Serving on')) break;
    if (i > 150) throw new Error(`the passkey shop didn't start: ${output}`);
    await new Promise((ok) => setTimeout(ok, 100));
  }
});

test.afterAll(async () => {
  server?.kill();
  await exited;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

test('first sign-in, enrol, change a setting, confirm in the dialog, the save goes through', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: base, locale: 'en-US' });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  // 1. the first sign-in, through Continue with Google, lands on the enrolment page
  await page.goto('/');
  await pickAccount(page, ADMIN, SHOPS.passkeys);
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(`${base}/passkey`);
  await expect(page.getByRole('heading', { name: 'Set up your passkey' })).toBeVisible();
  // nothing else until then: the desk and the API send them back
  expect((await page.request.get('/api/tickets')).status()).toBe(403);

  // 2. enrol: on to the desk
  await page.getByLabel('Name for this passkey').fill('Desk PC');
  await page.getByRole('button', { name: 'Add passkey' }).click();
  await expect(page).toHaveURL(`${base}/admin`);
  const made = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
  expect(made.credentials).toHaveLength(1);

  // 3. change a setting
  await page.goto('/settings');
  const phone = page.getByLabel('Phone', { exact: true });
  await expect(phone).toHaveValue('(555)010-0001');
  await phone.fill('(555)010-0002');
  await page.getByRole('button', { name: 'Save settings' }).click();

  // 4. the confirm dialog
  const dialog = page.getByRole('alertdialog', { name: "Confirm it's you" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Use passkey' }).click();

  // 5. the save goes through
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(dialog).toBeHidden();
  const saved = await page.request.get('/api/settings');
  expect(((await saved.json()) as { phone: string }).phone).toBe('(555)010-0002');
  const used = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
  expect(used.credentials[0]?.signCount).toBeGreaterThan(0);

  // the desk (web/admin.html) asks the same way, in its own dialog: signed in again (a new session, not confirmed
  // yet), fixing a bill there confirms with the passkey and the fix goes through
  expect((await page.request.post('/logout', { maxRedirects: 0 })).status()).toBe(303);
  await page.goto('/');
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(`${base}/admin`);
  type Got = { id: number; version: number; invoice_no: string };
  const api = async (path: string, data: unknown, status = 200): Promise<Got> => {
    const r = await page.request.post(path, { data });
    expect(r.status(), await r.text()).toBe(status);
    return status === 204 ? ({} as Got) : ((await r.json()) as Got);
  };
  await api('/api/own-bills/first-number', { invoice_no: '9000010' }, 204);
  const t = await api('/api/tickets', { ...car(), mechanic: 'TEST TECH ONE', lines: [{ desc: 'TEST PART', qty: 1, price: 10, labor: 0 }] });
  const { invoice_no: no } = await api(`/api/tickets/${t.id}/bill`, { version: t.version }, 201);
  await context.addInitScript(() => (window.print = () => undefined));
  await page.goto(`/admin#fix=${no}`);
  await page.locator('#t-odometer').fill('777');
  await page.getByRole('button', { name: 'Save & reprint' }).click();
  const desk = page.getByRole('dialog', { name: "Confirm it's you" });
  await expect(desk).toBeVisible();
  await desk.getByRole('button', { name: 'Use passkey' }).click();
  await expect(desk).toBeHidden();
  await expect
    .poll(async () => ((await (await page.request.get(`/api/tickets/${t.id}`)).json()) as { odometer: string }).odometer)
    .toBe('777');
  await context.close();
});
