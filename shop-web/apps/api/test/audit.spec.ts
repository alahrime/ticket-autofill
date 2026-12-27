// The audit log over HTTP: every listed change writes exactly one entry, in the change's own transaction, with ids,
// numbers and field names only (never the customer's name, phone, plate, VIN or request, nor anyone's email); a change
// that fails writes none; GET /api/audit reads the shop's entries newest first, a page at a time, each actor by name.
// Made-up people and customers only.
import { Audit } from '../src/people/audit';
import { ADMIN, CAR, makeServer, type Reply, send, signInAs, type TestServer } from './helpers';

jest.setTimeout(60_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const VIN = '1MADEUP7XYZ000042';
const TICKET = { ...CAR, vin: VIN, mechanic: 'Al Fixit', lines: [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }] };
/** Customer data and emails that must never be in an entry (lower case). */
const NEVER = ['jane', 'testcase', 'john', '010 0000', '0100000', '010-0000', 'tst-0001', 'tst0001', VIN.toLowerCase(), 'brakes squeak', 'refund for', '@example.test', 'quiet please'];
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('made-up-logo')]);
const CSV = 'code,description,aliases,sided,part_price,labor_price\nP1,MADE-UP PART,,no,1,0\nP2,MADE-UP PART TWO,,no,2,0\n';

let s: TestServer;
let admin: string;
beforeEach(async () => {
  s = await makeServer();
  admin = await s.admin();
});
afterEach(() => s.close());

/** Any method; an object goes as JSON, bytes as `type`. */
function call(cookie: string, method: string, path: string, body?: unknown, type = 'application/json'): Promise<Reply> {
  const raw = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  return send(s.base, method, path, raw, { Cookie: cookie, ...(raw && { 'Content-Type': type, 'Content-Length': String(raw.length) }) });
}

/** call(), failing the test unless the reply is `status` -> its body. */
async function ok(cookie: string, method: string, path: string, body?: unknown, status = 200, type?: string): Promise<J> {
  const r = await call(cookie, method, path, body, type);
  if (r.status !== status) throw new Error(`${method} ${path}: ${r.status} ${r.text}`);
  return r.body;
}

/** Every entry the admin can read, newest first, page by page. */
async function everything(): Promise<J[]> {
  const out: J[] = [];
  for (let before: number | undefined; ; ) {
    const page = (await ok(admin, 'GET', `/api/audit?limit=200${before ? `&before=${before}` : ''}`)).entries as J[];
    out.push(...page);
    if (page.length < 200) return out;
    before = page[page.length - 1].id;
  }
}

/** `act`, then the entries it wrote: exactly `expected` ([action, target]), none holding customer data or an email. */
async function writes(expected: Array<[string, string]>, act: () => Promise<unknown>, actor = ADMIN): Promise<J[]> {
  const seen = new Set((await everything()).map((e) => e.id));
  await act();
  const fresh = (await everything()).filter((e) => !seen.has(e.id)).reverse(); // oldest first
  expect(fresh.map((e) => [e.action, e.target])).toEqual(expected);
  for (const e of fresh) {
    const text = JSON.stringify(e).toLowerCase();
    expect([e.action, NEVER.filter((n) => text.includes(n))]).toEqual([e.action, []]);
    expect([e.action, e.actor]).toEqual([e.action, actor]);
  }
  return fresh;
}

const ticket = (id: number): Promise<J> => ok(admin, 'GET', `/api/tickets/${id}`);

describe('the audit log', () => {
  it('every listed change writes one entry, with no customer data', async () => {
    // people
    let invite: J;
    const [made] = await writes([['invite.create', expect.stringMatching(/^invite#\d+$/)]], async () => {
      invite = await ok(admin, 'POST', '/api/people/invites', { email: 'ada@example.test', role: 'admin' }, 201);
    });
    expect(made).toMatchObject({ target: `invite#${invite.id}`, detail: { role: 'admin' }, ip: expect.any(String), at: expect.any(String) });
    await writes([['invite.withdraw', `invite#${invite.id}`]], () => ok(admin, 'DELETE', `/api/people/invites/${invite.id}`, undefined, 204));

    // tickets and deposits
    let t: J;
    await writes([['ticket.create', expect.stringMatching(/^ticket#\d+$/)]], async () => {
      t = await ok(admin, 'POST', '/api/tickets', TICKET);
    });
    const at = `ticket#${t.id}`;
    const [changed] = await writes([['ticket.change', at]], async () => {
      t = await ok(admin, 'POST', `/api/tickets/${t.id}`, { version: t.version, phone: '555 010 0001', notes: 'quiet please' });
    });
    expect(changed.detail).toEqual({ fields: 'notes,phone' });
    await writes([['deposit.add', at]], async () => {
      t = await ok(admin, 'POST', `/api/tickets/${t.id}`, { version: t.version, deposits: [{ amount: 20, method: 'cash' }] });
    });
    await writes([['deposit.change', at]], async () => {
      t = await ok(admin, 'POST', `/api/tickets/${t.id}`, { version: t.version, deposits: [{ ...t.deposits[0], amount: 25 }] });
    });
    const [moved] = await writes([['ticket.change', at]], async () => {
      t = await ok(admin, 'POST', `/api/tickets/${t.id}/move`, { version: t.version, to: 'approved' });
    });
    expect(moved.detail).toEqual({ fields: 'status' });
    // a technician's check-in is theirs
    const bo = await s.tech('Bo Wrench');
    await writes([['ticket.create', expect.stringMatching(/^ticket#\d+$/)]], () => ok(bo, 'POST', '/api/tickets', CAR), 'Bo Wrench');

    // bills: the target is the invoice number
    await ok(admin, 'POST', '/api/own-bills/first-number', { invoice_no: '9000010' }, 204);
    let bill: J;
    await writes([['bill.approve', 'bill#9000010']], async () => {
      bill = await ok(admin, 'POST', `/api/tickets/${t.id}/bill`, { version: t.version }, 201);
    });
    expect(bill.invoice_no).toBe('9000010');
    const [fixed] = await writes([['bill.fix', 'bill#9000010']], async () =>
      ok(admin, 'POST', '/api/own-bills/9000010/fix', { version: (await ticket(t.id)).version, fields: { first: 'john' } }),
    );
    expect(fixed.detail).toEqual({ ticket: t.id, revision: 2 });
    await writes([['bill.delete', 'bill#9000010']], async () =>
      ok(admin, 'DELETE', '/api/own-bills/9000010', { version: (await ticket(t.id)).version, reason: 'refund for jane testcase' }),
    );
    await writes([['ticket.delete', at]], async () => ok(admin, 'POST', `/api/tickets/${t.id}/delete`, { version: (await ticket(t.id)).version }));
    await writes([['ticket.restore', at]], async () => ok(admin, 'POST', `/api/tickets/${t.id}/restore`, { version: (await ticket(t.id)).version }));

    // settings, the logo and the parts list
    const settings = await ok(admin, 'GET', '/api/settings');
    const edit = { ...settings, phone: '(555)010-0042', hours: 'MON-FRI 8-5' };
    for (const k of ['rule', 'firstInvoiceNo', 'hasLogo']) delete edit[k];
    const [set] = await writes([['settings.change', 'settings']], () => ok(admin, 'PUT', '/api/settings', edit));
    expect(set.detail).toEqual({ keys: 'hours,phone' });
    const [logo] = await writes([['logo.change', 'logo']], () => ok(admin, 'PUT', '/api/settings/logo', PNG, 204, 'image/png'));
    expect(logo.detail).toEqual({ bytes: PNG.length });
    const [gone] = await writes([['logo.change', 'logo']], () => ok(admin, 'DELETE', '/api/settings/logo', undefined, 204));
    expect(gone.detail).toEqual({ bytes: 0 });
    const [parts] = await writes([['catalog.upload', 'catalog']], () => ok(admin, 'PUT', '/api/catalog/csv', CSV, 200, 'text/csv'));
    expect(parts.detail).toEqual({ count: 2 });

    // members: a role change, a passkey reset, a removal
    const al = `membership#${s.ids['Al Fixit']}`;
    const [role] = await writes([['member.role', al]], () => ok(admin, 'PUT', `/api/people/${s.ids['Al Fixit']}/role`, { role: 'admin' }, 204));
    expect(role.detail).toEqual({ role: 'admin' });
    await signInAs(s, 'shop-1', 'admin', 'Al Fixit'); // a passkey to reset
    const [reset] = await writes([['passkey.reset', al]], () => ok(admin, 'DELETE', `/api/people/${s.ids['Al Fixit']}/passkeys`, undefined, 204));
    expect(reset.detail).toEqual({ count: 1 });
    await writes([['member.remove', al]], () => ok(admin, 'DELETE', `/api/people/${s.ids['Al Fixit']}`, undefined, 204));
  });

  it('a failed change writes no entry', async () => {
    const t = await ok(admin, 'POST', '/api/tickets', TICKET);
    await ok(admin, 'POST', `/api/tickets/${t.id}`, { version: t.version, notes: 'first' });
    // a save from an older version: 409, no ticket.change
    await writes([], async () => {
      const r = await call(admin, 'POST', `/api/tickets/${t.id}`, { version: t.version, notes: 'second' });
      expect(r.status).toBe(409);
    });
    // a bad field: 400
    await writes([], async () => expect((await call(admin, 'POST', `/api/tickets/${t.id}`, { version: t.version + 1, year: 'soon' })).status).toBe(400));
    // settings saved from an older version: 409 (the transaction rolls back)
    const settings = await ok(admin, 'GET', '/api/settings');
    for (const k of ['rule', 'firstInvoiceNo', 'hasLogo']) delete settings[k];
    await ok(admin, 'PUT', '/api/settings', { ...settings, phone: '(555)010-0042' });
    await writes([], async () => expect((await call(admin, 'PUT', '/api/settings', { ...settings, phone: '(555)010-0043' })).status).toBe(409));
    // a bad parts list: 400, the old one kept
    await writes([], async () => expect((await call(admin, 'PUT', '/api/catalog/csv', 'nonsense', 'text/csv')).status).toBe(400));
    // removing the last admin: 400
    await writes([], async () => expect((await call(admin, 'DELETE', `/api/people/${s.ids[ADMIN]}`)).status).toBe(400));
  });

  it('reads the shop’s entries newest first, a page at a time', async () => {
    await s.inShop(async (q) => {
      const audit = new Audit();
      await audit.write(q, { actor: 'cli', action: 'invite.create', target: 'invite#1', detail: { role: 'admin' } });
      const bo = await q.one<{ person_id: number }>('SELECT person_id FROM memberships WHERE id = $1', [s.ids['Bo Wrench']]);
      for (let i = 0; i < 60; i++) await audit.write(q, { actor: `person#${bo?.person_id}`, action: 'signout', target: `membership#${s.ids['Bo Wrench']}` });
    });
    const first = (await ok(admin, 'GET', '/api/audit')).entries as J[];
    expect(first).toHaveLength(50); // 50 a page
    expect(first.map((e) => e.id)).toEqual([...first.map((e) => e.id)].sort((a, b) => b - a));
    expect(first[0]).toEqual({ id: expect.any(Number), at: expect.any(String), actor: 'Bo Wrench', action: 'signout', target: `membership#${s.ids['Bo Wrench']}`, ip: '', detail: {} });
    const older = (await ok(admin, 'GET', `/api/audit?before=${first[49].id}`)).entries as J[];
    expect(older.map((e) => e.actor)).toEqual([...Array(10).fill('Bo Wrench'), 'cli']);
    expect((await ok(admin, 'GET', '/api/audit?limit=3')).entries).toEqual(first.slice(0, 3));
    for (const bad of ['limit=0', 'limit=201', 'limit=x', 'before=0', 'before=-1'])
      expect([bad, (await call(admin, 'GET', `/api/audit?${bad}`)).status]).toEqual([bad, 400]);
    expect((await call(await s.tech('Al Fixit'), 'GET', '/api/audit')).status).toBe(403);
  });
});
