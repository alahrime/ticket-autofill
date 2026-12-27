// Ports the pages cases of tests/test_shop.py (the kiosk parts left out: the check-in iPad is retired, see 'checkin
// is gone'). Signing in is Continue with Google: signin.spec.ts.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../src/config';
import { SettingsStore } from '../src/settings/store';
import { ADMIN, CAR, makeServer, type TestServer } from './helpers';

jest.setTimeout(30_000);

let s: TestServer;
afterEach(() => s.close());

describe('pages and sign-in', () => {
  beforeEach(async () => {
    s = await makeServer();
  });

  it('pages', async () => {
    const signIn = (await s.call('/')).text; // the sign-in screen
    for (const p of ['/admin', '/tech']) expect((await s.call(p)).text).toBe(signIn); // signed out: the same screen
    let r = await s.call('/desk');
    expect([r.status, r.headers.location]).toEqual([302, '/admin']);
    expect((await s.call('/api/tickets')).status).toBe(401);
    expect((await s.call('/api/tickets', CAR)).status).toBe(401);
    expect((await s.call('/api/tickets/1/move', { version: 1, to: 'working' })).status).toBe(401);
    expect(await s.call('/api/me', undefined, 'myopic=' + 'x'.repeat(43))).toMatchObject({
      status: 401,
      body: { error: 'sign in' },
    }); // made-up token
    expect(await s.call('/nowhere')).toMatchObject({ status: 404, body: { error: 'not found' } });
    const a = await s.admin();
    const m = await s.tech('Al Fixit');
    rmSync(s.config.web, { recursive: true });
    expect((await s.call('/admin', undefined, a)).text).toContain("isn't built yet");
    mkdirSync(s.config.web);
    for (const name of ['admin', 'tech']) writeFileSync(join(s.config.web, `${name}.html`), `<p>${name} page</p>`);
    for (const [c, mine] of [
      [a, '/admin'],
      [m, '/tech'],
    ] as const) {
      for (const p of ['/admin', '/tech']) {
        r = await s.call(p, undefined, c); // each page only to its role, read fresh
        expect(r.text === `<p>${p.slice(1)} page</p>`).toBe(p === mine);
      }
    }
    writeFileSync(join(s.config.web, 'tech.html'), '<p>edited</p>');
    expect((await s.call('/tech', undefined, m)).text).toBe('<p>edited</p>');
    const shop = { slug: 'shop-1', name: 'Shop shop-1' }; // no settings row yet: the shop's own name
    expect((await s.call('/api/me', undefined, m)).body).toEqual({
      role: 'mechanic',
      name: 'Al Fixit',
      id: s.ids['Al Fixit'],
      shop,
    });
    expect((await s.call('/api/me', undefined, a)).body).toEqual({ role: 'admin', name: ADMIN, id: s.ids[ADMIN], shop });
    expect(loadConfig({}).host).toBe('127.0.0.1'); // everything comes in through the tunnel
  });

  it('/api/me names the shop: the settings name, else the shop\'s own name when that is blank', async () => {
    const a = await s.admin();
    const m = await s.tech('Al Fixit');
    const shopOf = async (c: string): Promise<unknown> => ((await s.call('/api/me', undefined, c)).body as { shop?: unknown }).shop;
    const at = '2026-12-25T10:00:00';
    await s.inShop((q) => new SettingsStore().setOwnerFields(q, { name: 'MADEUP MOTORS' }, at));
    for (const c of [a, m]) expect(await shopOf(c)).toEqual({ slug: 'shop-1', name: 'MADEUP MOTORS' });
    await s.inShop((q) => new SettingsStore().setOwnerFields(q, { name: '' }, at));
    for (const c of [a, m]) expect(await shopOf(c)).toEqual({ slug: 'shop-1', name: 'Shop shop-1' });
  });

  it('checkin is gone', async () => {
    const r = await s.call('/checkin');
    expect([r.status, r.headers.location]).toEqual([303, '/']);
    const a = await s.admin();
    expect((await s.call('/checkin', undefined, a)).headers.location).toBe('/'); // signed in too
    // web/checkin.html is gone and was never served by its file name (nor by shop.py): still nothing there
    for (const p of ['/checkin.html', '/web/checkin.html']) expect((await s.call(p)).status).toBe(404);
    expect((await s.call('/api/kiosk', {}, a)).status).toBe(404);
    expect((await s.call('/api/kiosk/revoke', {}, a)).status).toBe(404);
    expect((await s.call('/api/me', undefined, a)).status).toBe(200); // nothing signed this admin out
    expect((await s.call('/')).text).not.toContain('/checkin');
  });

  it('logout', async () => {
    for (const c of [await s.tech('Bo Wrench'), await s.admin()]) {
      const r = await s.call('/logout', '', c);
      expect([r.status, r.headers.location]).toEqual([303, '/']);
      expect(r.headers['set-cookie']?.[0]).toBe('myopic=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
      expect((await s.call('/api/me', undefined, c)).status).toBe(401);
    }
    const r = await s.call('/logout', '');
    expect([r.status, r.headers.location]).toEqual([303, '/']);
  });
});
