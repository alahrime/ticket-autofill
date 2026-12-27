// People end to end, on its own shop and server at http://localhost:<port> (the invited admin enrols a passkey in the
// browser, and a passkey's relying party must be a name): the admin invites someone on the People page, they sign in
// through Continue with Google (the fake Google) and set up their passkey, the admin removes them, and the next thing
// their open desk does sends them to the sign-in screen. Made-up people only.
import { type ChildProcess, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { V1_NOTICE } from '@shop/domain';
import { invite, MAIN, REPO, setupShop } from './global-setup';
import { account, ADMIN, NEWCOMER, pickAccount, SHOPS, signIn } from './shop';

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
  root = mkdtempSync(join(tmpdir(), 'shop-people-e2e-'));
  const app = process.env['PAGES_E2E_APP'];
  if (!app || !existsSync(join(app, 'index.html'))) throw new Error('the built admin app is missing (global-setup)');
  cpSync(app, join(root, 'shop-web', 'apps', 'admin-app', 'dist'), { recursive: true });
  cpSync(join(REPO, 'web'), join(root, 'web'), { recursive: true });
  cpSync(join(REPO, 'vehicles.json'), join(root, 'vehicles.json'));
  const env = { ...process.env, SHOP_ROOT: root, SHOP_PORT: String(port), APP_ORIGIN: base };
  setupShop(SHOPS.people, { shop: { name: 'PEOPLE TEST MOTORS', address: ['1 MADE-UP RD'], phone: '(555)010-0003', hours: '' }, billNotice: V1_NOTICE }, env);
  invite(SHOPS.people, ADMIN, 'admin', env);
  const child = spawn(process.execPath, [MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server = child;
  let output = '';
  child.stdout?.on('data', (c: Buffer) => (output += c.toString()));
  child.stderr?.on('data', (c: Buffer) => (output += c.toString()));
  exited = new Promise<void>((ok) => child.once('exit', () => ok()));
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`the people shop stopped (port ${port} in use?): ${output}`);
    if (output.includes('Serving on')) break;
    if (i > 150) throw new Error(`the people shop didn't start: ${output}`);
    await new Promise((ok) => setTimeout(ok, 100));
  }
});

test.afterAll(async () => {
  server?.kill();
  await exited;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

test('invite, they sign in, remove them: their open page goes to the sign-in screen', async ({ browser }) => {
  // the admin: signed in and just confirmed with a passkey, so the People page's changes go straight through
  const admin = await browser.newContext({ baseURL: base, locale: 'en-US' });
  await signIn(admin.request, 'admin', ADMIN, SHOPS.people);
  const people = await admin.newPage();
  await people.goto('/people');
  await expect(people.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();

  // 1. invite
  const email = account(SHOPS.people, NEWCOMER).email;
  await people.getByLabel('Their Google email').fill(email);
  await expect(people.getByLabel('Role')).toHaveValue('admin');
  await people.getByRole('button', { name: 'Invite' }).click();
  await expect(people.getByText(`Invited ${email} as Admin. The invite lasts 7 days.`)).toBeVisible();
  await expect(people.getByRole('table', { name: 'Invites' }).getByRole('cell', { name: email })).toBeVisible();
  expect((await new AxeBuilder({ page: people }).analyze()).violations).toEqual([]);

  // 2. they sign in through the fake Google, set up their passkey, and are on the desk
  const theirs = await browser.newContext({ baseURL: base, locale: 'en-US' });
  const page = await theirs.newPage();
  const cdp = await theirs.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await page.goto('/');
  await pickAccount(page, NEWCOMER, SHOPS.people);
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(`${base}/passkey`);
  await page.getByRole('button', { name: 'Add passkey' }).click();
  await expect(page).toHaveURL(`${base}/admin`);
  await expect(page.locator('#linkBills')).toBeVisible();

  // 3. the admin removes them, after "Are you sure?"
  await people.reload();
  const row = people.getByRole('row', { name: new RegExp(NEWCOMER) });
  await expect(row.getByRole('cell', { name: '1', exact: true })).toBeVisible(); // their passkey
  await row.getByRole('button', { name: 'Remove' }).click();
  const sure = people.getByRole('alertdialog', { name: 'Are you sure?' });
  await expect(sure).toContainText(`Remove ${NEWCOMER} from the shop?`);
  await sure.getByRole('button', { name: 'Remove' }).click();
  await expect(people.getByText(`Removed ${NEWCOMER}.`)).toBeVisible();
  await expect(people.getByRole('row', { name: new RegExp(NEWCOMER) })).toHaveCount(0);

  // 4. their open page's next action sends them to the sign-in screen
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('button', { name: 'Deleted' }).click();
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(401);
  await theirs.close();
  await admin.close();
});
