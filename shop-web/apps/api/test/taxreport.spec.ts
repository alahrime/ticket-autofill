// GET /api/reports/tax: which bills count, once each, what was taxed, and which may be one job billed twice; and
// the customer's address on a ticket and its bill (desk only, optional). Every name and number is made up.
import { normalPlate } from '@shop/invomax';
import { makeServer, type TestServer } from './helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;
let s: TestServer;
let a: string;
const CAR = { first: 'Jane', last: 'Testcase', phone: '555 010 0000', year: '2019', make: 'Cadillac', model: 'XT5', plate: 'tst-0001', mechanic: 'Al Fixit' };
const LINES = [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }]; // supplies 7.50, tax 6.45, total 163.95

function im(no: string, date: string, b: Partial<{ parts: number; labor: number; supplies: number; tax: number; plate: string; gone: string }> = {}): void {
  const v = { parts: 10000, labor: 5000, supplies: 750, tax: 645, plate: 'XKS-4827', gone: '', ...b };
  s.im
    .prepare(
      `INSERT INTO im_invoices (invoice_no, "date", "key", name, "first", "last", phone, plate, address, parts, labor,
         supplies, discount, deposit, tax, total, balance, tax_rate, hash, lines_hash, first_seen, updated_at, gone_at, plate_norm)
       VALUES (?, ?, '', 'DOE', 'JOHN', 'DOE', '', ?, '', ?, ?, ?, 0, 0, ?, ?, 0, 0.06, '', '', '', '', ?, ?)`,
    )
    .run(no, date, v.plate, v.parts, v.labor, v.supplies, v.tax, v.parts + v.labor + v.supplies + v.tax, v.gone, normalPlate(v.plate));
}
/** One of our bills, approved on `day` with number `no`. */
function ours(no: string, day: string, extra: J = {}): number {
  const t = s.store.create({ ...CAR, lines: LINES, ...extra });
  s.db.prepare("INSERT INTO own_bill_counter (id, next_no, confirmed_at, confirmed_by) VALUES (1, ?, '', '') ON CONFLICT (id) DO UPDATE SET next_no = excluded.next_no").run(Number(no));
  s.deps.ownBills.approve(t.id, t.version, 'admin#1', new Date(`${day}T10:00:00`));
  return t.id;
}
const report = async (from: string, to: string): Promise<J[]> => {
  const r: J = await s.call(`/api/reports/tax?from=${from}&to=${to}`, undefined, a);
  expect([r.status, r.body.error]).toEqual([200, undefined]);
  return r.body.bills;
};

beforeEach(async () => {
  s = await makeServer();
  a = await s.admin();
});
afterEach(() => s.close());

describe('the tax report', () => {
  it("lists InvoMax's bills and ours in the range, both end days in, oldest first; not one InvoMax no longer has", async () => {
    im('9000001', '2026-11-01');
    im('9000002', '2026-11-30');
    im('9000003', '2026-10-31');
    im('9000004', '2026-12-01');
    im('9000005', '2026-11-05', { gone: '2026-11-06' });
    const id = ours('9000010', '2026-11-15');
    const bills = await report('2026-11-01', '2026-11-30');
    expect(bills.map((b) => b.key)).toEqual(['im9000001', `t${id}`, 'im9000002']);
    expect(bills[1]).toEqual({
      key: `t${id}`, source: 'ours', invoice_no: '9000010', date: '2026-11-15', name: 'JANE TESTCASE',
      gross: 163.95, nontaxable: 50, taxable: 107.5, tax: 6.45, parts: 100, labor: 50, supplies: 7.5, maybe_same: [],
    });
  });

  it('keeps both bills when InvoMax reused a number of ours', async () => {
    im('9000010', '2026-11-15', { plate: 'QQQ-111' });
    const id = ours('9000010', '2026-11-15');
    expect((await report('2026-11-01', '2026-11-30')).map((b) => [b.key, b.maybe_same])).toEqual([['im9000010', []], [`t${id}`, []]]);
  });

  it('works the taxable part back from the tax when some parts were not taxed', async () => {
    im('9000001', '2026-11-04', { parts: 131594, labor: 65500, supplies: 2000, tax: 6396 });
    const [b] = await report('2026-11-01', '2026-11-30');
    expect([b.gross, b.taxable, b.nontaxable]).toEqual([2054.9, 1066, 924.94]);
  });

  it('flags an InvoMax bill for the same plate as ours within 7 days, even when ours is outside the range', async () => {
    im('9000001', '2026-12-01', { plate: 'TST 0001' });
    im('9000002', '2026-12-05', { plate: 'TST-0001' });
    ours('9000010', '2026-11-27');
    expect((await report('2026-12-01', '2026-12-31')).map((b) => [b.key, b.maybe_same])).toEqual([
      ['im9000001', [{ invoice_no: '9000010', date: '2026-11-27', gross: 163.95 }]],
      ['im9000002', []],
    ]);
  });

  it('counts a typed final, unless InvoMax has that bill', async () => {
    const typed = (no: string): void => {
      const t = s.store.create({ ...CAR, lines: LINES });
      s.db.prepare("UPDATE tickets SET status = 'filled', data = json_set(data, '$.updated', '2026-11-20T10:00:00') WHERE id = ?").run(t.id);
      s.db
        .prepare("INSERT INTO invoice_finals (ticket_id, invoice_no, source, linked_at, linked_by, parts, labor, supplies, tax, total) VALUES (?, ?, 'typed', '2026-11-21T09:00:00', 'admin#1', 10000, 5000, 750, 645, 16395)")
        .run(t.id, no);
    };
    im('9000001', '2026-11-20');
    typed('9000001');
    typed('9000002');
    expect((await report('2026-11-01', '2026-11-30')).map((b) => [b.source, b.invoice_no, b.gross])).toEqual([
      ['invomax', '9000001', 163.95],
      ['typed', '9000002', 163.95],
    ]);
  });

  it('needs two real days in order', async () => {
    for (const q of ['', '?from=2026-11-01', '?from=2026-11-31&to=2026-12-01', '?from=2026-12-01&to=2026-11-01'])
      expect([q, (await s.call(`/api/reports/tax${q}`, undefined, a)).status]).toEqual([q, 400]);
  });
});

describe("the customer's address", () => {
  const ADDRESS = { street: '1 test  st', city: 'testville', state: 'va', zip: '22000' };

  it('is optional, kept in capitals, changed and cleared by the desk, and never sent to a phone', async () => {
    const plain = (await s.call('/api/tickets', CAR, a)).body as J;
    expect(plain).not.toHaveProperty('street');
    const t = (await s.call('/api/tickets', { ...CAR, ...ADDRESS }, a)).body as J;
    expect(t).toMatchObject({ street: '1 TEST ST', city: 'TESTVILLE', state: 'VA', zip: '22000' });
    const m = await s.tech('Al Fixit');
    const seen = JSON.stringify((await s.call('/api/tickets', undefined, m)).body);
    expect(seen).toContain('TESTCASE');
    expect(seen).not.toContain('TESTVILLE');
    const cleared = (await s.call(`/api/tickets/${t.id}`, { version: t.version, street: '', city: '', state: '', zip: '' }, a)).body as J;
    expect([cleared.version, cleared.street]).toEqual([t.version + 1, undefined]);
    expect((await s.call('/api/tickets', { ...CAR, zip: '1'.repeat(11) }, a)).status).toBe(400);
  });

  it('goes on the bill when there is one; a bill without one says nothing', () => {
    ours('9000010', '2026-11-15', ADDRESS);
    ours('9000011', '2026-11-15');
    expect(s.deps.ownBills.latest('9000010')?.bill.customer.address).toEqual(['1 TEST ST', 'TESTVILLE, VA 22000']);
    expect(s.deps.ownBills.latest('9000011')?.bill.customer).not.toHaveProperty('address');
  });
});
