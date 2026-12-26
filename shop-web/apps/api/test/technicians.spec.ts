// Names-only technicians (the shop settings' `technicianNames`): on the desk's list after the accounts, once each,
// and accepted as a ticket's technician; they still can't sign in. Made-up names only.
import { CAR, makeServer, type TestServer } from './helpers';

jest.setTimeout(60_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

let s: TestServer;
beforeEach(async () => {
  s = await makeServer();
});
afterEach(() => s.close());

/** The shop's names-only technicians, as the owner sets them. */
const names = (technicianNames: string[]): Promise<unknown> =>
  s.inShop((q) => s.deps.settings.setOwnerFields(q, { technicianNames }, '2026-12-24T10:00:00'));

async function call(path: string, data?: unknown, cookie?: string): Promise<[number, J]> {
  const r = await s.call(path, data, cookie);
  return [r.status, r.body];
}

describe('names-only technicians', () => {
  it('GET /api/mechanics: the accounts, then the settings names no account has (case and spaces ignored)', async () => {
    const a = await s.admin();
    expect((await call('/api/mechanics', undefined, a))[1]).toEqual({ mechanics: ['Al Fixit', 'Bo Wrench'] });
    await names(['TEST TECH ONE', 'al  FIXIT', 'TEST TECH TWO']);
    expect((await call('/api/mechanics', undefined, a))[1]).toEqual({
      mechanics: ['Al Fixit', 'Bo Wrench', 'TEST TECH ONE', 'TEST TECH TWO'],
    });
  });

  it('a ticket takes one as its technician, on create, edit and accept; an unknown name is still refused', async () => {
    await names(['TEST TECH ONE']);
    const a = await s.admin();
    let [code, t] = await call('/api/tickets', { ...CAR, mechanic: 'test tech one' }, a);
    expect([code, t.mechanic]).toEqual([200, 'TEST TECH ONE']); // in the settings' spelling
    [code, t] = await call(`/api/tickets/${t.id}`, { version: t.version, mechanic: 'Bo Wrench' }, a);
    expect([code, t.mechanic]).toEqual([200, 'Bo Wrench']);
    [code, t] = await call(`/api/tickets/${t.id}`, { version: t.version, mechanic: 'TEST TECH ONE' }, a);
    expect([code, t.mechanic]).toEqual([200, 'TEST TECH ONE']);

    const [, w] = await call('/api/tickets', { ...CAR }, a);
    const [moved, m] = await call(`/api/tickets/${w.id}/move`, { version: w.version, to: 'working', mechanic: 'TEST TECH ONE' }, a);
    expect([moved, m.status, m.mechanic]).toEqual([200, 'working', 'TEST TECH ONE']);

    const [bad, r] = await call(`/api/tickets/${t.id}`, { version: t.version, mechanic: 'TEST TECH NINE' }, a);
    expect([bad, r.errors]).toEqual([400, { mechanic: 'pick a technician from the list' }]);
  });

  it('is not an account: not in the users list, and cannot sign in', async () => {
    await names(['TEST TECH ONE']);
    const a = await s.admin();
    const [, u] = await call('/api/users', undefined, a);
    expect(u.users.map((x: J) => x.name)).not.toContain('TEST TECH ONE');
    const r = await s.call('/login/tech', { name: 'TEST TECH ONE', secret: '123456' });
    expect(r.status).not.toBe(303);
  });
});
