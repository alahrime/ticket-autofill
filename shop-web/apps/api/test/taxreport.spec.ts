// GET /api/reports/tax: which bills count, once each, what was taxed, and which may be one job billed twice; and
// the customer's address on a ticket and its bill (desk only, optional). Every name and number is made up.
import { seedLegacy } from '@shop/pg-testing';
import { makeServer, type TestServer } from './helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;
let s: TestServer;
let a: string;
const CAR = { first: 'Jane', last: 'Testcase', phone: '555 010 0000', year: '2019', make: 'Cadillac', model: 'XT5', plate: 'tst-0001', mechanic: 'Al Fixit' };
const LINES = [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }]; // supplies 7.50, tax 6.45, total 163.95

const SHOP = "current_setting('app.shop_id')::int";

/** One of shop-1's old bills, JOHN DOE's, taxed at 6%. */
function im(no: string, date: string, b: Partial<{ parts: number; labor: number; supplies: number; tax: number; plate: string; gone: string }> = {}): Promise<void> {
  const v = { parts: 10000, labor: 5000, supplies: 750, tax: 645, plate: 'XKS-4827', gone: '', ...b };
  return seedLegacy(s.pg, s.shopId, [
    {
      no, date, name: 'DOE', first: 'JOHN', last: 'DOE', phone: '', plate: v.plate, vehicle: '', lines: [],
      parts: v.parts, labor: v.labor, supplies: v.supplies, tax: v.tax, total: v.parts + v.labor + v.supplies + v.tax,
      tax_rate: 0.06, gone_at: v.gone,
    },
  ]);
}
/** One of our bills, approved on `day` with number `no`. */
async function ours(no: string, day: string, extra: J = {}): Promise<number> {
  const t = await s.tickets.create({ ...CAR, lines: LINES, ...extra });
  await s.inShop(async (q) => {
    await q.run(
      `INSERT INTO own_bill_counter (shop_id, next_no, confirmed_at, confirmed_by) VALUES (${SHOP}, $1, '', '')
       ON CONFLICT (shop_id) DO UPDATE SET next_no = excluded.next_no`,
      [Number(no)],
    );
    await s.deps.ownBills.approve(q, t.id, t.version, 'admin#1', new Date(`${day}T10:00:00`));
  });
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
    await im('9000001', '2026-11-01');
    await im('9000002', '2026-11-30');
    await im('9000003', '2026-10-31');
    await im('9000004', '2026-12-01');
    await im('9000005', '2026-11-05', { gone: '2026-11-06' });
    const id = await ours('9000010', '2026-11-15');
    const bills = await report('2026-11-01', '2026-11-30');
    expect(bills.map((b) => b.key)).toEqual(['im9000001', `t${id}`, 'im9000002']);
    expect(bills[1]).toEqual({
      key: `t${id}`, source: 'ours', invoice_no: '9000010', date: '2026-11-15', name: 'JANE TESTCASE',
      gross: 163.95, nontaxable: 50, taxable: 107.5, tax: 6.45, parts: 100, labor: 50, supplies: 7.5, maybe_same: [],
    });
  });

  it('keeps both bills when InvoMax reused a number of ours', async () => {
    await im('9000010', '2026-11-15', { plate: 'QQQ-111' });
    const id = await ours('9000010', '2026-11-15');
    expect((await report('2026-11-01', '2026-11-30')).map((b) => [b.key, b.maybe_same])).toEqual([['im9000010', []], [`t${id}`, []]]);
  });

  it('works the taxable part back from the tax when some parts were not taxed', async () => {
    await im('9000001', '2026-11-04', { parts: 131594, labor: 65500, supplies: 2000, tax: 6396 });
    const [b] = await report('2026-11-01', '2026-11-30');
    expect([b.gross, b.taxable, b.nontaxable]).toEqual([2054.9, 1066, 924.94]);
  });

  it('flags an InvoMax bill for the same plate as ours within 7 days, even when ours is outside the range', async () => {
    await im('9000001', '2026-12-01', { plate: 'TST 0001' });
    await im('9000002', '2026-12-05', { plate: 'TST-0001' });
    await ours('9000010', '2026-11-27');
    expect((await report('2026-12-01', '2026-12-31')).map((b) => [b.key, b.maybe_same])).toEqual([
      ['im9000001', [{ invoice_no: '9000010', date: '2026-11-27', gross: 163.95 }]],
      ['im9000002', []],
    ]);
  });

  it('counts a typed final, unless InvoMax has that bill', async () => {
    const typed = async (no: string): Promise<void> => {
      const t = await s.tickets.create({ ...CAR, lines: LINES });
      await s.inShop(async (q) => {
        await q.run(
          `UPDATE tickets SET status = 'filled', updated = '2026-11-20T10:00:00',
             data = jsonb_set(data, '{updated}', '"2026-11-20T10:00:00"') WHERE id = $1`,
          [t.id],
        );
        await q.run(
          `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by, parts, labor, supplies, tax, total)
           VALUES (${SHOP}, $1, $2, 'typed', '2026-11-21T09:00:00', 'admin#1', 10000, 5000, 750, 645, 16395)`,
          [t.id, no],
        );
      });
    };
    await im('9000001', '2026-11-20');
    await typed('9000001');
    await typed('9000002');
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

describe('the tax report across shops and dates', () => {
  /** One of shop `shop`'s old bills ($163.95 at 6%). */
  const oldBill = (shop: number, no: string, date: string, plate: string, first = 'JOHN', last = 'DOE'): Promise<void> =>
    seedLegacy(s.pg, shop, [
      { no, date, name: last, first, last, phone: '', plate, vehicle: '', lines: [], parts: 10000, labor: 5000, supplies: 750, tax: 645, total: 16395, tax_rate: 0.06, gone_at: '' },
    ]);
  /** One of shop `shop`'s own bills: number `no`, approved on `day`, for `car`. */
  async function ownBill(shop: number, no: string, day: string, car: J): Promise<number> {
    return s.pg.withShop(shop, async (q) => {
      const t = await s.store.create(q, { ...car, lines: LINES });
      await q.run(
        `INSERT INTO own_bill_counter (shop_id, next_no, confirmed_at, confirmed_by) VALUES (${SHOP}, $1, '', '')
         ON CONFLICT (shop_id) DO UPDATE SET next_no = excluded.next_no`,
        [Number(no)],
      );
      await s.deps.ownBills.approve(q, t.id, t.version, 'admin#1', new Date(`${day}T10:00:00`));
      return t.id;
    });
  }
  /** A v1 typed final of shop `shop`, number `no`, its ticket filled on `day`, for `car`. */
  async function typedFinal(shop: number, no: string, day: string, car: J): Promise<number> {
    return s.pg.withShop(shop, async (q) => {
      const t = await s.store.create(q, { ...car, lines: LINES });
      await q.run(
        `UPDATE tickets SET status = 'filled', updated = $2, data = jsonb_set(data, '{updated}', to_jsonb($2::text)) WHERE id = $1`,
        [t.id, `${day}T10:00:00`],
      );
      await q.run(
        `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by, parts, labor, supplies, tax, total)
         VALUES (${SHOP}, $1, $2, 'typed', $3, 'admin#1', 10000, 5000, 750, 645, 16395)`,
        [t.id, no, `${day}T11:00:00`],
      );
      return t.id;
    });
  }

  it("shop B's tax report has none of shop A's bills and flags duplicates within the shop only", async () => {
    const shopB = await s.pgDb.shop('shop-b');
    const B_CAR = { ...CAR, first: 'Quentin', last: 'Xylophone', phone: '555 013 7777', plate: 'zqx-9071' };
    // shop A: an old bill (plate XKS-4827), one of ours (TST-0001) and a typed final, all in November
    await oldBill(s.shopId, '9000001', '2026-11-10', 'XKS-4827');
    const aOurs = await ownBill(s.shopId, '9000010', '2026-11-12', CAR);
    const aTyped = await typedFinal(s.shopId, '6600001', '2026-11-14', CAR); // B's old bill's number
    // shop B, the same days: an old bill for A's bill's plate, ours for A's old bill's plate (2 days on), and a
    // typed final numbered as A's old bill, which B's old bills don't have
    await oldBill(shopB, '6600001', '2026-11-11', 'TST-0001', 'QUENTIN', 'XYLOPHONE');
    const bOurs = await ownBill(shopB, '7300100', '2026-11-12', { ...B_CAR, plate: 'xks-4827' });
    const bTyped = await typedFinal(shopB, '9000001', '2026-11-13', B_CAR);
    await s.pg.withShop(shopB, (q) => s.accounts.add(q, 'Quillon Bexley', 'admin', 'made-up-pass-b'));
    const b = `sid=${await s.accounts.login(shopB, 'Quillon Bexley', 'made-up-pass-b', 'admin', '127.0.0.1')}`;
    const of = async (cookie: string): Promise<J[]> => {
      const r: J = await s.call('/api/reports/tax?from=2026-11-01&to=2026-11-30', undefined, cookie);
      expect([r.status, r.body.error]).toEqual([200, undefined]);
      return r.body.bills.map((x: J) => [x.key, x.source, x.invoice_no, x.date, x.name, x.maybe_same]);
    };
    expect(await of(b)).toEqual([
      ['im6600001', 'invomax', '6600001', '2026-11-11', 'QUENTIN XYLOPHONE', []], // A's bill for this plate is A's
      [`t${bOurs}`, 'ours', '7300100', '2026-11-12', 'QUENTIN XYLOPHONE', []],
      [`t${bTyped}`, 'typed', '9000001', '2026-11-13', 'QUENTIN XYLOPHONE', []], // A's old 9000001 doesn't hide it
    ]);
    expect(await of(a)).toEqual([
      ['im9000001', 'invomax', '9000001', '2026-11-10', 'JOHN DOE', []], // B's bill for this plate is B's
      [`t${aOurs}`, 'ours', '9000010', '2026-11-12', 'JANE TESTCASE', []],
      [`t${aTyped}`, 'typed', '6600001', '2026-11-14', 'JANE TESTCASE', []], // B's old 6600001 doesn't hide it
    ]);
    // the same plates in one shop do pair: the flag is the shop's own
    await oldBill(shopB, '6600002', '2026-11-15', 'XKS-4827', 'QUENTIN', 'XYLOPHONE');
    expect((await of(b)).find((x) => x[0] === 'im6600002')?.[5]).toEqual([{ invoice_no: '7300100', date: '2026-11-12', gross: 163.95 }]);
    expect((await of(a)).every((x) => x[5].length === 0)).toBe(true);
  });

  it('tax report dates: from after to, half years and non-dates are 400; edge days are included; two months count each bill once', async () => {
    await im('9000001', '2026-10-15');
    await im('9000002', '2026-10-31');
    await im('9000003', '2026-11-01');
    await im('9000004', '2026-11-15');
    await im('9000005', '2026-10-14'); // a day before From
    await im('9000006', '2026-11-16'); // a day after To
    const id = await ours('9000010', '2026-10-31');
    const bad = [
      'from=2026-11-15&to=2026-10-15', // From after To
      'from=202-10-15&to=2026-11-15', // half-typed years
      'from=2026-10-15&to=20261-11-15',
      'from=2026-10-15&to=2026',
      'from=0002-10-15&to=2026-11-15', // a year half typed in a date input
      'from=0020-10-15&to=2026-11-15',
      'from=0202-10-15&to=2026-11-15',
      'from=2026-10-15&to=0202-11-15', // From after To as well
      'from=today&to=2026-11-15', // not dates
      'from=2026-10-15&to=2026-11-31',
      'from=2026-02-29&to=2026-03-01',
      'from=2026-10-15&to=2026-13-01',
      'from=0000-01-01&to=2026-11-15',
    ];
    for (const q of bad) {
      const r: J = await s.call(`/api/reports/tax?${q}`, undefined, a);
      expect([q, r.status, r.body.bills]).toEqual([q, 400, undefined]);
    }
    const bills = await report('2026-10-15', '2026-11-15');
    expect(bills.map((b) => b.key)).toEqual(['im9000001', 'im9000002', `t${id}`, 'im9000003', 'im9000004']);
    expect(new Set(bills.map((b) => b.key)).size).toBe(bills.length);
    // one day: From = To, its bills only
    expect((await report('2026-10-31', '2026-10-31')).map((b) => b.key)).toEqual(['im9000002', `t${id}`]);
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

  it('goes on the bill when there is one; a bill without one says nothing', async () => {
    await ours('9000010', '2026-11-15', ADDRESS);
    await ours('9000011', '2026-11-15');
    const latest = (no: string) => s.inShop((q) => s.deps.ownBills.latest(q, no));
    expect((await latest('9000010'))?.bill.customer.address).toEqual(['1 TEST ST', 'TESTVILLE, VA 22000']);
    expect((await latest('9000011'))?.bill.customer).not.toHaveProperty('address');
  });
});
