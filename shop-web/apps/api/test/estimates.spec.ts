// Estimates: a ticket with status 'estimate' that prints but counts for nothing (no board, search, tax report or
// technician) until Approve & print makes it one of our bills, noted as previously an estimate. Made-up data only.
import { purgeable } from '@shop/domain';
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
const confirmed = (next = 9000010): void =>
  void s.db.prepare("INSERT INTO own_bill_counter (id, next_no, confirmed_at, confirmed_by) VALUES (1, ?, '', '')").run(next);
const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

beforeEach(async () => {
  s = await makeServer();
  s.config.ownBilling = true;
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
    expect((await get('/api/needs-bill')).body).not.toMatchObject([{ ticket_id: t.id }]);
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
    const stored = s.store.get(t.id);
    if (!stored) throw new Error('missing');
    expect(purgeable(stored, new Date(Date.now() + 15 * 86_400_000))).toBe(true);
    expect((await post(`/api/tickets/${t.id}/restore`, { version: gone.version })).body.status).toBe('estimate');
  });

  it('a damaged one still lists, with no total, and its printout says why not', async () => {
    const t = await estimate();
    s.db.prepare("UPDATE tickets SET data = json_set(data, '$.lines', json('[{\"desc\":\"X\",\"qty\":\"bad\",\"price\":1}]')) WHERE id = ?").run(t.id);
    const r = await get('/api/estimates');
    expect(r.body.estimates).toEqual([expect.objectContaining({ id: t.id, total: null })]);
    expect((await get(`/api/estimates/${t.id}`)).status).toBe(400);
  });

  it('own billing off: no estimates at all', async () => {
    const t = await estimate();
    s.config.ownBilling = false;
    expect((await get('/api/estimates')).status).toBe(404);
    expect((await get(`/api/estimates/${t.id}`)).status).toBe(404);
  });
});

describe('the customer said yes', () => {
  /** An estimate with a technician and one more line, billed -> its ticket id and the bill. */
  async function billed(): Promise<{ id: number; bill: J }> {
    confirmed();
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
    const r = await post(`/api/tickets/${id}/bill`, { version: s.store.get(id)?.version });
    expect([r.status, r.body.invoice_no]).toEqual([409, '9000010']);
  });

  it('needs a technician and the first number; refused, it stays an estimate', async () => {
    const t = await estimate({ mechanic: 'Al Fixit' });
    expect((await post(`/api/tickets/${t.id}/bill`, { version: t.version })).status).toBe(428);
    confirmed();
    const none = await estimate();
    expect((await post(`/api/tickets/${none.id}/bill`, { version: none.version })).status).toBe(400);
    expect((await get('/api/estimates')).body.estimates).toHaveLength(2);
  });

  it('keeps the note through a fix, and when the bill is deleted and made again', async () => {
    const { id } = await billed();
    const note = { no: `E-${id}`, date: today() };
    const fixed = await post('/api/own-bills/9000010/fix', { version: s.store.get(id)?.version, fields: { odometer: '99' } });
    expect(fixed.body).toMatchObject({ revision: 2, estimate: note });
    const back = s.deps.ownBills.remove('9000010', s.store.get(id)?.version ?? 0, '', 'admin#1', new Date());
    expect(back.status).toBe('approved');
    const again = await post(`/api/tickets/${id}/bill`, { version: back.version });
    expect(again.body).toMatchObject({ invoice_no: '9000011', estimate: note });
  });

  it('a bill that was never an estimate says nothing about one', async () => {
    confirmed();
    const t = (await post('/api/tickets', { ...CAR, mechanic: 'Al Fixit', lines: LINES })).body;
    const b = (await post(`/api/tickets/${t.id}/bill`, { version: t.version })).body;
    expect(b).not.toHaveProperty('estimate');
    expect((await get(`/api/invoices/t${t.id}`)).body.own.estimate).toBeNull();
  });
});
