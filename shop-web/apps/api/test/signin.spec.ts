// Continue with Google, through HTTP, against the fake Google issuer (@shop/oidc-testing): the real code exchange and
// ID token checks run every time. Invite-only memberships, the shop picker, session lifetimes, the sign-in rate limit
// and the cookie. Made-up people and subs only.
import pg from 'pg';
import { type FakeGoogle, startFakeGoogle } from '@shop/oidc-testing';
import { runCommand } from '../src/cli';
import { checkInviteRole } from '../src/people/invites';
import { BadInput } from '../src/errors';
import { loadConfig } from '../src/config';
import { escapeHtml } from '../src/http/pages';
import { CAR, makeServer, type Reply, send, signInAs, type TestServer } from './helpers';
import { REPO_ROOT } from './tmp';

jest.setTimeout(60_000);

const REFUSED = "Sign-in didn't work. Try again.";
const NO_ACCESS = "You don't have access. Ask your shop admin to invite you.";
const TOO_MANY = 'Too many sign-in attempts. Wait a few minutes and try again.';
const HOUR = 3600;
const DAY = 86_400;

let google: FakeGoogle;
beforeAll(async () => {
  google = await startFakeGoogle();
  google.addAccount({ sub: 'made-up-sub-ada', email: 'ada@example.test', name: 'Ada Testperson' });
  google.addAccount({ sub: 'made-up-sub-nobody', email: 'nobody@example.test', name: 'No Body' });
  google.addAccount({ sub: 'made-up-sub-una', email: 'una@example.test', name: 'Una Verified', emailVerified: false });
  google.addAccount({ sub: 'made-up-sub-tia', email: 'tia@example.test', name: 'Tia Tech' });
});
afterAll(() => google?.stop());

/** Seconds added to the real time: the server's clock (sessions, sign-in states). */
let skew = 0;
const now = (): number => Date.now() / 1000 + skew;
afterEach(() => {
  skew = 0;
});

let s: TestServer;
afterEach(async () => {
  await s?.close();
});

const server = (opts: Parameters<typeof makeServer>[0] = {}): Promise<TestServer> =>
  makeServer({ google, now, techSignIn: true, ...opts });

/** The page shows `text` (escaped, as pages put text in). */
const shows = (r: Reply, text: string): boolean => r.text.includes(escapeHtml(text));

/** `name=value` of the cookie `name` that reply `r` set, or null. */
function cookie(r: Reply, name: string): string | null {
  for (const c of r.headers['set-cookie'] ?? []) {
    const first = c.split(';')[0] as string;
    if (first.startsWith(`${name}=`) && first.length > name.length + 1) return first;
  }
  return null;
}

/** The whole Set-Cookie line for `name`, or null. */
const setCookie = (r: Reply, name: string): string | null =>
  (r.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`)) ?? null;

type Flow = { callback: string; pending: string };

/** /auth/google/start, then the fake's authorize page signing `sub` in -> the callback path and the pending cookie. */
async function toGoogle(t: TestServer, sub: string, headers: Record<string, string> = {}): Promise<Flow> {
  const start = await t.call('/auth/google/start', undefined, undefined, headers);
  expect(start.status).toBe(302);
  const pending = cookie(start, 'myopic-signin') ?? cookie(start, '__Host-myopic-signin');
  if (!pending) throw new Error('no pending sign-in cookie');
  google.nextLogin(sub);
  const authorize = new URL(start.headers.location as string);
  expect(authorize.origin).toBe(new URL(google.issuer).origin);
  expect(authorize.searchParams.get('scope')).toBe('openid email profile');
  const back = await send(authorize.origin, 'GET', authorize.pathname + authorize.search);
  expect(back.status).toBe(302);
  const to = new URL(back.headers.location as string);
  return { callback: to.pathname + to.search, pending };
}

/** Google's return to the server, with the pending cookie. */
const back = (t: TestServer, f: Flow, headers: Record<string, string> = {}): Promise<Reply> =>
  t.call(f.callback, undefined, f.pending, headers);

/** The whole flow for `sub` -> the callback's reply. */
const viaGoogle = async (t: TestServer, sub: string): Promise<Reply> => back(t, await toGoogle(t, sub));

const invite = (t: TestServer, shopId: number, email: string, role: 'admin' | 'mechanic' = 'admin') =>
  t.pg.withShop(shopId, (q) => t.deps.invites.create(q, email, role, null));

/** Reads as the owner (the app role can't read an audit entry with no shop, nor every shop's rows). */
async function owner<T = Record<string, unknown>>(t: TestServer, sql: string, args: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: t.pgDb.ownerUrl });
  await c.connect();
  try {
    return (await c.query(sql, args)).rows as T[];
  } finally {
    await c.end();
  }
}

const refusals = async (t: TestServer, reason: string): Promise<number> =>
  (
    await owner<{ n: number }>(
      t,
      "SELECT count(*)::int AS n FROM audit_log WHERE action = 'signin.refused' AND detail->>'reason' = $1",
      [reason],
    )
  )[0]?.n ?? 0;

/** `act` signs in, refused for `reason`: the page says so, no session cookie, one more audit entry -> the reply. */
async function refusedFor(t: TestServer, act: () => Promise<Reply>, reason: string, text = REFUSED): Promise<Reply> {
  const before = await refusals(t, reason);
  const r = await act();
  expect([r.status, shows(r, text)]).toEqual([reason === 'no-access' ? 403 : 400, true]);
  expect(cookie(r, 'myopic')).toBeNull();
  expect(cookie(r, '__Host-myopic')).toBeNull();
  expect(await refusals(t, reason)).toBe(before + 1);
  return r;
}

test('continue with Google signs an invited admin in', async () => {
  s = await server();
  const front = await s.call('/');
  expect(front.status).toBe(200);
  expect(front.text).toContain('Myopic');
  expect(front.text).toMatch(/<a [^>]*href="\/auth\/google\/start"[^>]*>Continue with Google<\/a>/);
  expect(front.text).not.toContain('<script');
  expect(front.headers['content-security-policy']).toContain(`form-action 'self' ${new URL(google.issuer).origin}`);
  expect(front.headers['content-security-policy']).toContain("script-src 'self' 'unsafe-inline'");
  expect((await s.call('/signin')).headers.location).toBe('/');

  await invite(s, s.shopId, ' ADA@Example.test '); // any case and spaces
  const r = await viaGoogle(s, 'made-up-sub-ada');
  expect([r.status, r.headers.location]).toEqual([303, '/admin']);
  const ada = cookie(r, 'myopic') as string;
  expect(ada).toBeTruthy();
  const me = await s.call('/api/me', undefined, ada);
  const [m] = await owner<{ id: number }>(s, "SELECT m.id FROM memberships m JOIN people p ON p.id = m.person_id WHERE p.sub = 'made-up-sub-ada'");
  expect([me.status, me.body]).toEqual([200, { role: 'admin', name: 'Ada Testperson', id: m?.id, shop: { slug: 'shop-1', name: 'Shop shop-1' } }]);
  expect((await s.call('/admin', undefined, ada)).text).not.toContain('Continue with Google');
  expect((await s.call('/', undefined, ada)).headers.location).toBe('/admin'); // signed in: to the role's home
  // the token is stored only as its hash
  expect(await owner(s, 'SELECT 1 FROM sessions WHERE token_hash = $1', [ada.split('=')[1]])).toEqual([]);
  expect(await owner(s, "SELECT action, actor, target FROM audit_log WHERE shop_id = $1 AND action = 'signin.ok'", [s.shopId])).toEqual([
    { action: 'signin.ok', actor: expect.stringMatching(/^person#\d+$/), target: `membership#${m?.id}` },
  ]);

  // sign-out ends the session and is on record
  const out = await s.call('/logout', {}, ada);
  expect([out.status, out.headers.location]).toEqual([303, '/']);
  expect(setCookie(out, 'myopic')).toMatch(/^myopic=; .*Max-Age=0/);
  expect((await s.call('/api/me', undefined, ada)).status).toBe(401);
  expect(await owner(s, "SELECT count(*)::int AS n FROM audit_log WHERE shop_id = $1 AND action = 'signout'", [s.shopId])).toEqual([{ n: 1 }]);
  // signed in again later: the same person and membership, no second invite needed
  const again = await viaGoogle(s, 'made-up-sub-ada');
  expect([again.status, (await s.call('/api/me', undefined, cookie(again, 'myopic') as string)).body]).toEqual([303, me.body]);
});

test('a forged or replayed return is refused', async () => {
  s = await server();
  await invite(s, s.shopId, 'ada@example.test');
  for (const kind of ['nonce', 'audience', 'issuer', 'expired', 'signature'] as const) {
    const f = await toGoogle(s, 'made-up-sub-ada');
    google.tamper(kind); // the token is made at the code exchange, with the tamper
    await refusedFor(s, () => back(s, f), 'token');
  }
  // a reused state: the first return signs in, its replay is refused
  const f = await toGoogle(s, 'made-up-sub-ada');
  expect((await back(s, f)).status).toBe(303);
  await refusedFor(s, () => back(s, f), 'state');
  // a state that isn't this browser's, or none
  const g = await toGoogle(s, 'made-up-sub-ada');
  const other = await toGoogle(s, 'made-up-sub-ada');
  await refusedFor(s, () => back(s, { ...g, pending: other.pending }), 'state');
  await refusedFor(s, () => s.call(g.callback), 'state');
  // a state 10 minutes and 1 second old
  const late = await toGoogle(s, 'made-up-sub-ada');
  skew = 601;
  await refusedFor(s, () => back(s, late), 'state');
  skew = 0;
  // an email Google hasn't verified: nothing is joined
  await invite(s, s.shopId, 'una@example.test');
  await refusedFor(s, () => viaGoogle(s, 'made-up-sub-una'), 'unverified');
  expect(await owner(s, "SELECT used_at FROM invites WHERE email_norm = 'una@example.test'")).toEqual([{ used_at: null }]);
  expect(await owner(s, "SELECT 1 FROM people WHERE sub = 'made-up-sub-una'")).toEqual([]);
  // the entries say why, never who by email
  expect(JSON.stringify(await owner(s, 'SELECT * FROM audit_log'))).not.toMatch(/@example\.test/);
});

test('no invite, no access', async () => {
  s = await server();
  const count = async (): Promise<number> => (await owner<{ n: number }>(s, 'SELECT count(*)::int AS n FROM people'))[0]?.n ?? 0;
  const before = await count();
  await refusedFor(s, () => viaGoogle(s, 'made-up-sub-nobody'), 'no-access', NO_ACCESS);
  // nothing is kept about them: no person, and the refusal names no one
  expect(await owner(s, "SELECT id FROM people WHERE sub = 'made-up-sub-nobody'")).toHaveLength(0);
  expect(await count()).toBe(before);
  expect(await owner(s, "SELECT actor, shop_id FROM audit_log WHERE action = 'signin.refused'")).toEqual([{ actor: 'unknown', shop_id: null }]);

  // someone who was a member and was removed (no invite now): no access either, and still the same one person
  await invite(s, s.shopId, 'ada@example.test');
  expect((await viaGoogle(s, 'made-up-sub-ada')).status).toBe(303);
  const [ada] = await owner<{ id: number }>(s, "SELECT id FROM people WHERE sub = 'made-up-sub-ada'");
  await s.pg.withShop(s.shopId, (q) => q.run('UPDATE memberships SET active = false WHERE person_id = $1', [ada?.id]));
  await refusedFor(s, () => viaGoogle(s, 'made-up-sub-ada'), 'no-access', NO_ACCESS);
  expect(await owner(s, "SELECT actor FROM audit_log WHERE action = 'signin.refused' ORDER BY id DESC LIMIT 1")).toEqual([{ actor: `person#${ada?.id}` }]);
  expect(await count()).toBe(before + 1);
});

test('two first sign-ins race', async () => {
  s = await server();
  await invite(s, s.shopId, 'ada@example.test');
  const one = await toGoogle(s, 'made-up-sub-ada');
  const two = await toGoogle(s, 'made-up-sub-ada');
  const replies = await Promise.all([back(s, one), back(s, two)]);
  expect(replies.map((r) => r.status)).toEqual([303, 303]);
  expect(
    await owner(s, "SELECT count(*)::int AS n FROM memberships m JOIN people p ON p.id = m.person_id WHERE p.sub = 'made-up-sub-ada'"),
  ).toEqual([{ n: 1 }]);
});

test('a person in two shops chooses', async () => {
  s = await server();
  const b = await s.pgDb.shop('shop-b');
  const c = await s.pgDb.shop('shop-c'); // ada is not in this one
  await invite(s, s.shopId, 'ada@example.test');
  await invite(s, b, 'ada@example.test');
  await s.tickets.create(CAR);

  const choose = async (): Promise<{ page: Reply; pending: string; shops: string[] }> => {
    const page = await viaGoogle(s, 'made-up-sub-ada');
    expect([page.status, page.text.includes('Choose a shop')]).toEqual([200, true]);
    expect(cookie(page, 'myopic')).toBeNull();
    return { page, pending: cookie(page, 'myopic-signin') as string, shops: [...page.text.matchAll(/name="shop" value="(\d+)"/g)].map((m) => m[1] as string) };
  };
  const first = await choose();
  expect(first.page.text).toContain('Shop shop-1');
  expect(first.page.text).toContain('Shop shop-b');
  expect(first.shops.sort()).toEqual([String(s.shopId), String(b)].sort());
  const picked = await s.call('/signin/choose', { shop: String(b) }, first.pending);
  expect([picked.status, picked.headers.location]).toEqual([303, '/admin']);
  const inB = cookie(picked, 'myopic') as string;
  const me = (await s.call('/api/me', undefined, inB)).body as { id: number; shop: unknown };
  expect(me.shop).toEqual({ slug: 'shop-b', name: 'Shop shop-b' });
  await s.pg.withShop(b, (q) =>
    s.deps.passkeys.add(q, { membershipId: me.id, credentialId: 'made-up-key', publicKey: Buffer.from([1]), counter: 0, transports: [], label: 'Made up' }),
  ); // an admin's passkey first
  expect((await s.call('/api/tickets', undefined, inB)).body).toEqual({ tickets: [] }); // B's data only
  // the pending choice is used once
  expect(cookie(await s.call('/signin/choose', { shop: String(b) }, first.pending), 'myopic')).toBeNull();

  // a shop they aren't in, or no shop: 403, no session
  for (const shop of [String(c), 'x', '']) {
    const again = await choose();
    const forged = await s.call('/signin/choose', { shop }, again.pending);
    expect([forged.status, cookie(forged, 'myopic')]).toEqual([403, null]);
  }
});

test('sessions end', async () => {
  s = await server();
  // an admin, kept busy: still signed in at 11 h 55 min, out after 12 h
  const busy = await signInAs(s, 'shop-1', 'admin', 'Busy Admin');
  for (skew = 0; skew <= 11 * HOUR + 55 * 60; skew += 115 * 60) expect([skew, (await s.call('/api/me', undefined, busy)).status]).toEqual([skew, 200]);
  skew = 12 * HOUR + 1;
  expect((await s.call('/api/me', undefined, busy)).status).toBe(401);
  // an admin away 2 hours
  skew = 0;
  const idle = await signInAs(s, 'shop-1', 'admin', 'Idle Admin');
  skew = 2 * HOUR - 60;
  expect((await s.call('/api/me', undefined, idle)).status).toBe(200);
  skew += 2 * HOUR + 1;
  expect((await s.call('/api/me', undefined, idle)).status).toBe(401);
  // a technician 29 days idle, twice, still works (30 days, sliding); 30 days and a second away, out
  skew = 0;
  const tech = await signInAs(s, 'shop-1', 'mechanic', 'Tia Tech');
  for (const days of [29, 58]) {
    skew = days * DAY;
    expect((await s.call('/api/tickets', undefined, tech)).status).toBe(200);
  }
  skew = 88 * DAY + 1;
  expect((await s.call('/api/tickets', undefined, tech)).status).toBe(401);
  // a removed member, or a suspended shop: out at once
  skew = 0;
  const gone = await signInAs(s, 'shop-1', 'admin', 'Gone Admin');
  const [g] = await owner<{ id: number }>(s, "SELECT m.id FROM memberships m JOIN people p ON p.id = m.person_id WHERE p.name = 'Gone Admin'");
  await s.inShop((q) => s.deps.memberships.remove(q, g?.id as number));
  expect((await s.call('/api/me', undefined, gone)).status).toBe(401);
  const other = await s.pgDb.shop('shop-z');
  const suspended = await signInAs(s, 'shop-z', 'admin', 'Zed Admin');
  expect((await s.call('/api/me', undefined, suspended)).status).toBe(200);
  await owner(s, "UPDATE shops SET status = 'suspended' WHERE id = $1", [other]);
  expect((await s.call('/api/me', undefined, suspended)).status).toBe(401);
});

test('tech sign-in is off by default', async () => {
  expect(loadConfig({ SHOP_ROOT: REPO_ROOT }).techSignIn).toBe(false);
  s = await server({ techSignIn: false });
  expect((await s.call('/tech')).status).toBe(404);
  await invite(s, s.shopId, 'tia@example.test', 'mechanic'); // made while it was on
  await refusedFor(s, () => viaGoogle(s, 'made-up-sub-tia'), 'no-access', NO_ACCESS);
  expect(() => checkInviteRole('mechanic', false)).toThrow(new BadInput("Technicians don't sign in yet."));
  expect(checkInviteRole('mechanic', true)).toBe('mechanic');
  const out: string[] = [];
  const io = { prompt: () => Promise.resolve(''), out: (l: string) => void out.push(l) };
  const env = { DATABASE_URL: s.pgDb.url };
  expect(await runCommand(['invite', '--shop', 'shop-1', 'tia2@example.test', '--role', 'technician'], io, env)).toBe(1);
  expect(out).toEqual(["Technicians don't sign in yet."]);
  out.length = 0;
  expect(await runCommand(['invite', '--shop', 'shop-1', 'ada@example.test'], io, env)).toBe(0);
  expect(out).toEqual(['Invited ada@example.test to shop-1 as Admin; it lasts 7 days.']);
  expect(await owner(s, "SELECT shop_id, actor, action FROM audit_log WHERE action = 'invite.create'")).toEqual([
    { shop_id: s.shopId, actor: 'cli', action: 'invite.create' },
  ]);
  expect((await viaGoogle(s, 'made-up-sub-ada')).headers.location).toBe('/admin');
});

test('rate limit', async () => {
  s = await server();
  const from = (ip: string) => ({ 'CF-Connecting-IP': ip }); // as cloudflared on this host passes the client's address
  for (let i = 0; i < 20; i++) expect((await s.call('/auth/google/start', undefined, undefined, from('203.0.113.7'))).status).toBe(302);
  const r = await s.call('/auth/google/start', undefined, undefined, from('203.0.113.7'));
  expect([r.status, shows(r, TOO_MANY)]).toEqual([429, true]);
  expect((await s.call('/auth/google/start', undefined, undefined, from('203.0.113.8'))).status).toBe(302);
  // one IPv6 /64 hopping addresses is one client
  for (let i = 1; i <= 20; i++) expect((await s.call('/auth/google/start', undefined, undefined, from(`2001:db8:1:2::${i.toString(16)}`))).status).toBe(302);
  expect((await s.call('/auth/google/start', undefined, undefined, from('2001:db8:1:2::ffff'))).status).toBe(429);
  expect((await s.call('/auth/google/start', undefined, undefined, from('2001:db8:1:3::1'))).status).toBe(302);
  for (let i = 0; i < 20; i++) expect((await s.call('/auth/google/callback?state=x&code=y', undefined, undefined, from('203.0.113.9'))).status).toBe(400);
  expect((await s.call('/auth/google/callback?state=x&code=y', undefined, undefined, from('203.0.113.9'))).status).toBe(429);
  expect(await refusals(s, 'rate')).toBe(3); // the first refusal of each client in each window
});

test('old routes are gone', async () => {
  s = await server();
  const admin = await s.admin();
  for (const path of ['/login/admin', '/login/tech', '/setup']) {
    expect([path, (await s.call(path)).status]).toEqual([path, 404]);
    expect([path, (await s.call(path, { name: 'x', secret: 'y' }, admin)).status]).toEqual([path, 404]);
  }
  for (const [path, body] of [['/api/users', { name: 'Cy Newhire', role: 'mechanic', secret: '11223344' }], [`/api/users/${s.ids['Al Fixit']}`, { active: false }]] as const)
    expect([path, (await s.call(path, body, admin)).status]).toEqual([path, 404]);
  const out: string[] = [];
  const io = { prompt: () => Promise.resolve(''), out: (l: string) => void out.push(l) };
  expect(await runCommand(['admin', 'Owner Test'], io, { DATABASE_URL: s.pgDb.url })).toBe(2);
  expect(out).toEqual(['Use: invite --shop <slug> <email>']);
});

test('the cookie', async () => {
  for (const [origin, name, secure] of [
    ['https://app.example.test', '__Host-myopic', true],
    ['http://127.0.0.1:8081', 'myopic', false],
  ] as const) {
    s = await server({ appOrigin: origin });
    await invite(s, s.shopId, 'ada@example.test');
    const f = await toGoogle(s, 'made-up-sub-ada');
    expect(f.pending.startsWith(`${name}-signin=`)).toBe(true);
    const r = await back(s, f);
    const line = setCookie(r, name) as string;
    expect(line).toMatch(new RegExp(`^${name}=[\\w-]{40,}; `));
    const attrs = line.split('; ').slice(1);
    expect(attrs.filter((a) => !a.startsWith('Max-Age=')).sort()).toEqual(['HttpOnly', 'Path=/', 'SameSite=Lax', ...(secure ? ['Secure'] : [])].sort());
    expect((await s.call('/api/me', undefined, cookie(r, name) as string)).status).toBe(200);
    await s.close();
    s = undefined as unknown as TestServer;
  }
});

test("without Google's values the server still starts and says sign-in isn't set up", async () => {
  s = await makeServer({ now });
  const front = await s.call('/');
  expect([front.status, shows(front, "Sign-in isn't set up yet."), front.text.includes('/auth/google/start')]).toEqual([200, true, false]);
  expect(shows(await s.call('/auth/google/start'), "Sign-in isn't set up yet.")).toBe(true);
  expect((await s.call('/api/me', undefined, await s.admin())).status).toBe(200); // sessions still work
});
