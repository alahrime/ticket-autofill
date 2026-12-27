// Admin passkeys over HTTP, against a software authenticator (@shop/oidc-testing's softPasskey) and
// @simplewebauthn/server's real checks: an admin enrols before anything else, a sensitive action needs a passkey
// confirmation in the last 15 minutes, a bad assertion is refused (and audited), and technicians are never asked.
// Made-up people only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { softPasskey, type SoftPasskey } from '@shop/oidc-testing';
import { parse } from 'yaml';
import { tokenHash } from '../src/signin/sessions';
import { ADMIN, CAR, makeServer, type Reply, send, signInAs, type TestServer } from './helpers';

jest.setTimeout(60_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const ORIGIN = 'http://app.example.test';
const RP_ID = 'app.example.test';
const REFUSED = "That passkey didn't work. Try again.";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('made-up-logo')]);
const LINES = [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }];

let s: TestServer;
let clock = 1_900_000_000; // the sign-in clock, in seconds; tests move it
beforeEach(async () => {
  clock = 1_900_000_000;
  s = await makeServer({ now: () => clock });
});
afterEach(() => s.close());

/** Any method, JSON (an object) or raw bytes of `type`. */
function call(cookie: string, method: string, path: string, body?: unknown, type = 'application/json'): Promise<Reply> {
  const raw = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  return send(s.base, method, path, raw, {
    Cookie: cookie,
    ...(raw && { 'Content-Type': type, 'Content-Length': String(raw.length) }),
  });
}

const status = async (p: Promise<Reply>): Promise<[number, unknown]> => {
  const r = await p;
  return [r.status, (r.body as J)?.error];
};

/** Enrols `key` for the session `cookie` through the API -> the register reply. */
async function enrol(cookie: string, key: SoftPasskey, label?: string): Promise<Reply> {
  const o = await call(cookie, 'POST', '/api/passkeys/register/options', {});
  expect([o.status, (o.body as J).error]).toEqual([200, undefined]);
  return call(cookie, 'POST', '/api/passkeys/register', { response: key.register(o.body as J), ...(label !== undefined && { label }) });
}

/** The confirmation options for `cookie`. */
async function options(cookie: string): Promise<J> {
  const o = await call(cookie, 'POST', '/api/passkeys/confirm/options', {});
  expect([o.status, (o.body as J).error]).toEqual([200, undefined]);
  return o.body;
}

/** Confirms with `key` for `cookie` (an assertion over fresh options) -> the reply. */
async function confirm(cookie: string, key: SoftPasskey, opts?: { counter?: number; userVerified?: boolean }): Promise<Reply> {
  return call(cookie, 'POST', '/api/passkeys/confirm', { response: key.assert(await options(cookie), opts) });
}

/** The session row behind `cookie`: when it last confirmed. */
const confirmedAt = async (cookie: string): Promise<number | null> => {
  const token = cookie.split('=')[1] as string;
  const row = await s.pg.platform((q) => q.one<{ confirmed_at: number | null }>('SELECT confirmed_at FROM sessions WHERE token_hash = $1', [tokenHash(token)]));
  return row?.confirmed_at ?? null;
};

/** shop-1's audit entries of `action`: their target and detail. */
const audit = (action: string): Promise<J[]> =>
  s.inShop((q) => q.rows('SELECT actor, target, detail FROM audit_log WHERE action = $1 ORDER BY id', [action]));

/** An unenrolled admin of shop-1 (ADMIN) and a passkey to enrol. */
const newAdmin = async (): Promise<{ a: string; key: SoftPasskey }> => ({
  a: await signInAs(s, 'shop-1', 'admin', ADMIN, { enrolled: false }),
  key: softPasskey(ORIGIN, RP_ID),
});

/** Every operation in openapi.yaml, with a path made of made-up values. */
function everyOperation(): Array<[string, string]> {
  const spec: J = parse(readFileSync(join(__dirname, '..', 'openapi.yaml'), 'utf8'));
  return Object.entries(spec.paths as Record<string, J>).flatMap(([path, item]) =>
    ['get', 'post', 'put', 'delete']
      .filter((m) => item[m])
      .map((m): [string, string] => [m.toUpperCase(), path.replace(/\{no\}/g, '9000010').replace(/\{\w+\}/g, '1')]),
  );
}

describe('admin passkeys', () => {
  it('an admin enrols before anything else', async () => {
    const { a, key } = await newAdmin();
    expect(await status(call(a, 'GET', '/api/tickets'))).toEqual([403, 'enrol']);
    expect(await status(call(a, 'PUT', '/api/settings', { name: 'MADE-UP MOTORS' }))).toEqual([403, 'enrol']);
    // no route skips the gate; only /api/me, its own passkeys and the enrolment answer
    const open = new Set(['GET /api/me', 'GET /api/passkeys', 'POST /api/passkeys/register/options', 'POST /api/passkeys/register']);
    for (const [method, path] of everyOperation()) {
      if (open.has(`${method} ${path}`)) continue;
      expect([method, path, ...(await status(call(a, method, path, method === 'GET' ? undefined : {})))]).toEqual([method, path, 403, 'enrol']);
    }
    expect(await status(call(a, 'POST', '/api/passkeys/confirm/options', {}))).toEqual([403, 'enrol']);
    expect((await call(a, 'GET', '/api/me')).status).toBe(200);
    expect((await call(a, 'GET', '/api/passkeys')).body).toEqual({ passkeys: [] });
    // the pages send them to /passkey; that page and sign-out still answer
    for (const page of ['/admin', '/settings', '/bills', '/']) {
      const r = await call(a, 'GET', page);
      expect([page, r.status, r.headers.location]).toEqual([page, 302, page === '/' ? '/admin' : '/passkey']);
    }
    expect((await call(a, 'GET', '/passkey')).status).toBe(200);
    // a label over 40 characters is refused, and nothing is enrolled
    expect(await status(enrol(a, key, 'x'.repeat(41)))).toEqual([400, 'The name can be at most 40 characters.']);
    expect((await call(a, 'GET', '/api/tickets')).status).toBe(403);

    const r = await enrol(a, key);
    expect(r.status).toBe(201);
    expect((await call(a, 'GET', '/api/passkeys')).body).toEqual({ passkeys: [{ label: 'This device', created: expect.any(String), lastUsed: null }] });
    expect(await audit('passkey.add')).toEqual([{ actor: expect.stringMatching(/^person#\d+$/), target: `membership#${s.ids[ADMIN]}`, detail: {} }]);
    expect((await call(a, 'GET', '/api/tickets')).status).toBe(200);
    expect((await call(a, 'GET', '/admin')).status).toBe(200);
    const edit = { ...((await call(a, 'GET', '/api/settings')).body as J) };
    for (const k of ['rule', 'firstInvoiceNo', 'hasLogo']) delete edit[k];
    edit.name = 'MADE-UP MOTORS';
    expect(await status(call(a, 'PUT', '/api/settings', edit))).toEqual([401, 'confirm']);
    expect(await confirmedAt(a)).toBeNull();
    expect((await confirm(a, key)).status).toBe(204);
    expect(await confirmedAt(a)).toBe(clock);
    expect(await audit('passkey.confirm')).toHaveLength(1);
    const saved = await call(a, 'PUT', '/api/settings', edit);
    expect([saved.status, (saved.body as J).name]).toEqual([200, 'MADE-UP MOTORS']);
  });

  it('a second passkey needs a confirmation; a technician has none to make', async () => {
    const { a, key } = await newAdmin();
    expect((await enrol(a, key, '  Desk PC  ')).status).toBe(201);
    expect(await status(call(a, 'POST', '/api/passkeys/register/options', {}))).toEqual([401, 'confirm']);
    expect((await confirm(a, key)).status).toBe(204);
    clock += 1;
    expect((await enrol(a, softPasskey(ORIGIN, RP_ID), 'Phone')).status).toBe(201);
    expect(((await call(a, 'GET', '/api/passkeys')).body as J).passkeys.map((k: J) => k.label)).toEqual(['Desk PC', 'Phone']);
    const al = await s.tech('Al Fixit');
    for (const path of ['/api/passkeys/register/options', '/api/passkeys/confirm/options'])
      expect(await status(call(al, 'POST', path, {}))).toEqual([403, 'not allowed']);
  });

  it('a sensitive action needs a confirmation in the last 15 minutes', async () => {
    const { a, key } = await newAdmin();
    expect((await enrol(a, key)).status).toBe(201);
    // a bill to fix and delete: the first number confirmed, a ticket billed as 9000010 (version 2)
    expect((await confirm(a, key)).status).toBe(204);
    expect((await s.call('/api/own-bills/first-number', { invoice_no: '9000010' }, a)).status).toBe(204);
    const t = (await s.call('/api/tickets', { ...CAR, mechanic: 'Al Fixit', lines: LINES }, a)).body as J;
    expect((await s.call(`/api/tickets/${t.id}/bill`, { version: 1 }, a)).status).toBe(201);
    const settings = async (): Promise<J> => {
      const got = { ...((await call(a, 'GET', '/api/settings')).body as J) };
      for (const k of ['rule', 'firstInvoiceNo', 'hasLogo']) delete got[k];
      return { ...got, phone: '(555)010-0042' };
    };
    let version = 2;
    const routes: Array<[string, () => Promise<Reply>, number]> = [
      ['PUT /api/settings', async () => call(a, 'PUT', '/api/settings', await settings()), 200],
      ['PUT /api/settings/logo', () => call(a, 'PUT', '/api/settings/logo', PNG, 'image/png'), 204],
      ['DELETE /api/settings/logo', () => call(a, 'DELETE', '/api/settings/logo'), 204],
      ['PUT /api/catalog/csv', () => call(a, 'PUT', '/api/catalog/csv', 'code,description,aliases,sided,part_price,labor_price\nP1,MADE-UP PART,,no,1,0\n', 'text/csv'), 200],
      ['POST /api/own-bills/{no}/fix', () => call(a, 'POST', '/api/own-bills/9000010/fix', { version, fields: { first: 'john' } }), 200],
      ['DELETE /api/own-bills/{no}', () => call(a, 'DELETE', '/api/own-bills/9000010', { version }), 200],
    ];
    let confirmed = clock;
    for (const [name, go, ok] of routes) {
      clock = confirmed + 15 * 60 + 1;
      expect([name, ...(await status(go()))]).toEqual([name, 401, 'confirm']);
      expect(await confirmedAt(a)).toBe(confirmed); // refused: nothing changed, not even the confirmation
      expect((await confirm(a, key)).status).toBe(204);
      confirmed = clock;
      clock += 15 * 60; // 15 minutes on: still confirmed
      const r = await go();
      expect([name, r.status, (r.body as J)?.error]).toEqual([name, ok, undefined]);
      if (name.includes('own-bills')) version += 1;
    }
    // each went through once confirmed: the phone saved, the bill fixed and then deleted
    expect(((await call(a, 'GET', '/api/settings')).body as J).phone).toBe('(555)010-0042');
    expect((await call(a, 'GET', '/api/own-bills/9000010')).status).toBe(404);
  });

  it('a bad assertion is refused', async () => {
    const { a, key } = await newAdmin();
    expect((await enrol(a, key)).status).toBe(201);
    // shop B's admin and their passkey; and a second admin of this shop with theirs
    await s.pgDb.shop('shop-b');
    const b = await signInAs(s, 'shop-b', 'admin', 'Bea Other', { enrolled: false });
    const bKey = softPasskey(ORIGIN, RP_ID);
    expect((await enrol(b, bKey)).status).toBe(201);
    const c = await signInAs(s, 'shop-1', 'admin', 'Cy Second', { enrolled: false });
    const cKey = softPasskey(ORIGIN, RP_ID);
    expect((await enrol(c, cKey)).status).toBe(201);

    expect((await confirm(a, key)).status).toBe(204); // counter 1
    const at = clock;
    clock += 60;
    const refused = async (what: string, r: Promise<Reply>, reason: string): Promise<void> => {
      const before = (await audit('passkey.refused')).length;
      expect([what, ...(await status(r))]).toEqual([what, 400, REFUSED]);
      const entries = await audit('passkey.refused');
      expect([what, entries.length, entries.at(-1)?.detail]).toEqual([what, before + 1, { reason }]);
      expect([what, await confirmedAt(a)]).toEqual([what, at]);
    };
    await refused("shop B's passkey", (async () => call(a, 'POST', '/api/passkeys/confirm', { response: bKey.assert(await options(a)) }))(), 'unknown');
    await refused("another admin's passkey", (async () => call(a, 'POST', '/api/passkeys/confirm', { response: cKey.assert(await options(a)) }))(), 'unknown');
    await refused('the user not verified', confirm(a, key, { counter: 2, userVerified: false }), 'invalid');
    await refused('the counter not raised', confirm(a, key, { counter: 1 }), 'counter');
    await refused('the counter lower', confirm(a, key, { counter: 0 }), 'counter');
    const old = await options(a);
    clock += 5 * 60 + 1;
    await refused('a challenge 5 minutes and 1 second old', call(a, 'POST', '/api/passkeys/confirm', { response: key.assert(old, { counter: 5 }) }), 'challenge');
    const once = key.assert(await options(a), { counter: 6 });
    expect((await call(a, 'POST', '/api/passkeys/confirm', { response: once })).status).toBe(204);
    const now = clock;
    clock += 60;
    const confirmedBefore = await confirmedAt(a);
    expect(confirmedBefore).toBe(now);
    const before = (await audit('passkey.refused')).length;
    expect(await status(call(a, 'POST', '/api/passkeys/confirm', { response: once }))).toEqual([400, REFUSED]); // the same assertion again
    expect(await audit('passkey.refused')).toHaveLength(before + 1);
    expect(await confirmedAt(a)).toBe(now);
    // a reused challenge: options once, two assertions over it
    const twice = await options(a);
    expect((await call(a, 'POST', '/api/passkeys/confirm', { response: key.assert(twice, { counter: 7 }) })).status).toBe(204);
    const second = await call(a, 'POST', '/api/passkeys/confirm', { response: key.assert(twice, { counter: 8 }) });
    expect([second.status, (second.body as J).error]).toEqual([400, REFUSED]);
    expect((await audit('passkey.refused')).at(-1).detail).toEqual({ reason: 'challenge' });
    // a registration challenge isn't a confirmation's, nor the other way round
    const reg = await call(a, 'POST', '/api/passkeys/register/options', {});
    expect(reg.status).toBe(200); // confirmed a moment ago
    expect(await status(call(a, 'POST', '/api/passkeys/confirm', { response: key.assert(reg.body as J, { counter: 9 }) }))).toEqual([400, REFUSED]);
  });

  it('technicians are never asked', async () => {
    const al = await s.tech('Al Fixit');
    const t = await s.call('/api/tickets', { ...CAR, mechanic: 'Al Fixit' }, al);
    expect(t.status).toBe(200);
    expect((await call(al, 'GET', '/api/tickets')).status).toBe(200);
    expect((await call(al, 'GET', `/api/tickets/${(t.body as J).id}`)).status).toBe(200);
    expect((await call(al, 'GET', '/api/me')).status).toBe(200);
    expect((await call(al, 'GET', '/tech')).status).toBe(200);
    clock += 24 * 3600; // a day later: still no confirmation asked
    expect((await call(al, 'GET', '/api/tickets')).status).toBe(200);
    expect(await s.inShop((q) => q.rows('SELECT 1 FROM passkeys'))).toEqual([]);
  });
});
