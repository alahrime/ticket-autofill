// The test shop: where it listens, its made-up people, signing in through the fake Google, and seeding tickets
// through the API.
import { randomInt } from 'node:crypto';
import { expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { type CreationOptions, type RequestOptions, softPasskey } from '@shop/oidc-testing';

export const PORT = 18081;
export const BASE = `http://127.0.0.1:${PORT}`;
export const ADMIN = 'Owner Test';
/** The main shop's technicians. */
export const TECHS = ['Al Fixit', 'Bo Wrench'] as const;
/** Someone no shop has invited yet: the People spec invites them. */
export const NEWCOMER = 'Nell Newcomer';
/** The main shop's made-up name, as global-setup loads its settings: every page's header shows it. */
export const SHOP_NAME = 'TEST AUTO REPAIR';
/**
 * The shops in the run's Postgres database (global-setup makes them): the main shop, the own-billing spec's and the
 * Shop settings spec's, the passkey spec's and the People spec's (each spec runs its own server, signed in to its own
 * shop).
 */
export const SHOPS = { main: 'shop-1', ownBills: 'own-bills', settings: 'settings', passkeys: 'passkeys', people: 'people' } as const;
export type ShopSlug = (typeof SHOPS)[keyof typeof SHOPS];

/**
 * The made-up Google account of `name` at `shop`: one person per shop, so no one has a shop to choose. global-setup
 * adds these to the fake Google for every shop and person.
 */
export function account(shop: ShopSlug, name: string): { sub: string; email: string; name: string } {
  const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return { sub: `made-up-sub-${shop}-${key}`, email: `${key}.${shop}@example.test`, name };
}

/** A made-up client address of its own for each sign-in (as cloudflared passes it), so the run stays under the limit. */
const clientAddress = (): string => `2001:db8:${randomInt(0x10000).toString(16)}:${randomInt(0x10000).toString(16)}::1`;

export type Ticket = {
  id: number;
  version: number;
  status: string;
  first: string;
  last: string;
  plate: string;
  mechanic: string;
  [k: string]: unknown;
};

let seq = 0;
/** A made-up customer, unique in this run, so each test finds its own card. */
export function car(): Record<string, string> {
  seq += 1;
  const n = String(Date.now() % 100000).padStart(5, '0') + seq;
  return {
    first: 'Jane',
    last: `Testcase${n}`,
    phone: '555-010-0100',
    year: '2019',
    make: 'Cadillac',
    model: 'XT5',
    plate: `TST-${n.slice(-4)}`,
    request: `brakes squeak ${n}`, // the phone's waiting card shows this, not the last name
  };
}

/**
 * An admin's passkey, through the API with a software passkey (the same key for `name` of `shop` in every process
 * of the run, counting nothing): enrolled if they have none yet, then confirmed, so a sensitive action goes through.
 * `url` is any address on the server (its origin is the passkey's; its host the relying party).
 */
async function confirmPasskey(request: APIRequestContext, url: string, shop: ShopSlug, name: string): Promise<void> {
  const origin = new URL(url).origin;
  const key = softPasskey(origin, new URL(origin).hostname, { seed: `${shop} ${name}` });
  const ok = async (r: Awaited<ReturnType<APIRequestContext['post']>>, status: number, what: string): Promise<unknown> => {
    expect(r.status(), `${what} as ${name}: ${await r.text()}`).toBe(status);
    return status === 204 ? undefined : r.json();
  };
  const had = (await ok(await request.get('/api/passkeys'), 200, 'passkeys')) as { passkeys: unknown[] };
  if (!had.passkeys.length) {
    const options = (await ok(await request.post('/api/passkeys/register/options'), 200, 'enrol')) as CreationOptions;
    await ok(await request.post('/api/passkeys/register', { data: { response: key.register(options) } }), 201, 'enrol');
  }
  const options = (await ok(await request.post('/api/passkeys/confirm/options'), 200, 'confirm')) as RequestOptions;
  await ok(await request.post('/api/passkeys/confirm', { data: { response: key.assert(options, { counter: 0 }) } }), 204, 'confirm');
}

/**
 * Signs `request` (a browser context's, so the page shares the cookie) in as `name` of `shop`, through the whole
 * Continue with Google flow against the fake Google (the account named by login_hint), back to the role's home. An
 * admin then has a passkey and has just confirmed with it (confirmPasskey).
 */
export async function signIn(
  request: APIRequestContext,
  role: 'admin' | 'mechanic',
  name: string,
  shop: ShopSlug = SHOPS.main,
): Promise<void> {
  const headers = { 'CF-Connecting-IP': clientAddress() };
  const start = await request.get('/auth/google/start', { maxRedirects: 0, headers });
  expect(start.status(), `sign-in as ${name}: start`).toBe(302);
  const google = new URL(start.headers()['location'] as string);
  google.searchParams.set('login_hint', account(shop, name).sub);
  const back = await request.get(google.href, { maxRedirects: 0 });
  expect(back.status(), `sign-in as ${name}: Google`).toBe(302);
  const to = new URL(back.headers()['location'] as string);
  const r = await request.get(to.pathname + to.search, { maxRedirects: 0, headers });
  expect([r.status(), r.headers()['location']], `sign-in as ${name}`).toEqual([303, role === 'admin' ? '/admin' : '/tech']);
  if (role === 'admin') await confirmPasskey(request, r.url(), shop, name);
}

/**
 * Has the browser's trips to the fake Google sign `name` of `shop` in, for a sign-in clicked on the page: the fake has
 * no account picker, so the start's redirect to it gets the account as login_hint. (A route sees only the first
 * request of a redirect chain: the start's, not Google's.)
 */
export async function pickAccount(page: Page, name: string, shop: ShopSlug = SHOPS.main): Promise<void> {
  await page.route('**/auth/google/start', async (route) => {
    const r = await route.fetch({ maxRedirects: 0 });
    const to = new URL(r.headers()['location'] as string);
    to.searchParams.set('login_hint', account(shop, name).sub);
    await route.fulfill({ response: r, headers: { ...r.headers(), location: to.href } });
  });
}

async function json<T>(r: Awaited<ReturnType<APIRequestContext['post']>>): Promise<T> {
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

export async function createTicket(request: APIRequestContext, body: Record<string, unknown>): Promise<Ticket> {
  return json<Ticket>(await request.post('/api/tickets', { data: body }));
}

export async function moveTicket(request: APIRequestContext, t: Ticket, to: string): Promise<Ticket> {
  return json<Ticket>(await request.post(`/api/tickets/${t.id}/move`, { data: { version: t.version, to } }));
}

/** A new browser context signed in as `name`, on its page. */
export async function signedInPage(
  newContext: () => Promise<BrowserContext>,
  role: 'admin' | 'mechanic',
  name: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await newContext();
  await signIn(context.request, role, name);
  const page = await context.newPage();
  await page.goto(role === 'admin' ? '/admin' : '/tech');
  return { context, page };
}

/** True when the page is wider than its window (a sideways scroll at phone width). */
export function scrollsSideways(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
}
