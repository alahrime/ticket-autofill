// Bill history (/api/invoices and /api/customers) over a real server.
// Every name, phone and plate here is made up.
import type { Q } from '@shop/pg';
import { type SeedInvoice, seedLegacy } from '@shop/pg-testing';
import { type Search, splitAddress, splitVehicle } from '../src/history/bills';
import { makeServer, type TestServer } from './helpers';

jest.setTimeout(60_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

let s: TestServer;
let a: string;

/** A filled ticket, filled on `day`, with one $100 part and $50 labor unless lines are given. */
async function filled(day: string, extra: Record<string, unknown> = {}): Promise<number> {
  const t = await s.tickets.create({
    first: 'Jane',
    last: 'Testcase',
    phone: '555 010 0000',
    year: '2019',
    make: 'Cadillac',
    model: 'XT5',
    plate: 'tst-0001',
    lines: [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }],
    ...extra,
  });
  await s.inShop((q) =>
    q.run("UPDATE tickets SET status = 'filled', updated = $2, data = jsonb_set(data, '{updated}', to_jsonb($2::text)) WHERE id = $1", [
      t.id,
      `${day}T10:00:00`,
    ]),
  );
  return t.id;
}

/**
 * An old bill: JANE DOE's XKS-4827, $228.33 (parts 120, labor 90, supplies 10.50, deposit 250, tax 7.83), with
 * `lines` lines ITEM n (part P<n>, 2 x $12.50) on `vehicle`.
 */
function oldBill(no: string, date: string | null, b: Partial<SeedInvoice> = {}, lines = 0, vehicle = '2019 Cadillac XT5'): SeedInvoice {
  return {
    no, date, name: 'JANE DOE', phone: '5550100000', plate: 'XKS-4827', vehicle, total: 22833,
    parts: 12000, labor: 9000, supplies: 1050, deposit: 25000, tax: 783, tax_rate: 0.0375,
    lines: Array.from({ length: lines }, (_, k) => ({ code: `P${k + 1}`, desc: `ITEM ${k + 1}`, kind: 'part' as const, qty: 2, unit: 1250 })),
    ...b,
  };
}
/** Old bills added to shop-1's while the server runs. */
const bill = (...list: SeedInvoice[]): Promise<void> => seedLegacy(s.pg, s.shopId, list);
const NO_ADDRESS = { street: '', city: '', state: '', zip: '' };
/** A v1 link row of shop-1, straight into the table (no code makes one now). */
const link = (ticket: number, no: string): Promise<number> =>
  s.inShop((q) =>
    q.run(
      `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by)
       VALUES (current_setting('app.shop_id')::int, $1, $2, 'invomax', '2026-11-21T09:00:00', 'auto')`,
      [ticket, no],
    ),
  );
/** Bill history's search in shop-1, straight on the module. */
const search = (q: Search) => s.inShop((x) => s.history.search(x, q));
const get = async (path: string, cookie: string | undefined = a): Promise<[number, J]> => {
  const r = await s.call(path, undefined, cookie);
  return [r.status, r.body];
};
const keys = async (query: string): Promise<string[]> => {
  const [code, body] = await get(`/api/invoices${query}`);
  expect([query, code]).toEqual([query, 200]);
  return body.rows.map((r: J) => r.key);
};

describe('Bill history', () => {
  let t1: number;
  let t2: number;
  beforeEach(async () => {
    s = await makeServer({
      legacy: [
        oldBill('9000001', '2026-11-20', { plate: 'TST-0001' }, 2),
        oldBill('9000002', '2026-10-01', { name: 'JOHN ROE', phone: '5550100002' }, 1, '2015 Honda Civic LX'),
      ],
    });
    a = await s.admin();
    t1 = await filled('2026-11-20', { vin: '1TESTVIN000000001' });
    await link(t1, '9000001');
    t2 = await filled('2026-11-15', { first: 'Ann', last: 'Sample', phone: '(555) 010-0003', plate: 'qqq-111' });
  });
  afterEach(() => s.close());

  it('lists newest first; a linked pair shows once, keyed by its bill', async () => {
    const [code, body] = await get('/api/invoices');
    expect(code).toBe(200);
    expect(body).toMatchObject({ total: 3, page: 1, per_page: 50 });
    expect(body.rows).toEqual([
      {
        key: 'im9000001', date: '2026-11-20', invoice_no: '9000001', ticket_id: t1, name: 'JANE TESTCASE',
        phone: '5550100000', vehicle: '2019 CADILLAC XT5', plate: 'TST-0001', total: 228.33,
      },
      {
        key: `t${t2}`, date: '2026-11-15', invoice_no: null, ticket_id: t2, name: 'ANN SAMPLE',
        phone: '5550100003', vehicle: '2019 CADILLAC XT5', plate: 'QQQ-111', total: null,
      },
      {
        key: 'im9000002', date: '2026-10-01', invoice_no: '9000002', ticket_id: null, name: 'JOHN ROE',
        phone: '5550100002', vehicle: '2015 Honda Civic LX', plate: 'XKS-4827', total: 228.33,
      },
    ]);
  });

  it('searches by each filter, partially and ignoring case', async () => {
    expect(await keys('?name=jane')).toEqual(['im9000001']);
    expect(await keys('?name=DOE')).toEqual(['im9000001']); // InvoMax's last name on a linked pair
    expect(await keys('?name=jane%20doe')).toEqual(['im9000001']); // InvoMax's full name
    expect(await keys('?name=e%20tes')).toEqual(['im9000001']); // ours, across first and last
    expect(await keys('?name=ro')).toEqual(['im9000002']);
    expect(await keys('?name=ann%20sam')).toEqual([`t${t2}`]);
    expect(await keys('?name=nobody')).toEqual([]);
    expect(await keys('?phone=0100002')).toEqual(['im9000002']);
    expect(await keys('?phone=(555)%20010')).toEqual(['im9000001', `t${t2}`, 'im9000002']);
    expect(await keys('?phone=0003')).toEqual([`t${t2}`]); // ours, typed with punctuation
    expect(await keys('?tag=ks-48')).toEqual(['im9000002']);
    expect(await keys('?tag=TST')).toEqual(['im9000001']);
    expect(await keys('?tag=q1')).toEqual([`t${t2}`]);
    expect(await keys('?vin=vin00')).toEqual(['im9000001']); // our tickets only: InvoMax keeps no VIN
    expect(await keys('?from=2026-11-01')).toEqual(['im9000001', `t${t2}`]);
    expect(await keys('?to=2026-11-15')).toEqual([`t${t2}`, 'im9000002']);
    expect(await keys('?from=2026-11-15&to=2026-11-15')).toEqual([`t${t2}`]);
  });

  it('searches by part of the invoice number, on its own or with other filters', async () => {
    expect(await keys('?invoice=9000002')).toEqual(['im9000002']);
    expect(await keys('?invoice=0001')).toEqual(['im9000001']);
    expect(await keys('?invoice=%209000%20')).toEqual(['im9000001', 'im9000002']); // spaces ignored
    expect(await keys('?invoice=9000&name=roe')).toEqual(['im9000002']);
    expect(await keys('?invoice=1234567')).toEqual([]);
    expect(await keys('?invoice=%25')).toEqual([]); // % is plain text
    expect((await get(`/api/invoices?invoice=${'9'.repeat(21)}`))[0]).toBe(400);
  });

  it('a new ticket for a past customer: from our ticket when there is one, else from InvoMax (vehicle split)', async () => {
    expect(await get('/api/invoices/im9000001/new-ticket')).toEqual([
      200,
      { first: 'JANE', last: 'TESTCASE', phone: '(555)010-0000', ...NO_ADDRESS, plate: 'TST-0001', year: '2019', make: 'CADILLAC', model: 'XT5' },
    ]);
    expect(await get('/api/invoices/im9000002/new-ticket')).toEqual([
      200,
      { first: 'JOHN', last: 'ROE', phone: '5550100002', ...NO_ADDRESS, plate: 'XKS-4827', year: '2015', make: 'Honda', model: 'Civic LX' },
    ]);
    expect((await get(`/api/invoices/t${t2}/new-ticket`))[1]).toMatchObject({ first: 'ANN', last: 'SAMPLE', plate: 'QQQ-111' });
    await bill(oldBill('9000003', '2026-11-01', { first: '', last: '', name: 'ROE AUTO BODY' }));
    expect((await get('/api/invoices/im9000003/new-ticket'))[1]).toEqual({
      first: '', last: 'ROE AUTO BODY', phone: '5550100000', ...NO_ADDRESS, plate: 'XKS-4827', year: '', make: '', model: '', // no line: no vehicle
    });
    expect((await get('/api/invoices/im9999999/new-ticket'))[0]).toBe(404);
    expect((await get('/api/invoices/t999/new-ticket'))[0]).toBe(404);
    expect((await get('/api/invoices/zz/new-ticket'))[0]).toBe(404);
  });

  it("splits InvoMax's address text into our boxes, and leaves junk blank", () => {
    expect(splitAddress('12 Test  St #4, Test Ville, VA 22000')).toEqual({ street: '12 TEST ST #4', city: 'TEST VILLE', state: 'VA', zip: '22000' });
    expect(splitAddress('12 N. TEST ST, ,')).toEqual({ ...NO_ADDRESS, street: '12 N. TEST ST' });
    for (const t of ['', ', ,', 'ARLINGTON VA.22201, ,', '12 TEST ST, VA.22000,']) expect([t, splitAddress(t)]).toEqual([t, NO_ADDRESS]);
  });

  it("splits InvoMax's vehicle text into year, make and model", () => {
    const now = new Date(2026, 11, 1);
    expect(splitVehicle('2015 Honda Civic LX', now)).toEqual({ year: '2015', make: 'Honda', model: 'Civic LX' });
    expect(splitVehicle(' 98  FORD   F150 ', now)).toEqual({ year: '1998', make: 'FORD', model: 'F150' });
    expect(splitVehicle('27 TESLA', now)).toEqual({ year: '2027', make: 'TESLA', model: '' });
    expect(splitVehicle('28 FORD MODEL A', now)).toEqual({ year: '1928', make: 'FORD', model: 'MODEL A' });
    expect(splitVehicle('FORKLIFT', now)).toEqual({ year: '', make: '', model: 'FORKLIFT' });
    expect(splitVehicle('', now)).toEqual({ year: '', make: '', model: '' });
  });

  it('combines filters', async () => {
    expect(await keys('?name=jane&tag=xks')).toEqual([]);
    expect(await keys('?phone=555&from=2026-11-12')).toEqual(['im9000001', `t${t2}`]);
    expect(await keys('?name=o&tag=xks&to=2026-11-01')).toEqual(['im9000002']);
  });

  it('treats % and _ as plain text', async () => {
    expect(await keys('?name=%25')).toEqual([]);
    expect(await keys('?name=_')).toEqual([]);
  });

  it('pages 50 at a time, newest first', async () => {
    await bill(...Array.from({ length: 120 }, (_, i) => oldBill(String(9000100 + i), `2025-01-${String((i % 28) + 1).padStart(2, '0')}`, { name: `PAGE TEST${i}` })));
    const [, p1] = await get('/api/invoices?name=page');
    expect([p1.total, p1.rows.length, p1.page, p1.per_page]).toEqual([120, 50, 1, 50]);
    const [, p3] = await get('/api/invoices?name=page&page=3');
    expect([p3.total, p3.rows.length, p3.page]).toEqual([120, 20, 3]);
    const dates = [...p1.rows, ...p3.rows].map((r: J) => r.date);
    expect(dates).toEqual([...dates].sort().reverse());
    expect((await get('/api/invoices?name=page&page=4'))[1].rows).toEqual([]);
  });

  it('order=oldest lists oldest first, a bill with no date last; newest is the default', async () => {
    await bill(oldBill('9000050', null, { name: 'NODATE TEST' }));
    const keys = async (q: string) => (await get(`/api/invoices${q}`))[1].rows.map((r: J) => r.key);
    expect(await keys('?order=oldest')).toEqual(['im9000002', `t${t2}`, 'im9000001', 'im9000050']);
    expect(await keys('?order=newest')).toEqual(await keys(''));
    expect((await keys(''))[3]).toBe('im9000050');
  });

  it('refuses bad query values with 400', async () => {
    for (const q of ['page=0', 'page=x', 'page=-1', 'from=2026-1-1', 'to=yesterday', 'from=2026-02-30', 'phone=abc', 'order=up', 'from=0202-10-15', 'to=0020-11-15'])
      expect([q, (await get(`/api/invoices?${q}`))[0]]).toEqual([q, 400]);
  });

  it('a linked pair: both sides, the link and the difference', async () => {
    const [code, b] = await get('/api/invoices/im9000001');
    expect(code).toBe(200);
    expect(b.key).toBe('im9000001');
    expect(b.before).toMatchObject({ ticket_id: t1, parts: 100, labor: 50, subtotal: 150 });
    expect(b.before.lines).toMatchObject([{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }]);
    expect(b.after).toMatchObject({
      invoice_no: '9000001', date: '2026-11-20', parts: 120, labor: 90, supplies: 10.5, discount: 0, deposit: 250,
      tax: 7.83, total: 228.33, balance: 0, source: 'invomax', gone: false,
    });
    expect(b.after.lines).toEqual([
      { code: 'P1', description: 'ITEM 1', kind: 'part', qty: 2, unit: 12.5, amount: 25 },
      { code: 'P2', description: 'ITEM 2', kind: 'part', qty: 2, unit: 12.5, amount: 25 },
    ]);
    expect(b.link).toMatchObject({ source: 'invomax', linked_by: 'auto', linked_at: '2026-11-21T09:00:00', version: 1 });
    expect(b.difference).toBe(-60); // 150 - (120 + 90)
    expect((await get(`/api/invoices/t${t1}`))[1].key).toBe('im9000001'); // the ticket's key finds the pair
  });

  it('a ticket with no bill has after: null; a bill with no ticket has before: null', async () => {
    const [, t] = await get(`/api/invoices/t${t2}`);
    expect([t.key, t.before.ticket_id, t.after, t.link, t.difference]).toEqual([`t${t2}`, t2, null, null, null]);
    const [, i] = await get('/api/invoices/im9000002');
    expect([i.key, i.before, i.link, i.difference]).toEqual(['im9000002', null, null, null]);
    expect(i.after.invoice_no).toBe('9000002');
  });

  it('a bill InvoMax no longer has is still shown, marked gone', async () => {
    await bill(oldBill('9000003', '2026-09-01', { gone_at: '2026-11-20T02:00:00' }));
    expect((await get('/api/invoices/im9000003'))[1].after.gone).toBe(true);
  });

  it('a bill with an odd number (as InvoMax has a few) is listed by a URL-safe key that opens it', async () => {
    for (const [no, key] of [
      ['9000001A', 'im9000001A'],
      ['-9000004', 'im-9000004'],
      ['90000050', 'im90000050'],
      ['9000 06', 'im9000%2006'],
    ]) {
      await bill(oldBill(no, '2026-08-01', { name: 'ODD NUMBER' }, 1));
      expect(await keys(`?name=odd&from=2026-08-01&to=2026-08-01`)).toContain(key);
      const [code, b] = await get(`/api/invoices/${key}`);
      expect([no, code, b.key, b.after?.invoice_no, b.after?.lines.length]).toEqual([no, 200, key, no, 1]);
    }
    expect((await get('/api/invoices/im9000001B'))[0]).toBe(404); // only the exact number
  });

  it('a bad or unknown key is 404', async () => {
    for (const k of ['x1', 'im', 'im12345678', 't', 't0', 't1234567890', 'IM9000001', 'im9000009', 't999', 'im9000001%20'])
      expect([k, (await get(`/api/invoices/${k}`))[0]]).toEqual([k, 404]);
    const waiting = await s.tickets.create({ first: 'Jane', last: 'Testcase', phone: '5550100000', year: '2019', make: 'Kia', model: 'Rio' });
    expect((await get(`/api/invoices/t${waiting.id}`))[0]).toBe(404); // not filled
  });

  it('a customer: their vehicles, each with its bills', async () => {
    const [code, c] = await get('/api/customers/5550100000');
    expect(code).toBe(200);
    expect(c.phone).toBe('5550100000');
    expect(c.vehicles).toEqual([
      { plate: 'TST-0001', vin: '1TESTVIN000000001', vehicle: '2019 CADILLAC XT5', bills: [expect.objectContaining({ key: 'im9000001' })] },
    ]);
    expect((await get('/api/customers/5550109999'))[0]).toBe(404);
    expect((await get('/api/customers/555-010'))[0]).toBe(404);
  });

  it('never writes a customer phone in the log', async () => {
    expect((await get('/api/customers/5550100000'))[0]).toBe(200);
    expect((await get('/api/customers/5550109999'))[0]).toBe(404);
    expect((await get('/api/customers/5550100000/x'))[0]).toBe(404); // no route
    expect((await get('/API/customers/5550100000'))[0]).toBe(404);
    expect((await get('/api/customers/%35%35%350100000'))[0]).toBe(200); // the same phone, percent-encoded
    expect((await get('/api/customers/5550100000', ''))[0]).toBe(401);
    const lines = s.log().split('\n').filter((l) => /customers/i.test(l));
    expect(lines).toHaveLength(6);
    for (const l of lines) expect(l.slice(20)).toMatch(/^GET \/api\/customers\/:phone \d{3} (admin#\d+ )?\d+\.\ds$/i);
    expect(s.log()).not.toMatch(/0100000|0109999|%35/);
  });

  it('logs the raw path: %0A never starts a line; slashes and encodings still hide the phone', async () => {
    const paths = [
      '/api%0Afake/customers/5550100000',
      '/api/tickets%0A2026-11-21%2000:00:00%20GET%20/forged%20200',
      '/api/customers/5550100000/',
      '/api//customers/5550100000',
      '/api/customers//5550100000',
      '/api/customers%2F5550100000',
      '/api/cust%6Fmers/5550100000',
      '/api/cust%6Fmers/5550100000/customers/x', // a later literal /customers/ must not keep the prefix
      '/api/%63ustomers/5550100000',
      '/api/customers/5550100000/customers/1',
    ];
    const before = s.log().split('\n').filter(Boolean).length;
    for (const p of paths) await get(p);
    const lines = s.log().split('\n').filter(Boolean).slice(before);
    expect(lines).toHaveLength(paths.length); // one line per request: nothing forged
    for (const l of lines) expect(l).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d GET \S+ \d{3} (admin#\d+ )?\d+\.\ds$/);
    const logged = lines.map((l) => l.split(' ')[3]);
    // a customer path is always exactly the fixed pattern; anything else stays raw, still encoded
    expect(logged).toEqual([
      '/api/customers/:phone',
      '/api/tickets%0A2026-11-21%2000:00:00%20GET%20/forged%20200',
      ...Array(8).fill('/api/customers/:phone'),
    ]);
    for (const p of logged.filter((x) => x !== logged[1])) expect(p).not.toMatch(/\d/); // no phone digit at all
    expect(s.log()).not.toMatch(/0100000|555/);
  });
});

describe('who may', () => {
  beforeEach(async () => {
    s = await makeServer({ legacy: [oldBill('9000001', '2026-11-20')] });
    a = await s.admin();
    await filled('2026-11-15');
  });
  afterEach(() => s.close());

  const GETS = ['/api/reports/tax?from=2026-11-01&to=2026-11-30', '/api/invoices', '/api/invoices/im9000001', '/api/invoices/im9000001/new-ticket', '/api/customers/5550100000'];
  it('a mechanic gets 403 on every route; no session gets 401', async () => {
    const m = await s.tech('Al Fixit');
    for (const p of GETS) {
      expect([p, (await get(p, m))[0]]).toEqual([p, 403]);
      expect([p, (await get(p, ''))[0]]).toEqual([p, 401]);
    }
  });
});

describe('search speed', () => {
  beforeAll(async () => {
    const legacy: SeedInvoice[] = [];
    for (let i = 0; i < 50_000; i++) {
      const d = new Date(2015, 0, 1 + Math.floor(i / 12));
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      legacy.push({
        no: String(9000001 + i), date, name: `JANE${i % 300} TESTCASE${i % 7000}`, phone: `555${String(i % 9_000_000).padStart(7, '0')}`,
        plate: `T${String(i % 20_000).padStart(5, '0')}-X`, vehicle: '2019 Honda HR-V EX', total: 3270,
        parts: 1000, labor: 2000, supplies: 150, tax: 120, tax_rate: 0.0375,
        lines: Array.from({ length: 5 }, () => ({ code: 'P1', desc: 'TEST PART', kind: 'part' as const, qty: 1, unit: 1000 })),
      });
    }
    s = await makeServer({ legacy });
    a = await s.admin();
    for (let i = 0; i < 200; i++) await filled('2026-11-15', { plate: `tst-${i}`, vin: `1TESTVIN00000${String(i).padStart(4, '0')}` });
  });
  afterAll(() => s.close());

  const SEARCHES = [
    {},
    { name: 'case69' },
    { name: 'jane1 testcase2' },
    { name: 'zzzz' },
    { phone: '0004' },
    { phone: '5550012345' },
    { tag: '1234' },
    { tag: 'zz' },
    { vin: 'vin0000001' },
    { from: '2020-01-01', to: '2020-12-31' },
    { name: 'case', phone: '555', tag: 'T', from: '2016-01-01' },
    { page: 900 },
  ];

  it('each search of 50 000 bills and 250 000 lines takes under 300 ms', async () => {
    expect(await s.inShop((q) => q.one('SELECT count(*)::int AS n FROM legacy_lines'))).toEqual({ n: 250_000 });
    await search({}); // warm the page cache once, as a running server is
    for (const q of SEARCHES) {
      // the best of 3: what the search costs, not a moment when other test workers held the CPU
      let ms = Infinity;
      let r = await search(q);
      for (let k = 0; k < 3; k++) {
        const t0 = performance.now();
        r = await search(q);
        ms = Math.min(ms, performance.now() - t0);
      }
      // everyday searches (page 1, filtered) must stay under 300 ms. Paging deep with OFFSET (page 900 reads past
      // 45 000 rows) is rare, so it only has to stay usable: 1000 ms, which also holds under a full parallel run.
      const limit = (q.page ?? 1) > 1 ? 1000 : 300;
      expect([q, r.rows.length <= 50, ms < limit]).toEqual([q, true, true]);
    }
    expect((await search({ name: 'case69' })).total).toBeGreaterThan(0);
  });

  it('over HTTP too', async () => {
    const t0 = performance.now();
    const [code] = await get('/api/invoices?name=case69&page=2');
    expect(code).toBe(200);
    expect(performance.now() - t0).toBeLessThan(300);
  });
});

describe('our own bills in Bill history', () => {
  const BY = 'admin#1';
  const NOW = new Date(2026, 10, 23, 14, 22, 5);
  const LATER = new Date(2026, 10, 24, 9, 5, 0);
  let id: number;
  beforeEach(async () => {
    s = await makeServer();
    a = await s.admin();
    await s.inShop((q) => s.deps.ownBills.confirmFirst(q, '9000010', BY));
    id = (await s.tickets.create({
      first: 'Jane',
      last: 'Doe',
      phone: '(555)010-0000',
      year: '2015',
      make: 'Honda',
      model: 'Civic',
      plate: 'xks-4827',
      vin: '1TESTVIN000000009',
      mechanic: 'Al Fixit',
      lines: [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }, { desc: 'OIL FILTER', qty: 2, price: 7.5 }],
    })).id;
    await s.inShop((q) => s.deps.ownBills.approve(q, id, 1, BY, NOW));
  });
  afterEach(() => s.close());

  it("the ticket's row has the bill's number and total", async () => {
    const [code, body] = await get('/api/invoices?name=doe');
    expect(code).toBe(200);
    expect(body.rows).toEqual([
      expect.objectContaining({ key: `t${id}`, invoice_no: '9000010', ticket_id: id, total: 180.65 }),
    ]);
  });

  it('is found by tag, name, phone, VIN and date', async () => {
    for (const q of ['tag=xks4827', 'name=jane', 'phone=5550100000', 'vin=1TESTVIN000000009']) expect([q, await keys(`?${q}`)]).toEqual([q, [`t${id}`]]);
    const day = (await search({ name: 'jane' })).rows[0]?.date;
    expect(await keys(`?from=${day}&to=${day}`)).toEqual([`t${id}`]);
  });

  it("the detail's after side is the latest snapshot, from our own bill", async () => {
    const [code, b] = await get(`/api/invoices/t${id}`);
    expect(code).toBe(200);
    expect(b.after).toEqual({
      invoice_no: '9000010',
      date: '2026-11-23',
      parts: 115,
      labor: 50,
      supplies: 8.25,
      discount: 0,
      deposit: 0,
      tax: 7.4,
      total: 180.65,
      balance: 180.65,
      lines: [
        { code: '', description: 'BRAKE PADS', kind: 'part', qty: 1, unit: 100, amount: 100 },
        { code: '', description: 'OIL FILTER', kind: 'part', qty: 2, unit: 7.5, amount: 15 },
        { code: '', description: 'Remove & Install: BRAKE PADS', kind: 'labor', qty: 1, unit: 50, amount: 50 },
      ],
      source: 'ours',
      gone: false,
    });
    expect(b.link).toMatchObject({ source: 'ours' });
    expect(b.own).toEqual({
      invoice_no: '9000010',
      revisions: 1,
      revised_at: null,
      revised_by: null,
      history: [{ revision: 1, at: '2026-11-23T14:22:05', by: BY }],
      estimate: null,
    });
  });

  it('after a fix: revision 2, who and when, and the new amounts', async () => {
    await s.inShop((q) =>
      s.deps.ownBills.fix(q, '9000010', { lines: [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 60 }] }, 2, 'admin#2', LATER),
    );
    const [, b] = await get(`/api/invoices/t${id}`);
    expect(b.own).toEqual({
      invoice_no: '9000010',
      revisions: 2,
      revised_at: '2026-11-24T09:05:00',
      revised_by: 'admin#2',
      history: [
        { revision: 1, at: '2026-11-23T14:22:05', by: BY },
        { revision: 2, at: '2026-11-24T09:05:00', by: 'admin#2' },
      ],
      estimate: null,
    });
    expect(b.after).toMatchObject({ date: '2026-11-23', labor: 60, source: 'ours' });
    const [, rows] = await get('/api/invoices?name=doe');
    expect(rows.rows[0].total).toBe(b.after.total);
    expect(rows.rows[0].date).toBe('2026-11-23'); // the bill's own day, never the day it was fixed
    expect(await keys('?from=2026-11-23&to=2026-11-23')).toEqual([`t${id}`]);
  });

  it.each([
    ['revision rows are missing', 'DELETE FROM own_bill_revisions'],
    ['a snapshot is damaged', `UPDATE own_bill_revisions SET snapshot = '{"amounts":5'`],
    ['a snapshot has the wrong shape', `UPDATE own_bill_revisions SET snapshot = '{"parts":1}'`],
  ])('when %s: 200, from the final, own.revisions 0', async (_n, damage) => {
    await s.inShop((q) => q.run(damage));
    const [code, b] = await get(`/api/invoices/t${id}`);
    expect(code).toBe(200);
    expect(b.after).toMatchObject({ source: 'ours', invoice_no: '9000010', total: 180.65, lines: [] });
    expect(b.own).toEqual({ invoice_no: '9000010', revisions: 0, revised_at: null, revised_by: null, history: [], estimate: null });
    expect(b.link).toMatchObject({ source: 'ours' });
  });

  it('other bills have own: null', async () => {
    const other = await filled('2026-11-15', { first: 'Ann', last: 'Sample', plate: 'qqq-111', phone: '(555) 010-0003' });
    expect((await get(`/api/invoices/t${other}`))[1].own).toBeNull();
  });
});

describe('v1 links (rows from InvoMax linking stay visible)', () => {
  beforeEach(async () => {
    s = await makeServer({ legacy: [] });
    a = await s.admin();
  });
  afterEach(() => s.close());

  it('v1 links still show', async () => {
    const t1 = await filled('2026-11-20');
    await bill(oldBill('9000001', '2026-11-20', { plate: 'TST-0001' }, 1));
    const t2 = await filled('2026-11-19', { first: 'Ann', last: 'Sample', phone: '5550100003', plate: 'qqq-111' });
    const t3 = await filled('2026-11-18', { first: 'Bob', last: 'Sample', phone: '5550100004', plate: 'rrr-222' });
    const ins = (...row: unknown[]): Promise<number> =>
      s.inShop((q) =>
        q.run(
          `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by, parts, labor, supplies, tax, total, version)
           VALUES (current_setting('app.shop_id')::int, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          row,
        ),
      );
    await ins(t1, '9000001', 'invomax', '2026-11-21T09:00:00', 'auto', null, null, null, null, null, 1);
    await ins(t2, '9000555', 'typed', '2026-11-21T10:00:00', 'admin#7', 12000, 9050, 1025, 783, 22858, 2);
    await ins(t3, null, 'none', '2026-11-21T11:00:00', 'admin#7', null, null, null, null, null, 1);
    const out: Record<string, unknown> = { list: (await get('/api/invoices?from=2026-11-18&to=2026-11-20'))[1] };
    for (const k of ['im9000001', `t${t2}`, `t${t3}`]) out[k] = (await get(`/api/invoices/${k}`))[1];
    // captured from a run on 047637e, before linking was removed
    expect(out).toEqual({
      "list": {
        "rows": [
          {
            "key": "im9000001",
            "date": "2026-11-20",
            "invoice_no": "9000001",
            "ticket_id": 1,
            "name": "JANE TESTCASE",
            "phone": "5550100000",
            "vehicle": "2019 CADILLAC XT5",
            "plate": "TST-0001",
            "total": 228.33
          },
          {
            "key": "t2",
            "date": "2026-11-19",
            "invoice_no": "9000555",
            "ticket_id": 2,
            "name": "ANN SAMPLE",
            "phone": "5550100003",
            "vehicle": "2019 CADILLAC XT5",
            "plate": "QQQ-111",
            "total": 228.58
          },
          {
            "key": "t3",
            "date": "2026-11-18",
            "invoice_no": null,
            "ticket_id": 3,
            "name": "BOB SAMPLE",
            "phone": "5550100004",
            "vehicle": "2019 CADILLAC XT5",
            "plate": "RRR-222",
            "total": null
          }
        ],
        "total": 3,
        "page": 1,
        "per_page": 50
      },
      "im9000001": {
        "key": "im9000001",
        "customer": {
          "name": "JANE TESTCASE",
          "phone": "5550100000",
          "vehicle": "2019 CADILLAC XT5",
          "plate": "TST-0001"
        },
        "before": {
          "ticket_id": 1,
          "lines": [
            {
              "desc": "BRAKE PADS",
              "qty": 1,
              "price": 100,
              "labor": 50,
              "code": "",
              "id": 1
            }
          ],
          "parts": 100,
          "labor": 50,
          "subtotal": 150
        },
        "after": {
          "invoice_no": "9000001",
          "date": "2026-11-20",
          "parts": 120,
          "labor": 90,
          "supplies": 10.5,
          "discount": 0,
          "deposit": 250,
          "tax": 7.83,
          "total": 228.33,
          "balance": 0,
          "lines": [
            {
              "code": "P1",
              "description": "ITEM 1",
              "kind": "part",
              "qty": 2,
              "unit": 12.5,
              "amount": 25
            }
          ],
          "source": "invomax",
          "gone": false
        },
        "link": {
          "source": "invomax",
          "linked_by": "auto",
          "linked_at": "2026-11-21T09:00:00",
          "version": 1
        },
        "difference": -60,
        "own": null
      },
      "t2": {
        "key": "t2",
        "customer": {
          "name": "ANN SAMPLE",
          "phone": "5550100003",
          "vehicle": "2019 CADILLAC XT5",
          "plate": "QQQ-111"
        },
        "before": {
          "ticket_id": 2,
          "lines": [
            {
              "desc": "BRAKE PADS",
              "qty": 1,
              "price": 100,
              "labor": 50,
              "code": "",
              "id": 1
            }
          ],
          "parts": 100,
          "labor": 50,
          "subtotal": 150
        },
        "after": {
          "invoice_no": "9000555",
          "date": "2026-11-21",
          "parts": 120,
          "labor": 90.5,
          "supplies": 10.25,
          "discount": 0,
          "deposit": 0,
          "tax": 7.83,
          "total": 228.58,
          "balance": 228.58,
          "lines": [],
          "source": "typed",
          "gone": false
        },
        "link": {
          "source": "typed",
          "linked_by": "admin#7",
          "linked_at": "2026-11-21T10:00:00",
          "version": 2
        },
        "difference": -60.5,
        "own": null
      },
      "t3": {
        "key": "t3",
        "customer": {
          "name": "BOB SAMPLE",
          "phone": "5550100004",
          "vehicle": "2019 CADILLAC XT5",
          "plate": "RRR-222"
        },
        "before": {
          "ticket_id": 3,
          "lines": [
            {
              "desc": "BRAKE PADS",
              "qty": 1,
              "price": 100,
              "labor": 50,
              "code": "",
              "id": 1
            }
          ],
          "parts": 100,
          "labor": 50,
          "subtotal": 150
        },
        "after": null,
        "link": {
          "source": "none",
          "linked_by": "admin#7",
          "linked_at": "2026-11-21T11:00:00",
          "version": 1
        },
        "difference": null,
        "own": null
      }
    });
  });
});

describe('no old bills', () => {
  beforeEach(async () => {
    s = await makeServer(); // no old bills seeded: the shop has none
    a = await s.admin();
  });
  afterEach(() => s.close());

  it('a shop with no old bills: history, suggestions, job map and first number answer with none', async () => {
    const t = await filled('2026-11-15');
    const [code, list] = await get('/api/invoices');
    expect([code, list.rows.map((r: J) => r.key), list.total]).toEqual([200, [`t${t}`], 1]);
    expect((await get(`/api/invoices/t${t}`))[0]).toBe(200);
    expect((await get('/api/invoices/im9000001'))[0]).toBe(404);
    const [sc, sug] = await get('/api/price-suggestions?code=FBP&year=2019&make=Cadillac&model=XT5&qty=1');
    expect([sc, sug.part.count, sug.part.basis.level, sug.labor.count]).toEqual([200, 0, 'catalog', 0]);
    const [jc, jobs] = await get('/api/job-map');
    expect([jc, jobs.groups, jobs.coverage]).toEqual([200, [], { lines: 0, mapped_lines: 0, dollars: 0, mapped_dollars: 0 }]);
    expect(await get('/api/own-bills/first-number')).toEqual([
      200,
      { confirmed: false, proposed: '1000000', from: { source: 'none', invoice_no: null, date: null, ticket_id: null } },
    ]);
  });
});

describe("another shop's old bills", () => {
  const CAR_A = { first: 'Anna', last: 'Othershop', phone: '5550109876', year: '2019', make: 'Cadillac', model: 'XT5', plate: 'oth-0001' };
  let other: number;
  beforeEach(async () => {
    s = await makeServer(); // shop-1 (the server's) has no old bills of its own
    a = await s.admin();
    other = await s.pgDb.shop('shop-a');
    const inA = <T>(fn: (q: Q) => Promise<T>): Promise<T> => s.pg.withShop(other, fn);
    await seedLegacy(s.pg, other, [
      oldBill('9000001', '2026-11-20', { name: 'ANNA OTHERSHOP', phone: '5550109876', plate: 'OTH-0001' }, 2),
      oldBill('9000002', '2026-11-21', { name: 'ANNA OTHERSHOP', phone: '5550109876', plate: 'OTH-0001' }, 1),
    ]);
    // shop A's own filled ticket for job FBP, linked to its bill 9000001, and a rule mapping its P1 lines to FBP
    const t = await inA((q) =>
      s.store.create(q, { ...CAR_A, lines: [{ desc: 'PADS', code: 'FBP', qty: 1, price: 77, labor: 33 }] }),
    );
    await inA((q) => q.run("UPDATE tickets SET status = 'filled' WHERE id = $1", [t.id]));
    await inA((q) =>
      q.run(
        `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by)
         VALUES (current_setting('app.shop_id')::int, $1, '9000002', 'typed', '2026-11-21T09:00:00', 'admin#1')`,
        [t.id],
      ),
    );
    await inA((q) => s.deps.jobs.map.put(q, { im_code: 'P1', words: [], job: 'FBP' }, 'admin#1'));
    // A sees all of it (so what shop-1 sees below is not empty by accident), and A's job index is built first
    expect((await inA((q) => s.history.search(q, {}))).total).toBe(3);
    expect((await inA((q) => s.deps.jobs.coverage(q, other))).mapped_lines).toBe(2);
    expect((await inA((q) => s.deps.jobs.samples(q, other, 'FBP', 'part'))).length).toBe(2);
  });
  afterEach(() => s.close());

  it("shop B's Bill history, suggestions and job map never include shop A's old bills", async () => {
    const replies: unknown[] = [];
    const answer = async (path: string): Promise<[number, J]> => {
      const r = await get(path);
      replies.push(r[1]);
      return r;
    };
    expect(await answer('/api/invoices')).toEqual([200, { rows: [], total: 0, page: 1, per_page: 50 }]);
    expect((await answer('/api/invoices?name=othershop'))[1].rows).toEqual([]);
    expect((await answer('/api/invoices?invoice=9000001'))[1].rows).toEqual([]);
    for (const p of ['/api/invoices/im9000001', '/api/invoices/im9000001/new-ticket', '/api/invoices/t1', '/api/customers/5550109876'])
      expect([p, (await answer(p))[0]]).toEqual([p, 404]);
    const [sc, sug] = await answer('/api/price-suggestions?code=FBP&year=2019&make=Cadillac&model=XT5&qty=1');
    expect([sc, sug.part.count, sug.part.basis.level, sug.labor.count]).toEqual([200, 0, 'catalog', 0]);
    expect(await answer('/api/job-map')).toEqual([
      200,
      { groups: [], coverage: { lines: 0, mapped_lines: 0, dollars: 0, mapped_dollars: 0 }, page: 1 },
    ]);
    expect(await answer('/api/job-map/rules')).toEqual([200, { rules: [] }]);
    expect(JSON.stringify(replies)).not.toMatch(/OTHERSHOP|Othershop|0109876|OTH-?0001|9000001/);
  });
});
