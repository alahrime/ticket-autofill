// The shop's members as the desk lists them (test_shop.py's users and names cases, now memberships: people join by
// invite and sign in with Google, so no password or PIN is set here).
import type { AddressInfo } from 'node:net';
import express from 'express';
import { move } from '@shop/domain';
import { errorHandler } from '../src/app';
import { shopRoute } from '../src/http/shop-route';
import type { Q } from '../src/pg/db';
import { listen } from '../src/server';
import { ADMIN, CAR, makeServer, send, signInAs, type TestServer } from './helpers';

jest.setTimeout(60_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any; // a reply's JSON, as loosely as the Python test reads it

let s: TestServer;
beforeEach(async () => {
  s = await makeServer();
});
afterEach(() => s.close());

/** -> [status, JSON], as test_shop.py's call(). */
async function call(path: string, data?: unknown, cookie?: string): Promise<[number, J]> {
  const r = await s.call(path, data, cookie);
  return [r.status, r.body];
}

const invite = (q: Q) => s.deps.invites.create(q, 'cy@example.test', 'admin', null);
const invited = async (): Promise<string[]> => (await s.inShop((q) => s.deps.invites.live(q))).map((i) => i.email);

describe('users', () => {
  it('the users list and the technicians come from the memberships', async () => {
    const a = await s.admin();
    let [code, r] = await call('/api/users', undefined, a);
    expect(code).toBe(200);
    expect(r.users.map((u: J) => [u.id, u.name, u.role, u.active])).toEqual([
      [s.ids[ADMIN], ADMIN, 'admin', true],
      [s.ids['Al Fixit'], 'Al Fixit', 'mechanic', true],
      [s.ids['Bo Wrench'], 'Bo Wrench', 'mechanic', true],
    ]);
    for (const u of r.users) expect(Object.keys(u).sort()).toEqual(['active', 'created', 'id', 'name', 'role']); // no emails
    expect((await call('/api/mechanics', undefined, a))[1]).toEqual({ mechanics: ['Al Fixit', 'Bo Wrench'] });
    await signInAs(s, 'shop-1', 'mechanic', 'Cy Newhire');
    await s.inShop((q) => s.deps.memberships.remove(q, s.ids['Al Fixit'] as number));
    [code, r] = await call('/api/users', undefined, a);
    expect(r.users.find((u: J) => u.name === 'Al Fixit').active).toBe(false);
    expect((await call('/api/mechanics', undefined, a))[1]).toEqual({ mechanics: ['Bo Wrench', 'Cy Newhire'] });
  });

  it('owners match exactly', async () => {
    const a = await s.admin();
    const st = await s.tickets.create(CAR); // a ticket naming Al in other letters: not Al's
    move(st, 'working', 'AL FIXIT');
    await s.tickets.save(st, 1);
    const al = await s.tech('Al Fixit');
    expect((await call(`/api/tickets/${st.id}`, undefined, al))[0]).toBe(404);
    expect((await call(`/api/tickets/${st.id}`, { version: 2, notes: 'x' }, al))[0]).toBe(404);
    const [, t] = await call('/api/tickets', CAR, a);
    const strauss = await signInAs(s, 'shop-1', 'mechanic', 'Strauss');
    const [code, moved] = await call(`/api/tickets/${t.id}/move`, { version: 1, to: 'working' }, strauss);
    expect([code, moved.mechanic]).toEqual([200, 'Strauss']);
  });

  it('users routes are admin only; the old account writes are gone', async () => {
    const al = await s.tech('Al Fixit');
    const no = [403, { error: 'not allowed' }];
    expect(await call('/api/users', undefined, al)).toEqual(no);
    expect(await call('/api/mechanics', undefined, al)).toEqual(no);
    expect(await call('/api/users', undefined)).toEqual([401, { error: 'sign in' }]);
    const a = await s.admin();
    expect((await call('/api/users', { name: 'Cy Newhire', role: 'mechanic', secret: '11223344' }, a))[0]).toBe(404);
    expect((await call(`/api/users/${s.ids['Al Fixit']}`, { active: false }, a))[0]).toBe(404);
  });

  it('a session from shop A never reads users of shop B', async () => {
    await s.pgDb.shop('shop-b');
    await signInAs(s, 'shop-b', 'admin', 'Bea Elsewhere');
    await signInAs(s, 'shop-b', 'mechanic', 'Cy Elsewhere');
    const a = await s.admin();
    const [code, r] = await call('/api/users', undefined, a);
    expect(code).toBe(200);
    expect(r.users.map((u: J) => [u.id, u.name])).toEqual([
      [s.ids[ADMIN], ADMIN],
      [s.ids['Al Fixit'], 'Al Fixit'],
      [s.ids['Bo Wrench'], 'Bo Wrench'],
    ]);
    expect((await call('/api/mechanics', undefined, a))[1]).toEqual({ mechanics: ['Al Fixit', 'Bo Wrench'] });
  });

  it('a route that throws after a write keeps nothing', async () => {
    // a test-only app: routes through shopRoute that invite someone, then fail (one after queueing its reply, one at COMMIT)
    const app = express();
    app.locals['deps'] = s.deps;
    app.post(
      '/boom-throws',
      shopRoute('admin', async ({ q }) => {
        await invite(q);
        throw new TypeError('after the write');
      }),
    );
    app.post(
      '/boom-replied',
      shopRoute('admin', async ({ q }, _req, res) => {
        await invite(q);
        res.setHeader('X-Made', 'yes');
        res.status(201).json({ made: true }); // queued, never sent: the transaction fails below
        throw new RangeError('after the reply');
      }),
    );
    app.post(
      '/boom-commit',
      shopRoute('admin', async ({ q }, _req, res) => {
        await invite(q);
        await q.run('SELECT 1 / 0').catch(() => undefined); // swallowed: COMMIT turns into ROLLBACK
        res.json({ made: true });
      }),
    );
    app.post(
      '/made',
      shopRoute('admin', async ({ q }, _req, res) => {
        res.json(await invite(q));
      }),
    );
    app.use(errorHandler(s.config));
    const server = await listen(app, { host: '127.0.0.1', port: 0 });
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const a = await s.admin();
      for (const path of ['/boom-throws', '/boom-replied', '/boom-commit']) {
        const r = await send(base, 'POST', path, undefined, { Cookie: a });
        expect([path, r.status, r.body, r.headers['x-made']]).toEqual([path, 500, { error: 'server error' }, undefined]);
        expect(await invited()).toEqual([]);
      }
      // the same work without the throw: replied after COMMIT, and kept
      const made = await send(base, 'POST', '/made', undefined, { Cookie: a });
      expect([made.status, (made.body as J).email]).toEqual([200, 'cy@example.test']);
      expect(await invited()).toEqual(['cy@example.test']);
    } finally {
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
    }
  });
});
