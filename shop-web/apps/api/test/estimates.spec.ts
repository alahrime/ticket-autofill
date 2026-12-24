// Estimates: a ticket with status 'estimate' that prints but counts for nothing (no board, search, tax report or
// technician) until Approve & print makes it one of our bills, noted as previously an estimate. Made-up data only.
import { purgeable } from '@shop/domain';
import type { Q } from '@shop/pg';
import { AlreadyBilled } from '../src/errors';
import { CAR, makeServer, type TestServer } from './helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;
let s: TestServer;
let a: string;
const LINES = [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }]; // supplies 7.50, tax 6.45, total 163.95

const get = async (path: string, who = a): Promise<J> => (await s.call(path, undefined, who)) as J;
const post = async (path: string, data: unknown, who = a): Promise<J> => (await s.call(path, data, who)) as J;
/** A new estimate through the API -> its ticket. */
async function estimate(extra: J = {}): Promise<J> {
  const r = await post('/api/tickets', { ...CAR, lines: LINES, ...extra, estimate: true });
  expect([r.status, r.body.error]).toEqual([200, undefined]);
  return r.body;
}
const confirmed = (next = 9000010): Promise<number> =>
  s.inShop((q) =>
    q.run("INSERT INTO own_bill_counter (shop_id, next_no, confirmed_at, confirmed_by) VALUES (current_setting('app.shop_id')::int, $1, '', '')", [next]),
  );
/** Ticket `id`'s stored version. */
const version = async (id: number): Promise<number | undefined> => (await s.tickets.get(id))?.version;
/** The shop's next own number (undefined before the confirm). */
const nextNo = async (): Promise<number | undefined> =>
  (await s.inShop((q) => q.one<{ next_no: number }>('SELECT next_no FROM own_bill_counter')))?.next_no;
/** The shop's finals (our bills and typed ones). */
const finals = (): Promise<{ ticket_id: number; invoice_no: string }[]> =>
  s.inShop((q) => q.rows('SELECT ticket_id, invoice_no FROM invoice_finals ORDER BY invoice_no'));
const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

beforeEach(async () => {
  s = await makeServer();
  a = await s.admin();
});
afterEach(() => s.close());

describe('an open estimate', () => {
  it('is listed newest first with its number and its total, tax and supplies in', async () => {
    const one = await estimate();
    const two = await estimate({ first: 'John', lines: [] });
    expect(one.status).toBe('estimate');
    const r = await get('/api/estimates');
    expect(r.body.estimates).toEqual([
      expect.objectContaining({ id: two.id, no: `E-${two.id}`, name: 'JOHN TESTCASE', total: 0 }),
      { id: one.id, no: `E-${one.id}`, date: today(), name: 'JANE TESTCASE', phone: '5550100000', vehicle: '2019 CADILLAC XT5', plate: 'TST-0001', total: 163.95 },
    ]);
  });

  it('gives its printout as a bill would be, with no technician needed', async () => {
    const t = await estimate();
    const r = await get(`/api/estimates/${t.id}`);
    expect(r.status).toBe(200);
    expect(r.body.ticket_id).toBe(t.id);
    expect(r.body.bill).toMatchObject({
      invoice_no: `E-${t.id}`,
      date: today(),
      mechanic: '',
      amounts: { parts: 100, labor: 50, supplies: 7.5, tax: 6.45, total: 163.95 },
    });
  });

  it('is on no board, in no search and in no tax report', async () => {
    const t = await estimate();
    expect((await get('/api/tickets')).body.tickets).toEqual([]);
    expect((await get('/api/tickets?status=waiting,working,review,approved,filled')).body.tickets).toEqual([]);
    expect((await get('/api/tickets?status=estimate')).body.tickets).toHaveLength(1);
    expect((await get('/api/invoices?name=testcase')).body.rows).toEqual([]);
    expect((await get(`/api/invoices/t${t.id}`)).status).toBe(404);
    expect((await get(`/api/reports/tax?from=${today()}&to=${today()}`)).body.bills).toEqual([]);
  });

  it('is hidden from technicians, even one named on it', async () => {
    const t = await estimate({ mechanic: 'Al Fixit' });
    const al = await s.tech('Al Fixit');
    expect((await get('/api/tickets', al)).body.tickets).toEqual([]);
    expect((await get('/api/tickets?status=estimate', al)).body.tickets).toEqual([]);
    expect((await get(`/api/tickets/${t.id}`, al)).status).toBe(404);
    expect((await get('/api/estimates', al)).status).toBe(403);
    expect((await get(`/api/estimates/${t.id}`, al)).status).toBe(403);
    expect((await post(`/api/tickets/${t.id}/delete`, { version: 1 }, al)).status).toBe(404);
    // a check-in can't make one
    expect((await post('/api/tickets', { ...CAR, estimate: true }, al)).body.status).toBe('waiting');
  });

  it('can be changed, but never moved on the board', async () => {
    let t = await estimate();
    t = (await post(`/api/tickets/${t.id}`, { version: t.version, odometer: '1234' })).body;
    expect([t.status, t.odometer]).toEqual(['estimate', '1234']);
    for (const to of ['waiting', 'working', 'review', 'approved', 'filled'])
      expect((await post(`/api/tickets/${t.id}/move`, { version: t.version, to, mechanic: 'Al Fixit' })).status).toBe(409);
  });

  it('takes no deposit when it is made', async () => {
    expect((await estimate({ deposits: [{ amount: 20, method: 'cash' }] })).deposits).toEqual([]);
  });

  it('only a real true makes one', async () => {
    expect((await post('/api/tickets', { ...CAR, estimate: 'no' })).body.status).toBe('waiting');
  });

  it('deleted: restored as an estimate, or removed for good after 14 days', async () => {
    const t = await estimate();
    const gone = (await post(`/api/tickets/${t.id}/delete`, { version: t.version })).body;
    expect((await get('/api/estimates')).body.estimates).toEqual([]);
    expect((await get(`/api/estimates/${t.id}`)).status).toBe(404);
    const stored = await s.tickets.get(t.id);
    if (!stored) throw new Error('missing');
    expect(purgeable(stored, new Date(Date.now() + 15 * 86_400_000))).toBe(true);
    expect((await post(`/api/tickets/${t.id}/restore`, { version: gone.version })).body.status).toBe('estimate');
  });

  it('a damaged one still lists, with no total, and its printout says why not', async () => {
    const t = await estimate();
    await s.inShop((q) =>
      q.run(`UPDATE tickets SET data = jsonb_set(data, '{lines}', '[{"desc":"X","qty":"bad","price":1}]'::jsonb) WHERE id = $1`, [t.id]),
    );
    const r = await get('/api/estimates');
    expect(r.body.estimates).toEqual([expect.objectContaining({ id: t.id, total: null })]);
    expect((await get(`/api/estimates/${t.id}`)).status).toBe(400);
  });
});

describe('the customer said yes', () => {
  /** An estimate with a technician and one more line, billed -> its ticket id and the bill. */
  async function billed(): Promise<{ id: number; bill: J }> {
    await confirmed();
    let t = await estimate();
    t = (await post(`/api/tickets/${t.id}`, { version: t.version, mechanic: 'Al Fixit', lines: [...t.lines, { desc: 'DIAGNOSTIC', labor: 55 }] })).body;
    const r = await post(`/api/tickets/${t.id}/bill`, { version: t.version });
    expect([r.status, r.body.error]).toEqual([201, undefined]);
    return { id: t.id, bill: r.body };
  }

  it('makes a normal bill, noted as previously an estimate, in search and in the tax report', async () => {
    const { id, bill } = await billed();
    const note = { no: `E-${id}`, date: today() };
    expect(bill).toMatchObject({ invoice_no: '9000010', date: today(), estimate: note });
    expect(bill.amounts.labor).toBe(105);
    expect((await get('/api/estimates')).body.estimates).toEqual([]);
    expect((await get(`/api/estimates/${id}`)).status).toBe(404);
    expect((await get('/api/invoices?name=testcase')).body.rows).toHaveLength(1);
    expect((await get(`/api/invoices/t${id}`)).body.own.estimate).toEqual(note);
    expect((await get(`/api/reports/tax?from=${today()}&to=${today()}`)).body.bills.map((b: J) => b.invoice_no)).toEqual(['9000010']);
  });

  it('a second press makes no second bill', async () => {
    const { id } = await billed();
    const r = await post(`/api/tickets/${id}/bill`, { version: await version(id) });
    expect([r.status, r.body.invoice_no]).toEqual([409, '9000010']);
  });

  it('needs a technician and the first number; refused, it stays an estimate', async () => {
    const t = await estimate({ mechanic: 'Al Fixit' });
    expect((await post(`/api/tickets/${t.id}/bill`, { version: t.version })).status).toBe(428);
    await confirmed();
    const none = await estimate();
    expect((await post(`/api/tickets/${none.id}/bill`, { version: none.version })).status).toBe(400);
    expect((await get('/api/estimates')).body.estimates).toHaveLength(2);
  });

  it('keeps the note through a fix, and when the bill is deleted and made again', async () => {
    const { id } = await billed();
    const note = { no: `E-${id}`, date: today() };
    const fixed = await post('/api/own-bills/9000010/fix', { version: await version(id), fields: { odometer: '99' } });
    expect(fixed.body).toMatchObject({ revision: 2, estimate: note });
    const v = (await version(id)) ?? 0;
    const back = await s.inShop((q) => s.deps.ownBills.remove(q, '9000010', v, '', 'admin#1', new Date()));
    expect(back.status).toBe('approved');
    const again = await post(`/api/tickets/${id}/bill`, { version: back.version });
    expect(again.body).toMatchObject({ invoice_no: '9000011', estimate: note });
  });

  it('a bill that was never an estimate says nothing about one', async () => {
    await confirmed();
    const t = (await post('/api/tickets', { ...CAR, mechanic: 'Al Fixit', lines: LINES })).body;
    const b = (await post(`/api/tickets/${t.id}/bill`, { version: t.version })).body;
    expect(b).not.toHaveProperty('estimate');
    expect((await get(`/api/invoices/t${t.id}`)).body.own.estimate).toBeNull();
  });
});

describe('under races and failures', () => {
  /** An estimate ready to bill (a technician named): its ticket. */
  async function ready(): Promise<J> {
    await confirmed();
    return estimate({ mechanic: 'Al Fixit' });
  }
  /** OwnBills.approve in its own shop transaction, as a request runs it, on `wrap(q)`. */
  const approve = (id: number, v: number, wrap: (q: Q) => Q = (q) => q) =>
    s.pg.withShop(s.shopId, (q) => s.deps.ownBills.approve(wrap(q), id, v, 'admin#1', new Date()));

  it('approving one estimate twice at once makes one bill and one invoice number', async () => {
    const t = await ready();
    const got = await Promise.allSettled([approve(t.id, t.version), approve(t.id, t.version)]);
    expect(got.map((g) => g.status).sort()).toEqual(['fulfilled', 'rejected']);
    const e = (got.find((g) => g.status === 'rejected') as PromiseRejectedResult).reason as AlreadyBilled;
    expect([e.constructor, e.invoice_no]).toEqual([AlreadyBilled, '9000010']);
    const bill = (got.find((g) => g.status === 'fulfilled') as PromiseFulfilledResult<J>).value;
    expect(bill).toMatchObject({ invoice_no: '9000010', estimate: { no: `E-${t.id}`, date: today() } });
    expect(await finals()).toEqual([{ ticket_id: t.id, invoice_no: '9000010' }]);
    expect(await s.inShop((q) => q.rows('SELECT invoice_no, revision FROM own_bill_revisions'))).toEqual([{ invoice_no: '9000010', revision: 1 }]);
    expect(await nextNo()).toBe(9000011); // moved by one
    expect((await s.tickets.get(t.id))?.status).toBe('filled');
    expect((await get('/api/estimates')).body.estimates).toEqual([]);
  });

  it('approving one estimate twice at once over HTTP: one 201, one 409 with the number', async () => {
    const t = await ready();
    const rs = await Promise.all([post(`/api/tickets/${t.id}/bill`, { version: t.version }), post(`/api/tickets/${t.id}/bill`, { version: t.version })]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(rs.find((r) => r.status === 409)?.body.invoice_no).toBe('9000010');
    expect(await finals()).toHaveLength(1);
    expect(await nextNo()).toBe(9000011);
  });

  it('an estimate approve that fails leaves it an estimate and uses no number', async () => {
    const t = await ready();
    // fails after the bill's invoice_finals row is in, as a dropped connection or a full disk would
    const failing = (q: Q): Q => ({
      ...q,
      run: async (sql, params) => {
        if (sql.includes('INSERT INTO own_bill_revisions')) {
          const mid = await q.rows("SELECT invoice_no FROM invoice_finals WHERE source = 'ours'");
          expect(mid).toEqual([{ invoice_no: '9000010' }]); // the bill was inserted before the failure
          throw new Error('revision insert failed');
        }
        return q.run(sql, params);
      },
    });
    await expect(approve(t.id, t.version, failing)).rejects.toThrow('revision insert failed');
    const after = await s.tickets.get(t.id);
    expect([after?.status, after?.version, after?.estimated]).toEqual(['estimate', t.version, undefined]);
    expect(await finals()).toEqual([]);
    expect(await s.inShop((q) => q.rows('SELECT 1 FROM own_bill_revisions'))).toEqual([]);
    expect(await nextNo()).toBe(9000010); // unchanged
    expect((await get('/api/estimates')).body.estimates.map((x: J) => x.id)).toEqual([t.id]);
    // pressed again, it takes the number the failure didn't use
    expect((await post(`/api/tickets/${t.id}/bill`, { version: t.version })).body).toMatchObject({ invoice_no: '9000010', estimate: { no: `E-${t.id}` } });
  });
});

describe('who can see an estimate', () => {
  it('a technician and another shop never see an estimate', async () => {
    const t = await estimate({ mechanic: 'Al Fixit', lines: [{ desc: 'FRONT PADS', code: 'FBP', qty: 1, price: 777.77 }] });
    const live = (await post('/api/tickets', { ...CAR, first: 'John' })).body;
    // A's technician, named on it: not in a list, not on the board, not by id
    const al = await s.tech('Al Fixit');
    expect((await get('/api/tickets', al)).body.tickets.map((x: J) => x.id)).toEqual([live.id]);
    for (const q of ['estimate', 'waiting,working,review,approved,filled,estimate', 'deleted'])
      expect((await get(`/api/tickets?status=${q}`, al)).body.tickets.map((x: J) => x.id)).not.toContain(t.id);
    expect((await get(`/api/tickets/${t.id}`, al)).status).toBe(404);
    expect((await get(`/api/estimates/${t.id}`, al)).status).toBe(403);
    // shop B's admin, with A's estimate id
    const shopB = await s.pgDb.shop('shop-b');
    await s.pg.withShop(shopB, (q) => s.accounts.add(q, 'Quillon Bexley', 'admin', 'made-up-pass-b'));
    const b = `sid=${await s.accounts.login(shopB, 'Quillon Bexley', 'made-up-pass-b', 'admin', '127.0.0.1')}`;
    expect((await get(`/api/estimates/${t.id}`, b)).status).toBe(404);
    expect((await get('/api/estimates', b)).body.estimates).toEqual([]);
    expect((await get(`/api/tickets/${t.id}`, b)).status).toBe(404);
    expect((await get('/api/tickets?status=estimate', b)).body.tickets).toEqual([]);
    // A's admin does see it: the 404s above are the wall, not a missing estimate
    expect((await get(`/api/estimates/${t.id}`)).status).toBe(200);
    // not in price suggestions while it is an estimate; billed, its price counts
    const sug = '/api/price-suggestions?code=FBP&year=2019&make=Cadillac&model=XT5&qty=1';
    expect(JSON.stringify((await get(sug)).body)).not.toContain('777.77');
    await confirmed();
    expect((await post(`/api/tickets/${t.id}/bill`, { version: t.version })).status).toBe(201);
    expect(JSON.stringify((await get(sug)).body)).toContain('777.77');
    expect(JSON.stringify((await get(sug, b)).body)).not.toContain('777.77');
  });
});
