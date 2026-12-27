// The People routes over HTTP: the members and invites an admin sees, inviting (Technicians only while their sign-in
// is on), withdrawing, removing, changing a role and resetting passkeys. A removed person, or one whose role changed or
// whose passkeys were reset, is out at once; a shop always keeps one active admin, even when two admins race; and each
// write needs a passkey confirmation in the last 15 minutes. Made-up people only.
import { type FakeGoogle, startFakeGoogle } from '@shop/oidc-testing';
import { escapeHtml } from '../src/http/pages';
import { tokenHash } from '../src/signin/sessions';
import { ADMIN, makeServer, type Reply, send, signInAs, type TestServer } from './helpers';

jest.setTimeout(60_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const NO_ACCESS = "You don't have access. Ask your shop admin to invite you.";
const LAST_ADMIN = 'A shop needs at least one admin.';

let google: FakeGoogle;
beforeAll(async () => {
  google = await startFakeGoogle();
  google.addAccount({ sub: 'made-up-sub-ada', email: 'ada@example.test', name: 'Ada Testperson' });
});
afterAll(() => google?.stop());

let clock = 1_900_000_000; // the sign-in clock, in seconds; tests move it
let s: TestServer;
const server = (opts: Parameters<typeof makeServer>[0] = {}): Promise<TestServer> =>
  makeServer({ google, now: () => clock, techSignIn: true, ...opts });
beforeEach(() => {
  clock = 1_900_000_000;
});
afterEach(async () => {
  await s?.close();
});

/** Any method, a JSON body when given. */
function call(cookie: string, method: string, path: string, body?: unknown): Promise<Reply> {
  const raw = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return send(s.base, method, path, raw, {
    Cookie: cookie,
    ...(raw && { 'Content-Type': 'application/json', 'Content-Length': String(raw.length) }),
  });
}

const answer = async (p: Promise<Reply>): Promise<[number, unknown]> => {
  const r = await p;
  return [r.status, (r.body as J)?.error];
};

/** Signs `sub` in through the fake Google -> the reply and the session cookie (null: none set). */
async function viaGoogle(sub: string): Promise<{ r: Reply; cookie: string | null }> {
  const start = await s.call('/auth/google/start');
  const pending = (start.headers['set-cookie'] ?? []).map((c) => c.split(';')[0] as string).find((c) => c.startsWith('myopic-signin='));
  google.nextLogin(sub);
  const authorize = new URL(start.headers.location as string);
  const back = await send(authorize.origin, 'GET', authorize.pathname + authorize.search);
  const to = new URL(back.headers.location as string);
  const r = await s.call(to.pathname + to.search, undefined, pending);
  const cookie = (r.headers['set-cookie'] ?? []).map((c) => c.split(';')[0] as string).find((c) => /^myopic=./.test(c)) ?? null;
  return { r, cookie };
}

/** The membership's live sessions, counted in the database. */
const sessionsOf = (membershipId: number): Promise<number> =>
  s.inShop(async (q) => ((await q.one<{ n: number }>('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1', [membershipId]))?.n ?? 0));

const people = async (admin: string): Promise<J> => {
  const r = await call(admin, 'GET', '/api/people');
  expect(r.status).toBe(200);
  return r.body;
};

describe('people', () => {
  it('lists the members with their passkeys, and the live invites', async () => {
    s = await server();
    const admin = await s.admin();
    const made = await call(admin, 'POST', '/api/people/invites', { email: ' ADA@Example.test ', role: 'admin' });
    expect(made.status).toBe(201);
    expect(made.body).toEqual({ id: expect.any(Number), email: 'ada@example.test', role: 'admin', expires: expect.any(String) });
    const got = await people(admin);
    expect(got.members).toEqual([
      { id: s.ids[ADMIN], name: ADMIN, email: 'owner-test@example.test', role: 'admin', active: true, passkeys: 1 },
      { id: s.ids['Al Fixit'], name: 'Al Fixit', email: 'al-fixit@example.test', role: 'mechanic', active: true, passkeys: 0 },
      { id: s.ids['Bo Wrench'], name: 'Bo Wrench', email: 'bo-wrench@example.test', role: 'mechanic', active: true, passkeys: 0 },
    ]);
    expect(got.invites).toEqual([made.body]);
    expect(got.techSignIn).toBe(true);
    // the same address twice, a member's address, and no address: 400, nothing more
    expect(await answer(call(admin, 'POST', '/api/people/invites', { email: 'ada@example.test', role: 'admin' }))).toEqual([400, 'That address is already invited.']);
    expect(await answer(call(admin, 'POST', '/api/people/invites', { email: 'al-fixit@example.test', role: 'admin' }))).toEqual([400, 'That person is already a member.']);
    expect((await call(admin, 'POST', '/api/people/invites', { email: 'nope', role: 'admin' })).status).toBe(400);
    expect((await call(admin, 'POST', '/api/people/invites', { email: 'x@example.test', role: 'owner' })).status).toBe(400);
    expect((await people(admin)).invites).toHaveLength(1);
    // withdrawn: no longer listed, and the address can't sign in with it; a second withdraw is a 404
    expect((await call(admin, 'DELETE', `/api/people/invites/${(made.body as J).id}`)).status).toBe(204);
    expect((await people(admin)).invites).toEqual([]);
    expect((await call(admin, 'DELETE', `/api/people/invites/${(made.body as J).id}`)).status).toBe(404);
    const { r, cookie } = await viaGoogle('made-up-sub-ada');
    expect([r.status, r.text.includes(escapeHtml(NO_ACCESS)), cookie]).toEqual([403, true, null]);
    // a technician has no People page
    expect((await call(await s.tech('Al Fixit'), 'GET', '/api/people')).status).toBe(403);
  });

  it("inviting a Technician is refused while technicians' sign-in is off", async () => {
    s = await server({ techSignIn: false });
    const admin = await s.admin();
    expect(await answer(call(admin, 'POST', '/api/people/invites', { email: 'ada@example.test', role: 'mechanic' }))).toEqual([
      400,
      "Technicians don't sign in yet.",
    ]);
    expect((await people(admin)).invites).toEqual([]);
    expect((await people(admin)).techSignIn).toBe(false);
    // nor can an admin be made one
    expect(await answer(call(admin, 'PUT', `/api/people/${s.ids[ADMIN]}/role`, { role: 'mechanic' }))).toEqual([400, "Technicians don't sign in yet."]);
    expect((await call(admin, 'POST', '/api/people/invites', { email: 'ada@example.test', role: 'admin' })).status).toBe(201);
  });

  it('a removed person is out at once', async () => {
    s = await server();
    const admin = await s.admin();
    expect((await call(admin, 'POST', '/api/people/invites', { email: 'ada@example.test', role: 'admin' })).status).toBe(201);
    const first = await viaGoogle('made-up-sub-ada');
    expect(first.r.status).toBe(303);
    const ada = first.cookie as string;
    expect((await call(ada, 'GET', '/api/me')).status).toBe(200);
    const id = ((await people(admin)).members as J[]).find((m) => m.name === 'Ada Testperson').id as number;
    expect(await sessionsOf(id)).toBe(1);
    await s.inShop((q) =>
      s.deps.passkeys.add(q, { membershipId: id, credentialId: 'made-up-ada-key', publicKey: Buffer.from([1]), counter: 0, transports: [], label: 'Made up' }),
    );

    // removed: their sessions and passkeys go in the same transaction, the next request is a 401 with no shop data
    expect((await call(admin, 'DELETE', `/api/people/${id}`)).status).toBe(204);
    expect(await sessionsOf(id)).toBe(0);
    expect(((await people(admin)).members as J[]).find((m) => m.id === id)).toMatchObject({ passkeys: 0 });
    expect(
      await s.inShop((q) => q.rows("SELECT detail FROM audit_log WHERE action = 'member.remove' AND target = $1", [`membership#${id}`])),
    ).toEqual([{ detail: { passkeys: 1 } }]);
    const next = await call(ada, 'GET', '/api/me');
    expect([next.status, next.body]).toEqual([401, { error: 'sign in' }]);
    expect(((await people(admin)).members as J[]).find((m) => m.id === id)).toMatchObject({ active: false });
    // signing in again: no access
    const again = await viaGoogle('made-up-sub-ada');
    expect([again.r.status, again.r.text.includes(escapeHtml(NO_ACCESS)), again.cookie]).toEqual([403, true, null]);
    // removing them twice, or someone who isn't a member here: 404
    expect((await call(admin, 'DELETE', `/api/people/${id}`)).status).toBe(404);
    expect((await call(admin, 'DELETE', '/api/people/999')).status).toBe(404);
    // invited back: the same membership, but the old passkey is gone, so they enrol again
    expect((await call(admin, 'POST', '/api/people/invites', { email: 'ada@example.test', role: 'admin' })).status).toBe(201);
    const back = await viaGoogle('made-up-sub-ada');
    expect(back.r.status).toBe(303);
    expect((await call(back.cookie as string, 'GET', '/api/me')).body).toMatchObject({ id });
    expect(await answer(call(back.cookie as string, 'GET', '/api/tickets'))).toEqual([403, 'enrol']);

    // a role change ends their sessions too (two of them)
    const al = s.ids['Al Fixit'] as number;
    const tech = [await s.tech('Al Fixit'), await s.tech('Al Fixit')];
    expect(await sessionsOf(al)).toBe(2);
    expect((await call(admin, 'PUT', `/api/people/${al}/role`, { role: 'admin' })).status).toBe(204);
    expect(await sessionsOf(al)).toBe(0);
    for (const t of tech) expect((await call(t, 'GET', '/api/me')).status).toBe(401);
    expect(((await people(admin)).members as J[]).find((m) => m.id === al)).toMatchObject({ role: 'admin', active: true });
    // the same role again changes nothing
    const alAdmin = await signInAs(s, 'shop-1', 'admin', 'Al Fixit');
    expect((await call(admin, 'PUT', `/api/people/${al}/role`, { role: 'admin' })).status).toBe(204);
    expect((await call(alAdmin, 'GET', '/api/me')).status).toBe(200);
    expect((await call(admin, 'PUT', `/api/people/${al}/role`, { role: 'owner' })).status).toBe(400);

    // a passkey reset ends their sessions and leaves them to enrol again
    expect((await call(admin, 'DELETE', `/api/people/${al}/passkeys`)).status).toBe(204);
    expect(await sessionsOf(al)).toBe(0);
    expect((await call(alAdmin, 'GET', '/api/me')).status).toBe(401);
    expect(((await people(admin)).members as J[]).find((m) => m.id === al)).toMatchObject({ passkeys: 0 });
    const fresh = await signInAs(s, 'shop-1', 'admin', 'Al Fixit', { enrolled: false });
    expect(await answer(call(fresh, 'GET', '/api/tickets'))).toEqual([403, 'enrol']);
  });

  it('the last admin can not be removed or demoted', async () => {
    s = await server();
    const admin = await s.admin();
    const me = s.ids[ADMIN] as number;
    expect(await answer(call(admin, 'DELETE', `/api/people/${me}`))).toEqual([400, LAST_ADMIN]);
    expect(await answer(call(admin, 'PUT', `/api/people/${me}/role`, { role: 'mechanic' }))).toEqual([400, LAST_ADMIN]);
    expect(await sessionsOf(me)).toBe(1); // still signed in
    expect(((await people(admin)).members as J[]).find((m) => m.id === me)).toMatchObject({ role: 'admin', active: true });

    // with a second admin, either may go, and the one left can't
    const other = await signInAs(s, 'shop-1', 'admin', 'Cy Second');
    const otherId = ((await people(admin)).members as J[]).find((m) => m.name === 'Cy Second').id as number;
    expect((await call(other, 'DELETE', `/api/people/${me}`)).status).toBe(204);
    expect((await call(admin, 'GET', '/api/me')).status).toBe(401);
    expect(await answer(call(other, 'DELETE', `/api/people/${otherId}`))).toEqual([400, LAST_ADMIN]);
    // a removed admin doesn't count
    expect(await answer(call(other, 'PUT', `/api/people/${otherId}/role`, { role: 'mechanic' }))).toEqual([400, LAST_ADMIN]);
  });

  it('two admins demoting each other at once: one of them stays an admin', async () => {
    s = await server();
    let a = await s.admin();
    let b = await signInAs(s, 'shop-1', 'admin', 'Cy Second');
    const aId = s.ids[ADMIN] as number;
    const bId = ((await people(a)).members as J[]).find((m) => m.name === 'Cy Second').id as number;
    for (let round = 0; round < 5; round++) {
      const [ra, rb] = await Promise.all([
        call(a, round % 2 ? 'DELETE' : 'PUT', `/api/people/${bId}${round % 2 ? '' : '/role'}`, round % 2 ? undefined : { role: 'mechanic' }),
        call(b, round % 2 ? 'DELETE' : 'PUT', `/api/people/${aId}${round % 2 ? '' : '/role'}`, round % 2 ? undefined : { role: 'mechanic' }),
      ]);
      // the other waits for the first's lock and is refused (or, if it came later, finds itself signed out)
      expect([ra.status, rb.status].filter((x) => x === 204)).toEqual([204]);
      expect([400, 401]).toContain([ra.status, rb.status].find((x) => x !== 204));
      const admins = await s.inShop((q) => q.rows<{ id: number }>("SELECT id FROM memberships WHERE role = 'admin' AND active"));
      expect(admins).toHaveLength(1);
      // put both back for the next round
      a = await signInAs(s, 'shop-1', 'admin', ADMIN);
      b = await signInAs(s, 'shop-1', 'admin', 'Cy Second');
    }
  });

  it('every write needs a passkey confirmation in the last 15 minutes', async () => {
    s = await server();
    const admin = await s.admin();
    const invite = (await call(admin, 'POST', '/api/people/invites', { email: 'ada@example.test', role: 'admin' })).body as J;
    const al = s.ids['Al Fixit'] as number;
    const second = await signInAs(s, 'shop-1', 'admin', 'Cy Second');
    const cy = ((await people(admin)).members as J[]).find((m) => m.name === 'Cy Second').id as number;
    const writes: Array<[string, string, unknown?]> = [
      ['POST', '/api/people/invites', { email: 'bea@example.test', role: 'admin' }],
      ['DELETE', `/api/people/invites/${invite.id}`],
      ['PUT', `/api/people/${al}/role`, { role: 'admin' }],
      ['DELETE', `/api/people/${al}`],
      ['DELETE', `/api/people/${cy}/passkeys`],
      ['GET', '/api/audit'],
    ];
    const snapshot = (): Promise<unknown> =>
      s.inShop(async (q) => [
        await q.rows('SELECT * FROM memberships ORDER BY id'),
        await q.rows('SELECT id, used_at, withdrawn_at FROM invites ORDER BY id'),
        await q.rows('SELECT credential_id FROM passkeys ORDER BY credential_id'),
        await q.rows('SELECT count(*) FROM audit_log'),
        await q.rows('SELECT user_id FROM sessions ORDER BY user_id'),
      ]);
    clock += 15 * 60 + 1;
    const before = await snapshot();
    for (const [method, path, body] of writes) expect([method, path, ...(await answer(call(admin, method, path, body)))]).toEqual([method, path, 401, 'confirm']);
    expect(await snapshot()).toEqual(before);
    expect((await call(second, 'GET', '/api/people')).status).toBe(200); // the list itself isn't sensitive
    // confirmed again (a new session, confirmed now): each goes through
    const fresh = await s.admin();
    for (const [method, path, body] of writes) expect([method, path, (await call(fresh, method, path, body)).status]).toEqual([method, path, method === 'POST' ? 201 : method === 'GET' ? 200 : 204]);
    // the confirmation is the session's own: the one confirmed 15 minutes and 1 second ago still isn't
    expect(await answer(call(admin, 'GET', '/api/audit'))).toEqual([401, 'confirm']);
    expect(await s.inShop((q) => q.rows('SELECT 1 FROM sessions WHERE token_hash = $1', [tokenHash(admin.split('=')[1] as string)]))).toHaveLength(1);
  });
});
