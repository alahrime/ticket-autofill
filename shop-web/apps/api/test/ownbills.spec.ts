// Our own bills: the first number, approve, fix and read (billing/ownbills.ts), the invoice_finals table, and the
// /api/own-bills routes, on Postgres: each shop's bills, counter and old bills are its own. Made-up data only:
// JANE DOE, (555)010-0000, XKS-4827, 9000001+.
import { billAmounts, Refused, SHOP1_RULE, Stale, type Ticket } from '@shop/domain';
import type { Q } from '@shop/pg';
import { freshDb, seedLegacy, type TestDb } from '@shop/pg-testing';
import { type BillSnapshot, OwnBills } from '../src/billing/ownbills';
import { AlreadyBilled, BadInput, NotConfirmed, NotFound } from '../src/errors';
import { SettingsStore } from '../src/settings/store';
import { TicketStore } from '../src/store';
import { ADMIN, makeServer, send, shopTickets, type ShopTickets, type TestServer } from './helpers';

jest.setTimeout(60_000);

const JANE = {
  first: 'jane',
  last: 'doe',
  phone: '(555)010-0000',
  year: '2015',
  make: 'honda',
  model: 'civic',
  plate: 'xks-4827',
  request: 'brakes',
  mechanic: 'Al Fixit',
  odometer: '123456',
  vin: '',
  lines: [
    { desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 },
    { desc: 'DIAGNOSTIC', labor: 55 },
    { desc: 'OIL FILTER', qty: 2, price: 7.5 },
  ],
  deposits: [{ amount: 20, method: 'cash' }],
};

const NOW = new Date(2026, 10, 23, 14, 22, 5);
const LATER = new Date(2026, 10, 24, 9, 5, 0);
const BY = 'admin#1';
const SHOP = { name: 'MADE-UP AUTO', address: ['1 TEST ST', 'ANYTOWN, VA 00000'], phone: '(555)010-0001', hours: 'M-F 8-7' };
const NOTICE = 'MADE-UP STORAGE NOTICE';
const settings = new SettingsStore();

/** OwnBills' calls for one shop, each in its own transaction (as a request runs them). */
type ShopBills = {
  firstNumber: () => ReturnType<OwnBills['firstNumber']>;
  confirmFirst: (no: string, by: string) => Promise<void>;
  approve: (ticketId: number, version: number, by: string, now: Date) => Promise<BillSnapshot>;
  fix: (no: string, fields: Record<string, unknown>, version: number, by: string, now: Date) => Promise<BillSnapshot>;
  remove: (no: string, version: number, reason: string, by: string, now: Date) => Promise<Ticket>;
  deletions: () => ReturnType<OwnBills['deletions']>;
  ofTicket: (ticketId: number) => Promise<string | null>;
  latest: (no: string) => ReturnType<OwnBills['latest']>;
  revision: (no: string, rev: number) => ReturnType<OwnBills['revision']>;
};

function shopBills(pg: TestDb, shopId: number, own: OwnBills): ShopBills {
  const inShop = <T>(fn: (q: Q) => Promise<T>): Promise<T> => pg.db.withShop(shopId, fn);
  return {
    firstNumber: () => inShop((q) => own.firstNumber(q)),
    confirmFirst: (no, by) => inShop((q) => own.confirmFirst(q, no, by)),
    approve: (id, v, by, now) => inShop((q) => own.approve(q, id, v, by, now)),
    fix: (no, f, v, by, now) => inShop((q) => own.fix(q, no, f, v, by, now)),
    remove: (no, v, reason, by, now) => inShop((q) => own.remove(q, no, v, reason, by, now)),
    deletions: () => inShop((q) => own.deletions(q)),
    ofTicket: (id) => inShop((q) => own.ofTicket(q, id)),
    latest: (no) => inShop((q) => own.latest(q, no)),
    revision: (no, rev) => inShop((q) => own.revision(q, no, rev)),
  };
}

let pg: TestDb;
let shopId: number;
let store: TicketStore;
let tickets: ShopTickets;
let own: ShopBills;

const inShop = <T>(fn: (q: Q) => Promise<T>): Promise<T> => pg.db.withShop(shopId, fn);

/** An old InvoMax bill of JANE DOE's, $1, into the shop's legacy_invoices. */
const imBill = (no: string, date: string, plate = 'XKS-4827', shop = shopId): Promise<void> =>
  seedLegacy(pg.db, shop, [{ no, date, name: 'JANE DOE', phone: '5550100000', plate, vehicle: '', total: 100, lines: [] }], {
    vehicles: null,
  });

const ticket = async (extra: Record<string, unknown> = {}): Promise<number> => (await tickets.create({ ...JANE, ...extra })).id;

/** `x`, or a failed test when it is missing. */
function there<T>(x: T | null | undefined): T {
  if (x === null || x === undefined) throw new Error('missing');
  return x;
}
const stored = async (id: number): Promise<Ticket> => there(await tickets.get(id));
const finals = (): Promise<Record<string, unknown>[]> => inShop((q) => q.rows('SELECT * FROM invoice_finals ORDER BY ticket_id'));
const revisions = (): Promise<{ invoice_no: string; revision: number; snapshot: string; at: string; by: string }[]> =>
  inShop((q) => q.rows('SELECT invoice_no, revision, snapshot, at, "by" FROM own_bill_revisions ORDER BY invoice_no, revision'));
/** A v1 typed final (no code writes one now), straight into the table: what OwnBills still has to read. */
const typed = (ticketId: number, no: string): Promise<number> =>
  inShop((q) =>
    q.run(
      `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by, parts, labor, supplies, tax, total)
       VALUES (current_setting('app.shop_id')::int, $1, $2, 'typed', '2026-11-20T10:00:00', 'admin#1', 0, 0, 0, 0, 0)`,
      [ticketId, no],
    ),
  );
const counter = (): Promise<{ next_no: number } | undefined> => inShop((q) => q.one('SELECT next_no FROM own_bill_counter'));

/** Writes the ticket's stored JSON as given (damaged data the normal save would never write). */
const rawData = (id: number, change: (d: Record<string, unknown>) => void): Promise<number> =>
  inShop(async (q) => {
    const row = (await q.one<{ data: Record<string, unknown> }>('SELECT data FROM tickets WHERE id = $1', [id])) as {
      data: Record<string, unknown>;
    };
    change(row.data);
    return q.run('UPDATE tickets SET data = $2::jsonb WHERE id = $1', [id, JSON.stringify(row.data)]);
  });

/** The rejection `p` ends with (a failed test when it resolves). */
async function thrown(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error('did not throw');
}

beforeEach(async () => {
  pg = await freshDb();
  shopId = await pg.shop();
  store = new TicketStore();
  tickets = shopTickets(pg.db, shopId, store);
  await seedLegacy(
    pg.db,
    shopId,
    [
      ...[9000001, 9000002, 9000003, 9000004, 9000005].map((n) => ({
        no: String(n), date: '2026-11-20', name: 'JANE DOE', phone: '5550100000', plate: 'XKS-4827', vehicle: '', total: 100, lines: [],
      })),
      // the outlier: 8 digits
      { no: '48888884', date: '2026-11-21', name: 'JANE DOE', phone: '5550100000', plate: 'XKS-4827', vehicle: '', total: 100, lines: [] },
    ],
    { vehicles: null },
  );
  await inShop((q) => settings.setOwnerFields(q, { ...SHOP, billNotice: NOTICE }, '2026-11-01T09:00:00'));
  own = shopBills(pg, shopId, new OwnBills(store, settings, () => NOW));
});

afterEach(() => pg.drop());

describe('the first number', () => {
  it('is the highest 7-digit InvoMax number + 1 (the 8-digit outlier and bills over 400 days old ignored)', async () => {
    await imBill('9500000', '2025-10-01'); // 418 days before NOW
    expect(await own.firstNumber()).toEqual({
      confirmed: false,
      proposed: '9000006',
      from: { source: 'invomax', invoice_no: '9000005', date: '2026-11-20', ticket_id: null },
    });
  });

  it('leaves out an InvoMax number far above the main run (a typo in InvoMax)', async () => {
    await imBill('9030316', '2026-11-21'); // more than 10000 above the median of the last 400 days
    await imBill('9010004', '2026-11-21'); // exactly the median (9000004) + 10000: still in the run
    expect(await own.firstNumber()).toMatchObject({ proposed: '9010005', from: { source: 'invomax', invoice_no: '9010004' } });
  });

  it('is 1000000 (the first 7-digit number) with nothing used at all, and says so', async () => {
    const fresh = shopBills(pg, await pg.shop(), new OwnBills(store, settings, () => NOW)); // a shop with no old bills
    expect(await fresh.firstNumber()).toEqual({
      confirmed: false,
      proposed: '1000000',
      from: { source: 'none', invoice_no: null, date: null, ticket_id: null },
    });
  });

  it("reads only its own shop's old bills", async () => {
    const other = await pg.shop();
    await imBill('9100000', '2026-11-21', 'XKS-4827', other);
    expect(await own.firstNumber()).toMatchObject({ proposed: '9000006' });
    const theirs = shopBills(pg, other, new OwnBills(store, settings, () => NOW));
    expect(await theirs.firstNumber()).toMatchObject({ proposed: '9100001', from: { source: 'invomax', invoice_no: '9100000' } });
  });

  it('is confirmed once, never at or below the highest used', async () => {
    expect(await thrown(own.confirmFirst('9000005', BY))).toBeInstanceOf(BadInput);
    expect(await thrown(own.confirmFirst('900001', BY))).toBeInstanceOf(BadInput); // 7 digits only
    expect(await thrown(own.confirmFirst('09000010', BY))).toBeInstanceOf(BadInput);
    expect(await counter()).toBeUndefined();
    await own.confirmFirst('9000010', BY);
    expect(await own.firstNumber()).toMatchObject({ confirmed: true, proposed: '9000010', from: { source: 'counter' } });
    expect(await thrown(own.confirmFirst('9000020', BY))).toBeInstanceOf(Refused); // 409
    expect(await counter()).toEqual({ next_no: 9000010 });
  });

  it('two confirms at once: one is kept, the other is Refused', async () => {
    const got = await Promise.allSettled([own.confirmFirst('9000010', BY), own.confirmFirst('9000020', BY)]);
    expect(got.map((g) => g.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((got.find((g) => g.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(Refused);
    expect([{ next_no: 9000010 }, { next_no: 9000020 }]).toContainEqual(await counter());
  });

  it('counts typed finals (and ours), not InvoMax links, among the numbers used', async () => {
    const id = await ticket();
    await tickets.save({ ...(await stored(id)), status: 'filled' }, 1);
    await typed(id, '9000007');
    expect(await own.firstNumber()).toMatchObject({
      proposed: '9000008',
      from: { source: 'typed', invoice_no: '9000007', date: null, ticket_id: id },
    });
  });
});

describe('approve', () => {
  beforeEach(() => own.confirmFirst('9000010', BY));

  it('numbers, fills and stores the bill in one go', async () => {
    const id = await ticket();
    const bill = await own.approve(id, 1, BY, NOW);
    const t = await stored(id);
    const amounts = billAmounts(t);
    expect(bill).toMatchObject({
      invoice_no: '9000010',
      revision: 1,
      date: '2026-11-23',
      time: '14:22',
      customer: { first: 'JANE', last: 'DOE', phone: '(555)010-0000' },
      vehicle: { year: '2015', make: 'HONDA', model: 'CIVIC', plate: 'XKS-4827', vin: '', odometer: '123456' },
      mechanic: 'Al Fixit',
      shop: { ...SHOP, notice: NOTICE },
      rule: SHOP1_RULE,
      amounts,
    });
    expect(bill.labor).toEqual([
      { desc: 'Remove & Install: BRAKE PADS', amount: 5000 },
      { desc: 'DIAGNOSTIC', amount: 5500 },
    ]);
    expect(bill.parts).toEqual([
      { desc: 'BRAKE PADS', qty: 1, price: 10000, total: 10000 },
      { desc: 'OIL FILTER', qty: 2, price: 750, total: 1500 },
    ]);
    expect(amounts).toEqual({ parts: 11500, labor: 10500, supplies: 1100, tax: 756, total: 23856, deposit: 2000, balance: 21856 });
    expect([t.status, t.version]).toEqual(['filled', 2]);
    expect(await finals()).toMatchObject([
      { ticket_id: id, invoice_no: '9000010', source: 'ours', linked_by: BY, parts: 11500, labor: 10500, supplies: 1100, tax: 756, total: 23856, taxable: 12600 },
    ]);
    const [rev] = await revisions();
    expect(rev).toMatchObject({ invoice_no: '9000010', revision: 1, by: BY, at: '2026-11-23T14:22:05' });
    expect(JSON.parse(there(rev).snapshot)).toEqual(bill);
    expect(await counter()).toEqual({ next_no: 9000011 });
  });

  it('the next bill gets the next number', async () => {
    await own.approve(await ticket(), 1, BY, NOW);
    expect((await own.approve(await ticket(), 1, BY, NOW)).invoice_no).toBe('9000011');
  });

  it('two approves of one ticket give one bill; the second hears its number (409)', async () => {
    const id = await ticket();
    await own.approve(id, 1, BY, NOW);
    const e = await thrown(own.approve(id, 1, BY, NOW));
    expect(e).toBeInstanceOf(AlreadyBilled);
    expect((e as AlreadyBilled).invoice_no).toBe('9000010');
    expect(await finals()).toHaveLength(1);
    expect(await revisions()).toHaveLength(1);
    expect(await counter()).toEqual({ next_no: 9000011 });
  });

  it('two approves of one ticket at once: one bill, the other hears its number (409)', async () => {
    const id = await ticket();
    const got = await Promise.allSettled([own.approve(id, 1, BY, NOW), own.approve(id, 1, BY, NOW)]);
    expect(got.map((g) => g.status).sort()).toEqual(['fulfilled', 'rejected']);
    const e = (got.find((g) => g.status === 'rejected') as PromiseRejectedResult).reason as AlreadyBilled;
    expect([e.constructor, e.invoice_no]).toEqual([AlreadyBilled, '9000010']);
    expect(await finals()).toHaveLength(1);
    expect(await revisions()).toHaveLength(1);
    expect(await counter()).toEqual({ next_no: 9000011 });
  });

  it('a stale version leaves no bill, no used number and the ticket unfilled', async () => {
    const id = await ticket();
    await tickets.save({ ...(await stored(id)), notes: 'changed on the phone' }, 1); // now version 2
    expect(await thrown(own.approve(id, 1, BY, NOW))).toBeInstanceOf(Stale);
    expect(await finals()).toEqual([]);
    expect(await revisions()).toEqual([]);
    expect((await tickets.get(id))?.status).toBe('waiting');
    expect(await counter()).toEqual({ next_no: 9000010 });
    expect((await own.approve(id, 2, BY, NOW)).invoice_no).toBe('9000010');
  });

  it('before the confirm, a typed final of any number is taken as it is', async () => {
    await inShop((q) => q.run('DELETE FROM own_bill_counter'));
    const other = await ticket();
    await tickets.save({ ...(await stored(other)), status: 'filled' }, 1);
    await typed(other, '9000020');
    expect(await own.firstNumber()).toMatchObject({ proposed: '9000021', from: { source: 'typed', ticket_id: other } });
  });

  it('an InvoMax bill imported after the confirm is never reused either', async () => {
    await imBill('9000010', '2026-11-23'); // made on go-live morning, imported late
    await imBill('9000012', '2026-11-23');
    expect((await own.approve(await ticket(), 1, BY, NOW)).invoice_no).toBe('9000013');
  });

  it('refuses a ticket with no mechanic or no line (400), a filled or deleted one (409), an unknown one (404)', async () => {
    expect(await thrown(own.approve(await ticket({ mechanic: '' }), 1, BY, NOW))).toBeInstanceOf(BadInput);
    expect(await thrown(own.approve(await ticket({ lines: [] }), 1, BY, NOW))).toBeInstanceOf(BadInput);
    const f = await ticket();
    await tickets.save({ ...(await stored(f)), status: 'filled' }, 1);
    expect(await thrown(own.approve(f, 2, BY, NOW))).toBeInstanceOf(Refused);
    const d = await ticket();
    await tickets.save({ ...(await stored(d)), status: 'deleted' }, 1);
    expect(await thrown(own.approve(d, 2, BY, NOW))).toBeInstanceOf(Refused);
    expect(await thrown(own.approve(999, 1, BY, NOW))).toBeInstanceOf(NotFound);
    expect(await finals()).toEqual([]);
    expect(await counter()).toEqual({ next_no: 9000010 });
  });

  it('refuses damaged lines or deposits rather than bill odd values (400), writing nothing', async () => {
    const bad: Array<(d: Record<string, unknown>) => void> = [
      (d) => (d['lines'] = [{ desc: 'PADS', qty: 1, price: -5, labor: null, code: '', id: 1 }]),
      (d) => (d['lines'] = [{ desc: 'PADS', qty: 1, price: 'lots', labor: null, code: '', id: 1 }]),
      (d) => (d['lines'] = [{ desc: 'PADS', qty: 0, price: 10, labor: null, code: '', id: 1 }]),
      (d) => (d['lines'] = [{ desc: 'PADS', qty: 1, price: 1e300, labor: null, code: '', id: 1 }]),
      (d) => (d['lines'] = [{ desc: 'PADS', qty: 1, price: null, labor: Number.MAX_VALUE, code: '', id: 1 }]),
      (d) => (d['lines'] = [7]),
      (d) => (d['lines'] = { desc: 'PADS' }),
      (d) => (d['deposits'] = 'twenty'),
      (d) => (d['deposits'] = [{ amount: -20, method: 'cash', date: '2026-11-23', note: '', id: 1 }]),
    ];
    for (const change of bad) {
      const id = await ticket();
      await rawData(id, change);
      expect(await thrown(own.approve(id, 1, BY, NOW))).toBeInstanceOf(BadInput);
      expect((await tickets.get(id))?.status).toBe('waiting');
    }
    expect(await finals()).toEqual([]);
    expect(await revisions()).toEqual([]);
    expect(await counter()).toEqual({ next_no: 9000010 });
  });

  it('nothing is numbered before the first number is confirmed (428)', async () => {
    const other = await pg.shop(); // a shop of its own: this one's confirm is not its
    const fresh = shopBills(pg, other, new OwnBills(store, settings, () => NOW));
    const theirs = shopTickets(pg.db, other, store);
    const id = (await theirs.create(JANE)).id;
    expect(await thrown(fresh.approve(id, 1, BY, NOW))).toBeInstanceOf(NotConfirmed);
    expect((await theirs.get(id))?.status).toBe('waiting');
  });

  it("two shops approve bills at once: each shop's invoice numbers run on from its own counter, no collisions", async () => {
    const other = await pg.shop();
    const theirs = shopTickets(pg.db, other, store);
    const b = shopBills(pg, other, new OwnBills(store, settings, () => NOW));
    await b.confirmFirst('9000010', BY); // the same first number: the counters are the shops' own
    const N = 12;
    const mine: number[] = [];
    const its: number[] = [];
    for (let i = 0; i < N; i++) {
      mine.push(await ticket());
      its.push((await theirs.create(JANE)).id);
    }
    const bills = await Promise.all([
      ...mine.map((id) => own.approve(id, 1, BY, NOW).then((x) => ['mine', id, x.invoice_no] as const)),
      ...its.map((id) => b.approve(id, 1, BY, NOW).then((x) => ['its', id, x.invoice_no] as const)),
    ]);
    const run = Array.from({ length: N }, (_, i) => String(9000010 + i));
    for (const who of ['mine', 'its']) {
      const nos = bills.filter((x) => x[0] === who).map((x) => x[2]);
      expect(nos.sort()).toEqual(run); // every number once, none skipped
    }
    expect(await counter()).toEqual({ next_no: 9000010 + N });
    expect(await pg.db.withShop(other, (q) => q.one('SELECT next_no FROM own_bill_counter'))).toEqual({ next_no: 9000010 + N });
    // each number is the bill of that shop's own ticket
    for (const [who, id, no] of bills) {
      const got = who === 'mine' ? await own.latest(no) : await b.latest(no);
      expect(got?.ticket_id).toBe(id);
      expect((who === 'mine' ? await tickets.get(id) : await theirs.get(id))?.status).toBe('filled');
    }
  });
});

describe('fix', () => {
  beforeEach(() => own.confirmFirst('9000010', BY));

  it('stores revision 2 under the same number and date; revision 1 is never changed', async () => {
    const id = await ticket();
    const first = await own.approve(id, 1, BY, NOW);
    const stored1 = there((await revisions())[0]).snapshot;
    const lines = [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 60 }];
    const fixed = await own.fix('9000010', { first: 'john', plate: 'tst-0001', lines }, 2, 'admin#2', LATER);
    expect(fixed).toMatchObject({
      invoice_no: '9000010',
      revision: 2,
      date: first.date,
      time: first.time,
      customer: { first: 'JOHN', last: 'DOE' },
      vehicle: { plate: 'TST-0001' },
    });
    const t = await stored(id);
    expect(fixed.amounts).toEqual(billAmounts({ lines: t.lines, deposits: t.deposits }));
    expect(fixed.amounts.labor).toBe(6000);
    const revs = await revisions();
    expect(revs.map((r) => [r.revision, r.by, r.at])).toEqual([
      [1, BY, '2026-11-23T14:22:05'],
      [2, 'admin#2', '2026-11-24T09:05:00'],
    ]);
    expect(there(revs[0]).snapshot).toBe(stored1);
    expect(await finals()).toMatchObject([
      { ticket_id: id, invoice_no: '9000010', source: 'ours', labor: 6000, total: fixed.amounts.total, version: 2 },
    ]);
    expect(await tickets.get(id)).toMatchObject({ status: 'filled', first: 'JOHN', version: 3 });
    expect(await counter()).toEqual({ next_no: 9000011 }); // no number used
    const got = await own.latest('9000010');
    expect(got).toEqual({
      bill: fixed,
      ticket_id: id,
      revisions: [
        { revision: 1, at: '2026-11-23T14:22:05', by: BY },
        { revision: 2, at: '2026-11-24T09:05:00', by: 'admin#2' },
      ],
    });
  });

  it('every revision stays readable as stored', async () => {
    const id = await ticket();
    const first = await own.approve(id, 1, BY, NOW);
    const fixed = await own.fix('9000010', { first: 'john' }, 2, 'admin#2', LATER);
    const list = [
      { revision: 1, at: '2026-11-23T14:22:05', by: BY },
      { revision: 2, at: '2026-11-24T09:05:00', by: 'admin#2' },
    ];
    expect(await own.revision('9000010', 1)).toEqual({ bill: first, revisions: list, ticket_id: id });
    expect((await own.revision('9000010', 2))?.bill).toEqual(fixed);
    expect(await own.revision('9000010', 3)).toBeNull();
    expect(await own.revision('9000099', 1)).toBeNull();
  });

  it("keeps revision 1's shop details, notice and rule, even after the settings changed", async () => {
    const first = await own.approve(await ticket(), 1, BY, NOW);
    const other = { name: 'OTHER NAME', address: ['2 ELSEWHERE RD'], phone: '(555)010-0002', hours: 'SAT 9-1' };
    const rule = { ...SHOP1_RULE, taxRateBp: 900 };
    await inShop((q) => settings.setOwnerFields(q, { ...other, billNotice: 'OTHER NOTICE', rule }, '2026-11-24T09:00:00'));
    const fixed = await own.fix(first.invoice_no, { first: 'john' }, 2, BY, LATER);
    expect(fixed.shop).toEqual(first.shop);
    expect(fixed.shop).toEqual({ ...SHOP, notice: NOTICE });
    expect([fixed.rule, fixed.amounts]).toEqual([SHOP1_RULE, first.amounts]);
    const next = await own.approve(await ticket(), 1, BY, NOW); // a new bill takes the settings of now
    expect([next.shop, next.rule]).toEqual([{ ...other, notice: 'OTHER NOTICE' }, rule]);
  });

  it('a stale version or a bad edit stores nothing; an unknown number is 404', async () => {
    const id = await ticket();
    await own.approve(id, 1, BY, NOW);
    expect(await thrown(own.fix('9000010', { first: 'john' }, 1, BY, LATER))).toBeInstanceOf(Stale);
    await thrown(own.fix('9000010', { lines: [] }, 2, BY, LATER)); // keep at least one line
    await thrown(own.fix('9000010', { mechanic: '' }, 2, BY, LATER));
    expect(await thrown(own.fix('9000099', { first: 'john' }, 2, BY, LATER))).toBeInstanceOf(NotFound);
    expect(await revisions()).toHaveLength(1);
    expect(await tickets.get(id)).toMatchObject({ first: 'JANE', version: 2 });
    expect(await own.latest('9000099')).toBeNull();
  });

  it('refuses a billed ticket whose stored lines became damaged', async () => {
    const id = await ticket();
    await own.approve(id, 1, BY, NOW);
    await rawData(id, (d) => (d['lines'] = [{ desc: 'PADS', qty: 1, price: -1, labor: null, code: '', id: 1 }]));
    expect(await thrown(own.fix('9000010', { first: 'john' }, 2, BY, LATER))).toBeInstanceOf(BadInput);
    expect(await revisions()).toHaveLength(1);
  });
});

describe('delete', () => {
  beforeEach(() => own.confirmFirst('9000010', BY));
  const deletions = (): Promise<Record<string, unknown>[]> =>
    inShop((q) => q.rows('SELECT invoice_no, ticket_id, deleted_at, deleted_by, total, reason FROM own_bill_deletions'));

  it('removes the bill and all its revisions and puts the ticket back to approved', async () => {
    const id = await ticket();
    await own.approve(id, 1, BY, NOW);
    await own.fix('9000010', { first: 'john' }, 2, BY, LATER);
    const before = await stored(id);
    expect(await revisions()).toHaveLength(2);
    const t = await own.remove('9000010', 3, 'no sale', 'admin#2', LATER);
    expect(t).toMatchObject({ id, status: 'approved', version: 4, back_note: '' });
    expect(t.lines).toEqual(before.lines);
    expect(t.deposits).toEqual(before.deposits);
    expect(await stored(id)).toMatchObject({ status: 'approved', version: 4, first: 'JOHN' });
    expect(await finals()).toEqual([]);
    expect(await revisions()).toEqual([]);
    expect(await own.latest('9000010')).toBeNull();
    expect(await own.ofTicket(id)).toBeNull();
    expect(await deletions()).toEqual([
      { invoice_no: '9000010', ticket_id: id, deleted_at: '2026-11-24T09:05:00', deleted_by: 'admin#2', total: 23856, reason: 'no sale' },
    ]);
  });

  it('a deleted newest number is never issued again, even with the counter set back', async () => {
    await own.approve(await ticket(), 1, BY, NOW);
    await own.remove('9000010', 2, '', BY, NOW);
    expect(await own.firstNumber()).toMatchObject({ proposed: '9000011' });
    await inShop((q) => q.run('UPDATE own_bill_counter SET next_no = 9000010'));
    expect((await own.approve(await ticket(), 1, BY, NOW)).invoice_no).toBe('9000011');
    await own.remove('9000011', 2, '', BY, NOW);
    expect((await own.approve(await ticket(), 1, BY, NOW)).invoice_no).toBe('9000012'); // the counter as approve left it
  });

  it('delete then approve the same ticket gives a new number', async () => {
    const id = await ticket();
    await own.approve(id, 1, BY, NOW);
    await own.remove('9000010', 2, '', BY, NOW);
    const again = await own.approve(id, 3, BY, LATER);
    expect(again).toMatchObject({ invoice_no: '9000011', revision: 1, date: '2026-11-24' });
    expect(await finals()).toMatchObject([{ ticket_id: id, invoice_no: '9000011', source: 'ours' }]);
    expect((await revisions()).map((r) => [r.invoice_no, r.revision])).toEqual([['9000011', 1]]);
  });

  it('a stale version changes nothing', async () => {
    const id = await ticket();
    await own.approve(id, 1, BY, NOW);
    expect(await thrown(own.remove('9000010', 1, '', BY, NOW))).toBeInstanceOf(Stale);
    expect(await finals()).toHaveLength(1);
    expect(await revisions()).toHaveLength(1);
    expect(await deletions()).toEqual([]);
    expect(await stored(id)).toMatchObject({ status: 'filled', version: 2 });
  });

  it('two deletes: the second is 404 and one note is written, at once too', async () => {
    await own.approve(await ticket(), 1, BY, NOW);
    await own.approve(await ticket(), 1, BY, NOW);
    await own.remove('9000010', 2, '', BY, NOW);
    expect(await thrown(own.remove('9000010', 3, '', BY, NOW))).toBeInstanceOf(NotFound);
    const own2 = shopBills(pg, shopId, new OwnBills(store, settings, () => NOW));
    const got = await Promise.allSettled([own2.remove('9000011', 2, '', BY, NOW), own.remove('9000011', 2, '', BY, NOW)]);
    expect(got.map((g) => g.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((got.find((g) => g.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(NotFound);
    expect((await deletions()).map((d) => d['invoice_no']).sort()).toEqual(['9000010', '9000011']);
  });

  it('the note: newest first, the total in cents, the reason trimmed', async () => {
    await own.approve(await ticket(), 1, BY, NOW);
    await own.approve(await ticket(), 1, BY, NOW);
    await own.remove('9000010', 2, '  test bill  ', BY, NOW);
    await own.remove('9000011', 2, '', 'admin#2', LATER);
    expect(await own.deletions()).toEqual([
      { invoice_no: '9000011', ticket_id: expect.any(Number), deleted_at: '2026-11-24T09:05:00', deleted_by: 'admin#2', total: 23856, reason: '' },
      { invoice_no: '9000010', ticket_id: expect.any(Number), deleted_at: '2026-11-23T14:22:05', deleted_by: BY, total: 23856, reason: 'test bill' },
    ]);
  });

  it('the note: two deleted in the same second list the later delete first', async () => {
    for (let i = 0; i < 3; i++) await own.approve(await ticket(), 1, BY, NOW);
    await own.remove('9000011', 2, '', BY, NOW);
    await own.remove('9000012', 2, '', BY, NOW);
    await own.remove('9000010', 2, '', BY, NOW);
    expect((await own.deletions()).map((d) => d.invoice_no)).toEqual(['9000010', '9000012', '9000011']);
  });

  it('the reason: at most 200 characters, no control characters', async () => {
    const id = await ticket();
    await own.approve(id, 1, BY, NOW);
    for (const bad of ['x'.repeat(201), 'no\tsale', 'no sale\n', 'a\x7fb'])
      expect(await thrown(own.remove('9000010', 2, bad, BY, NOW))).toBeInstanceOf(BadInput);
    expect(await finals()).toHaveLength(1);
    expect((await own.remove('9000010', 2, ` ${'x'.repeat(200)} `, BY, NOW)).status).toBe('approved');
  });

  it("refuses (409) unless the bill's ticket is filled, changing nothing", async () => {
    const id = await ticket();
    await own.approve(id, 1, BY, NOW);
    for (const status of ['approved', 'deleted']) {
      await inShop((q) => q.run('UPDATE tickets SET status = $1 WHERE id = $2', [status, id]));
      expect(await thrown(own.remove('9000010', 2, '', BY, NOW))).toBeInstanceOf(Refused);
    }
    expect(await finals()).toHaveLength(1);
    expect(await revisions()).toHaveLength(1);
    expect(await deletions()).toEqual([]);
  });

  it("refuses (409) a final whose total is missing, rather than note $0", async () => {
    const id = await ticket();
    await own.approve(id, 1, BY, NOW);
    await inShop((q) => q.run('UPDATE invoice_finals SET total = NULL WHERE ticket_id = $1', [id]));
    const e = await thrown(own.remove('9000010', 2, '', BY, NOW));
    expect(e).toBeInstanceOf(Refused);
    expect(e.message).toBe("this bill's total is missing");
    expect(await stored(id)).toMatchObject({ status: 'filled', version: 2 });
    expect(await revisions()).toHaveLength(1);
    expect(await deletions()).toEqual([]);
  });

  it('refuses a number that is not ours: a typed final, an InvoMax bill, an unknown one (404)', async () => {
    const f = await ticket();
    await tickets.save({ ...(await stored(f)), status: 'filled' }, 1);
    await typed(f, '9000009');
    expect(await thrown(own.remove('9000009', 2, '', BY, NOW))).toBeInstanceOf(NotFound);
    expect(await thrown(own.remove('9000001', 1, '', BY, NOW))).toBeInstanceOf(NotFound);
    expect(await thrown(own.remove('9000099', 1, '', BY, NOW))).toBeInstanceOf(NotFound);
    expect(await finals()).toHaveLength(1);
    expect(await deletions()).toEqual([]);
  });

  it("never sees another shop's bill of the same number", async () => {
    const id = await ticket();
    await own.approve(id, 1, BY, NOW);
    const other = await pg.shop();
    const theirs = shopBills(pg, other, new OwnBills(store, settings, () => NOW));
    expect(await theirs.latest('9000010')).toBeNull();
    expect(await theirs.ofTicket(id)).toBeNull();
    expect(await thrown(theirs.fix('9000010', { first: 'john' }, 2, BY, LATER))).toBeInstanceOf(NotFound);
    expect(await thrown(theirs.remove('9000010', 2, '', BY, NOW))).toBeInstanceOf(NotFound);
    expect(await theirs.deletions()).toEqual([]);
    expect(await own.latest('9000010')).toMatchObject({ ticket_id: id, revisions: [{ revision: 1 }] });
  });
});

describe('invoice_finals', () => {
  it("takes 'ours', keeps invoice_no unique within a shop (not across shops), and refuses any other source", async () => {
    const add = (shop: number, ticketId: number, no: string, source: string): Promise<number> =>
      pg.db.withShop(shop, (q) =>
        q.run(
          `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by)
           VALUES (current_setting('app.shop_id')::int, $1, $2, $3, 'x', 'y')`,
          [ticketId, no, source],
        ),
      );
    await add(shopId, 8, '9000010', 'ours');
    expect((await thrown(add(shopId, 9, '9000010', 'typed'))).message).toMatch(/unique/);
    expect((await thrown(add(shopId, 9, '9000011', 'other'))).message).toMatch(/check constraint/);
    expect(await add(await pg.shop(), 8, '9000010', 'ours')).toBe(1);
  });
});

describe('in Bill history', () => {
  let s: TestServer;
  let sb: ShopBills;
  let st: ShopTickets;
  beforeEach(async () => {
    s = await makeServer();
    sb = shopBills(s.pgDb, s.shopId, s.deps.ownBills);
    st = s.tickets;
    await sb.confirmFirst('9000010', BY);
  });
  afterEach(() => s.close());

  it('Bill history lists every revision with when and who', async () => {
    const id = (await st.create(JANE)).id;
    await sb.approve(id, 1, BY, NOW);
    await sb.fix('9000010', { first: 'john' }, 2, 'admin#2', LATER);
    expect((await s.inShop((q) => s.deps.history.bill(q, `t${id}`)))?.own).toEqual({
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
  });

  it('Bill history dates our bill by its own day, not the day it was fixed', async () => {
    const id = (await st.create(JANE)).id;
    await sb.approve(id, 1, BY, NOW);
    await sb.fix('9000010', { first: 'john' }, 2, BY, LATER);
    await s.inShop((q) =>
      // the ticket saved on a later day
      q.run(`UPDATE tickets SET updated = $2, data = jsonb_set(data, '{updated}', to_jsonb($2::text)) WHERE id = $1`, [
        id,
        '2026-12-02T10:00:00',
      ]),
    );
    const search = (from: string, to: string) => s.inShop((q) => s.deps.history.search(q, { from, to }));
    const day = (await search('2026-11-23', '2026-11-23')).rows.filter((r) => r.ticket_id === id);
    expect(day).toMatchObject([{ key: `t${id}`, date: '2026-11-23', invoice_no: '9000010' }]);
    expect((await search('2026-12-02', '2026-12-02')).rows.filter((r) => r.ticket_id === id)).toEqual([]);
  });

  it('the deleted bill leaves Bill history (the ticket is approved, not filled)', async () => {
    const id = (await st.create(JANE)).id;
    await sb.approve(id, 1, BY, NOW);
    const h = s.deps.history;
    // listed while it is there, so that it is gone after the delete means something
    expect((await s.inShop((q) => h.search(q, { from: '2026-11-23', to: '2026-11-23' }))).rows.filter((r) => r.ticket_id === id)).toHaveLength(1);
    expect((await s.inShop((q) => h.bill(q, `t${id}`)))?.own?.invoice_no).toBe('9000010');
    await sb.remove('9000010', 2, '', BY, NOW);
    expect((await s.inShop((q) => h.search(q, { from: '2026-11-23', to: '2026-11-23' }))).rows.filter((r) => r.ticket_id === id)).toEqual([]);
    expect((await s.inShop((q) => h.bill(q, `t${id}`)))?.own ?? null).toBeNull();
  });
});

describe('the /api/own-bills routes', () => {
  let s: TestServer;
  beforeEach(async () => {
    s = await makeServer();
  });
  afterEach(() => s.close());

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type J = any;
  /** The shop's row count of `table`. */
  const count = (table: string): Promise<unknown> => s.inShop((q) => q.one(`SELECT count(*)::int AS n FROM ${table}`));
  const desk = async (extra: Record<string, unknown> = {}): Promise<{ a: string; id: number }> => {
    const a = await s.admin();
    const t = (await s.call('/api/tickets', { ...JANE, ...extra }, a)).body as J;
    return { a, id: t.id as number };
  };
  it('own-bill routes answer with no ownBilling setting', async () => {
    const a = await s.admin();
    const r = await s.call('/api/own-bills/first-number', undefined, a);
    expect(r.status).toBe(200);
  });

  it('are 401 signed out', async () => {
    const { id } = await desk();
    const asked: Array<[string, unknown]> = [
      ['/api/own-bills/first-number', undefined],
      ['/api/own-bills/first-number', { invoice_no: '9000010' }],
      [`/api/tickets/${id}/bill`, { version: 1 }],
      ['/api/own-bills/9000010', undefined],
      ['/api/own-bills/9000010/fix', { version: 1, fields: {} }],
      [`/api/own-bills/by-ticket/${id}`, undefined],
    ];
    for (const [path, body] of asked) expect([path, (await s.call(path, body)).status]).toEqual([path, 401]);
  });

  it('are the admin\'s: 403 for a mechanic', async () => {
    const m = await s.tech('Al Fixit');
    expect((await s.call('/api/own-bills/first-number', undefined, m)).status).toBe(403);
    expect((await s.call('/api/own-bills/first-number', { invoice_no: '9000010' }, m)).status).toBe(403);
    expect((await s.call('/api/tickets/1/bill', { version: 1 }, m)).status).toBe(403);
    expect((await s.call('/api/own-bills/9000010', undefined, m)).status).toBe(403);
    expect((await s.call('/api/own-bills/9000010/fix', { version: 1, fields: {} }, m)).status).toBe(403);
    expect((await s.call('/api/own-bills/by-ticket/1', undefined, m)).status).toBe(403);
  });

  it("by-ticket: a ticket's own bill number (200), else 404", async () => {
    const { a, id } = await desk();
    expect((await s.call(`/api/own-bills/by-ticket/${id}`, undefined, a)).status).toBe(404); // not billed yet
    await s.call('/api/own-bills/first-number', { invoice_no: '9000010' }, a);
    expect((await s.call(`/api/tickets/${id}/bill`, { version: 1 }, a)).status).toBe(201);
    const got = await s.call(`/api/own-bills/by-ticket/${id}`, undefined, a);
    expect([got.status, got.body]).toEqual([200, { invoice_no: '9000010' }]);
    expect((await s.call('/api/own-bills/by-ticket/999', undefined, a)).status).toBe(404);
    expect((await s.call('/api/own-bills/by-ticket/abc', undefined, a)).status).toBe(404);
    // a filled ticket whose final is not ours (here: no bill in InvoMax) is 404 too
    const other = await desk();
    await s.call(`/api/tickets/${other.id}/move`, { version: 1, to: 'approved' }, a);
    expect((await s.call(`/api/tickets/${other.id}/move`, { version: 2, to: 'filled' }, a)).status).toBe(200);
    await s.inShop((q) =>
      q.run(
        `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by)
         VALUES (current_setting('app.shop_id')::int, $1, NULL, 'none', '2026-11-21T09:00:00', 'admin#1')`,
        [other.id],
      ),
    );
    expect((await s.call(`/api/own-bills/by-ticket/${other.id}`, undefined, a)).status).toBe(404);
  });

  it('proposes above the old bills, refuses a number at or below them; once confirmed, GET only reports', async () => {
    const oldBill = (no: string): Promise<void> => {
      const d = new Date();
      const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return seedLegacy(s.pg, s.shopId, [{ no, date: today, name: 'JANE DOE', phone: '', plate: '', vehicle: '', total: 0, lines: [] }], {
        vehicles: null,
      });
    };
    await oldBill('9000007');
    const a = await s.admin();
    const g = await s.call('/api/own-bills/first-number', undefined, a);
    expect([g.status, g.body]).toEqual([
      200,
      { confirmed: false, proposed: '9000008', from: { source: 'invomax', invoice_no: '9000007', date: (g.body as J).from?.date, ticket_id: null } },
    ]);
    expect((g.body as J).from.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await oldBill('9000008'); // an old bill at the proposed number: the POST sees it
    const low = await s.call('/api/own-bills/first-number', { invoice_no: '9000008' }, a);
    expect(low.status).toBe(400);
    expect((await s.call('/api/own-bills/first-number', { invoice_no: 'abc' }, a)).status).toBe(400);
    const ok = await s.call('/api/own-bills/first-number', { invoice_no: '9000020' }, a);
    expect(ok.status).toBe(204);
    expect((await s.call('/api/own-bills/first-number', undefined, a)).body).toMatchObject({ confirmed: true, proposed: '9000020' });
    expect((await s.call('/api/own-bills/first-number', { invoice_no: '9000030' }, a)).status).toBe(409);
  });

  it('a new shop (no old bills): the proposed first number is accepted by the confirm route', async () => {
    const a = await s.admin();
    const g = await s.call('/api/own-bills/first-number', undefined, a);
    expect(g.body).toMatchObject({ confirmed: false, proposed: '1000000', from: { source: 'none' } });
    const ok = await s.call('/api/own-bills/first-number', { invoice_no: (g.body as J).proposed }, a);
    expect(ok.status).toBe(204);
    expect((await s.call('/api/own-bills/first-number', undefined, a)).body).toMatchObject({ confirmed: true, proposed: '1000000' });
  });

  it('bill: 428 before the confirm, 400 without a mechanic, 201 in dollars, then 409 with its number', async () => {
    const { a, id } = await desk();
    const early = await s.call(`/api/tickets/${id}/bill`, { version: 1 }, a);
    expect(early.status).toBe(428);
    expect((await s.call('/api/own-bills/first-number', { invoice_no: '9000010' }, a)).status).toBe(204);
    const none = await desk({ mechanic: '' });
    const nm = await s.call(`/api/tickets/${none.id}/bill`, { version: 1 }, a);
    expect([nm.status, typeof (nm.body as J).error]).toEqual([400, 'string']);
    expect((await s.call(`/api/tickets/${id}/bill`, { version: 'x' }, a)).status).toBe(400);
    expect((await s.call('/api/tickets/999/bill', { version: 1 }, a)).status).toBe(404);

    const r = await s.call(`/api/tickets/${id}/bill`, { version: 1 }, a);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      invoice_no: '9000010',
      revision: 1,
      customer: { first: 'JANE', last: 'DOE', phone: '(555)010-0000' },
      labor: [
        { desc: 'Remove & Install: BRAKE PADS', amount: 50 },
        { desc: 'DIAGNOSTIC', amount: 55 },
      ],
      parts: [
        { desc: 'BRAKE PADS', qty: 1, price: 100, total: 100 },
        { desc: 'OIL FILTER', qty: 2, price: 7.5, total: 15 },
      ],
      amounts: { parts: 115, labor: 105, supplies: 11, tax: 7.56, total: 238.56, deposit: 20, balance: 218.56 },
    });
    const again = await s.call(`/api/tickets/${id}/bill`, { version: 1 }, a);
    expect([again.status, (again.body as J).invoice_no]).toEqual([409, '9000010']);

    // stale: 409 with the stored ticket, as the ticket routes
    const other = await desk();
    await s.call(`/api/tickets/${other.id}`, { version: 1, notes: 'phone' }, a);
    const stale = await s.call(`/api/tickets/${other.id}/bill`, { version: 1 }, a);
    expect([stale.status, (stale.body as J).ticket?.version]).toEqual([409, 2]);
  });

  it("a ticket with our bill can't be deleted (409), for the admin or its mechanic", async () => {
    const { a, id } = await desk();
    await s.call('/api/own-bills/first-number', { invoice_no: '9000010' }, a);
    expect((await s.call(`/api/tickets/${id}/bill`, { version: 1 }, a)).status).toBe(201);
    const del = await s.call(`/api/tickets/${id}/delete`, { version: 2 }, a);
    expect(del.status).toBe(409);
    expect((del.body as J).error).toMatch(/#9000010.*Fix bill/);
    expect((del.body as J).ticket).toMatchObject({ id, status: 'filled', version: 2 });
    expect((await s.tickets.get(id))?.status).toBe('filled');
    const other = await desk(); // a ticket with no bill of ours still deletes
    expect((await s.call(`/api/tickets/${other.id}/delete`, { version: 1 }, a)).status).toBe(200);
  });

  it('read and fix: the latest revision in dollars, its list, then a fix under the same number', async () => {
    const { a, id } = await desk();
    await s.call('/api/own-bills/first-number', { invoice_no: '9000010' }, a);
    const bill = (await s.call(`/api/tickets/${id}/bill`, { version: 1 }, a)).body as J;
    const got = await s.call('/api/own-bills/9000010', undefined, a);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ bill, ticket_id: id, revisions: [{ revision: 1 }] });
    expect((await s.call('/api/own-bills/9000099', undefined, a)).status).toBe(404);
    expect((await s.call('/api/own-bills/abc', undefined, a)).status).toBe(404);

    const lines = [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 60 }];
    const fixed = await s.call('/api/own-bills/9000010/fix', { version: 2, fields: { first: 'john', lines } }, a);
    expect(fixed.status).toBe(200);
    expect(fixed.body).toMatchObject({
      invoice_no: '9000010',
      revision: 2,
      date: bill.date,
      time: bill.time,
      customer: { first: 'JOHN' },
      amounts: { labor: 60 },
    });
    const stale = await s.call('/api/own-bills/9000010/fix', { version: 2, fields: { first: 'x' } }, a);
    expect([stale.status, (stale.body as J).ticket?.version]).toEqual([409, 3]);
    const badMech = await s.call('/api/own-bills/9000010/fix', { version: 3, fields: { mechanic: 'Nobody Here' } }, a);
    expect(badMech.status).toBe(400);
    expect((await s.call('/api/own-bills/9000010/fix', { version: 3, fields: 'x' }, a)).status).toBe(400);
    expect((await s.call('/api/own-bills/9000099/fix', { version: 3, fields: {} }, a)).status).toBe(404);
    const after = (await s.call('/api/own-bills/9000010', undefined, a)).body as J;
    expect(after.revisions.map((r: J) => r.revision)).toEqual([1, 2]);
    expect(after.bill.customer.first).toBe('JOHN');
    // an earlier revision, read-only, as it was stored
    const was = await s.call('/api/own-bills/9000010?rev=1', undefined, a);
    expect([was.status, (was.body as J).bill]).toEqual([200, bill]);
    expect((was.body as J).revisions.map((r: J) => r.revision)).toEqual([1, 2]);
    expect(((await s.call('/api/own-bills/9000010?rev=2', undefined, a)).body as J).bill.customer.first).toBe('JOHN');
    expect((await s.call('/api/own-bills/9000010?rev=3', undefined, a)).status).toBe(404);
    expect((await s.call('/api/own-bills/9000010?rev=0', undefined, a)).status).toBe(400);
    expect((await s.call('/api/own-bills/9000010?rev=x', undefined, a)).status).toBe(400);
  });

  describe('delete a bill', () => {
    /** DELETE with a JSON body (Node's client sends a DELETE body only with its Content-Length, as browsers do). */
    const del = (path: string, data?: unknown, cookie?: string): ReturnType<TestServer['call']> => {
      const body = data === undefined ? undefined : Buffer.from(JSON.stringify(data));
      return send(s.base, 'DELETE', path, body, {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': String(body.length) } : {}),
      });
    };
    /** Own billing on, the first number confirmed, one ticket billed as 9000010 (its version now 2). */
    const billed = async (): Promise<{ a: string; id: number }> => {
      const d = await desk();
      expect((await s.call('/api/own-bills/first-number', { invoice_no: '9000010' }, d.a)).status).toBe(204);
      expect((await s.call(`/api/tickets/${d.id}/bill`, { version: 1 }, d.a)).status).toBe(201);
      return d;
    };

    it('removes the bill and its revisions and puts the ticket back to approved (200 {ticket})', async () => {
      const { a, id } = await billed();
      expect((await s.call('/api/own-bills/9000010/fix', { version: 2, fields: { first: 'john' } }, a)).status).toBe(200);
      const before = (await s.call(`/api/tickets/${id}`, undefined, a)).body as J;
      const r = await del('/api/own-bills/9000010', { version: 3 }, a);
      expect(r.status).toBe(200);
      const t = (r.body as J).ticket;
      expect(t).toMatchObject({ id, status: 'approved', version: 4, first: 'JOHN' });
      expect(t.lines).toEqual(before.lines);
      expect(t.deposits).toEqual(before.deposits);
      expect((await s.call('/api/own-bills/9000010', undefined, a)).status).toBe(404);
      expect((await s.call(`/api/own-bills/by-ticket/${id}`, undefined, a)).status).toBe(404);
      expect(await count('own_bill_revisions')).toEqual({ n: 0 });
      expect(await count('invoice_finals')).toEqual({ n: 0 });
      // the same ticket billed again gets a new number
      const again = await s.call(`/api/tickets/${id}/bill`, { version: 4 }, a);
      expect([again.status, (again.body as J).invoice_no]).toEqual([201, '9000011']);
    });

    it('the note: GET /api/own-bills/deleted, newest first, in dollars, the reason trimmed', async () => {
      const { a } = await billed();
      expect((await s.call('/api/own-bills/deleted', undefined, a)).body).toEqual({ deletions: [] });
      expect((await del('/api/own-bills/9000010', { version: 2, reason: '  customer said no  ' }, a)).status).toBe(200);
      const g = await s.call('/api/own-bills/deleted', undefined, a);
      expect(g.status).toBe(200);
      expect(g.body).toEqual({
        deletions: [
          {
            invoice_no: '9000010',
            ticket_id: expect.any(Number),
            deleted_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/),
            deleted_by: `admin#${String(s.ids[ADMIN])}`,
            total: 238.56,
            reason: 'customer said no',
          },
        ],
      });
    });

    it('the reason: 201 characters or a control character is 400; none is fine', async () => {
      const { a } = await billed();
      expect((await del('/api/own-bills/9000010', { version: 2, reason: 'x'.repeat(201) }, a)).status).toBe(400);
      expect((await del('/api/own-bills/9000010', { version: 2, reason: 'a\u0007b' }, a)).status).toBe(400);
      expect((await del('/api/own-bills/9000010', { version: 2, reason: 7 }, a)).status).toBe(400);
      expect((await del('/api/own-bills/9000010', { version: 'x' }, a)).status).toBe(400);
      expect((await del('/api/own-bills/9000010', { version: 2 }, a)).status).toBe(200);
      expect(((await s.call('/api/own-bills/deleted', undefined, a)).body as J).deletions[0].reason).toBe('');
    });

    it('bad bodies are 400 and change nothing; a null reason counts as none', async () => {
      const { a, id } = await billed();
      const raw = (body: string | undefined, type = 'application/json'): ReturnType<TestServer['call']> => {
        const b = body === undefined ? undefined : Buffer.from(body);
        return send(s.base, 'DELETE', '/api/own-bills/9000010', b, {
          Cookie: a,
          'Content-Type': type,
          ...(b ? { 'Content-Length': String(b.length) } : {}),
        });
      };
      const cases: Array<[string, string | undefined, string?]> = [
        ['no body', undefined],
        ['malformed JSON', '{"version": 2'],
        ['the wrong Content-Type', '{"version": 2}', 'text/plain'],
        ['version as a float', '{"version": 2.5}'],
        ['version null', '{"version": null}'],
        ['version missing', '{"reason": "no sale"}'],
        ['a JSON array', '[2]'],
      ];
      for (const [what, body, type] of cases) expect([what, (await raw(body, type)).status]).toEqual([what, 400]);
      expect((await s.tickets.get(id))?.status).toBe('filled');
      expect(await count('own_bill_deletions')).toEqual({ n: 0 });
      expect((await raw('{"version": 2, "reason": null}')).status).toBe(200);
      expect(((await s.call('/api/own-bills/deleted', undefined, a)).body as J).deletions[0].reason).toBe('');
    });

    it('a stale version changes nothing (409 with the ticket)', async () => {
      const { a, id } = await billed();
      const r = await del('/api/own-bills/9000010', { version: 1 }, a);
      expect([r.status, (r.body as J).ticket?.version, (r.body as J).ticket?.status]).toEqual([409, 2, 'filled']);
      expect((await s.call('/api/own-bills/9000010', undefined, a)).status).toBe(200);
      expect((await s.call('/api/own-bills/deleted', undefined, a)).body).toEqual({ deletions: [] });
      expect((await s.tickets.get(id))?.status).toBe('filled');
    });

    it('two deletes: the second is 404, one note', async () => {
      const { a } = await billed();
      const [x, y] = await Promise.all([
        del('/api/own-bills/9000010', { version: 2 }, a),
        del('/api/own-bills/9000010', { version: 2 }, a),
      ]);
      expect([x.status, y.status].sort()).toEqual([200, 404]);
      expect(await count('own_bill_deletions')).toEqual({ n: 1 });
    });

    it('refusals: 401 signed out, 403 for a mechanic, 404 for a number not ours', async () => {
      const { a, id } = await billed();
      const m = await s.tech('Al Fixit');
      expect((await del('/api/own-bills/9000010', { version: 2 }, m)).status).toBe(403);
      expect((await s.call('/api/own-bills/deleted', undefined, m)).status).toBe(403);
      expect((await del('/api/own-bills/9000010', { version: 2 })).status).toBe(401);
      expect((await s.call('/api/own-bills/deleted')).status).toBe(401);
      // a typed final's number
      const other = await desk();
      await s.call(`/api/tickets/${other.id}/move`, { version: 1, to: 'approved' }, a);
      await s.call(`/api/tickets/${other.id}/move`, { version: 2, to: 'filled' }, a);
      await s.inShop((q) =>
        q.run(
          `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by, parts, labor, supplies, tax, total)
           VALUES (current_setting('app.shop_id')::int, $1, '9000009', 'typed', '2026-11-20T10:00:00', 'admin#1', 0, 0, 0, 0, 0)`,
          [other.id],
        ),
      );
      expect((await del('/api/own-bills/9000009', { version: 3 }, a)).status).toBe(404);
      expect((await del('/api/own-bills/9000099', { version: 2 }, a)).status).toBe(404);
      expect((await del('/api/own-bills/abc', { version: 2 }, a)).status).toBe(404);
      expect((await s.tickets.get(id))?.status).toBe('filled');
      expect(await count('own_bill_deletions')).toEqual({ n: 0 });
    });

    it('the ticket can be deleted again once its bill is gone', async () => {
      const { a, id } = await billed();
      expect((await s.call(`/api/tickets/${id}/delete`, { version: 2 }, a)).status).toBe(409);
      expect((await del('/api/own-bills/9000010', { version: 2 }, a)).status).toBe(200);
      const r = await s.call(`/api/tickets/${id}/delete`, { version: 3 }, a);
      expect([r.status, (r.body as J).status]).toEqual([200, 'deleted']);
    });
  });
});
