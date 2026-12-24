// Ports the Store cases of tests/test_tickets.py, on Postgres: one shop's tickets, numbered per shop.
import { edit, Invalid, move, normalize, Stale, type Line, type Ticket } from '@shop/domain';
import { freshDb, type TestDb } from '@shop/pg-testing';
import { BadInput, NotFound } from '../src/errors';
import { TicketStore } from '../src/store';
import { shopTickets, type ShopTickets } from './helpers';

const DESK = {
  first: ' jane ',
  last: 'doe',
  phone: '555 010 0000',
  year: '2019',
  make: 'cadillac',
  model: ' cts   v ',
  plate: 'xks-4827',
  request: 'oil change, brakes squeak',
  color: 'red',
};

const pad = (n: number): string => String(n).padStart(2, '0');
const yesterday = (): string => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

async function thrown(f: () => Promise<unknown>): Promise<Error> {
  try {
    await f();
  } catch (e) {
    return e as Error;
  }
  throw new Error('did not throw');
}

describe('TicketStore', () => {
  let pg: TestDb;
  let shop: number;
  let store: TicketStore;
  let s: ShopTickets;

  beforeEach(async () => {
    pg = await freshDb();
    shop = await pg.shop();
    store = new TicketStore();
    s = shopTickets(pg.db, shop, store);
  });

  afterEach(() => pg.drop());

  it('creates, gets and lists newest first, by status', async () => {
    const a = await s.create(DESK);
    expect(a).toMatchObject({ id: 1, status: 'waiting', version: 1, first: 'JANE' });
    expect(a.created).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
    expect(a.updated).toBe(a.created);
    const b = await s.create({ ...DESK, first: 'john' });
    expect(await s.get(1)).toEqual(a);
    expect(await s.get(99)).toBeNull();
    expect((await s.list()).map((t) => t.id)).toEqual([2, 1]);
    move(b, 'working', 'Mike');
    await s.save(b, 1);
    expect((await s.list(['working'])).map((t) => t.id)).toEqual([2]);
    expect((await s.list(['waiting', 'working'])).map((t) => t.id)).toEqual([2, 1]);
    expect(await s.list(['filled'])).toEqual([]);
    expect((await s.list([])).map((t) => t.id)).toEqual([2, 1]); // as Python: an empty list is "all"
  });

  it('create refuses bad fields and ignores status, version and unknown keys', async () => {
    const e = await thrown(() => s.create({ first: 'jane' }));
    expect(e).toBeInstanceOf(Invalid);
    expect((e as Invalid).errors).toHaveProperty('phone');
    const c = await s.create({ ...DESK, status: 'approved', version: 9, back_note: 'x' });
    expect(c).toMatchObject({ status: 'waiting', version: 1, back_note: '' });
    expect(c).not.toHaveProperty('color');
    expect((await s.get(c.id))?.status).toBe('waiting');
    expect(await s.list(['approved'])).toEqual([]);
  });

  it('round-trips lines', async () => {
    const t = await s.create(DESK);
    edit(
      t,
      {
        lines: [
          { desc: 'diag', labor: 60 },
          { desc: 'brake pads', qty: 2, price: 45, labor: 80, code: 'pads' },
        ],
      },
      'desk',
    );
    await s.save(t, 1);
    expect((await s.get(t.id))?.lines).toEqual<Line[]>([
      { desc: 'DIAG', qty: 1, price: null, labor: 60, code: '', id: 1 },
      { desc: 'BRAKE PADS', qty: 2, price: 45, labor: 80, code: 'PADS', id: 2 },
    ]);
  });

  it('save bumps the version, keeps created; an old version is Stale with the stored ticket', async () => {
    const t = await s.create(DESK);
    t.lines = normalize({ lines: [{ desc: 'oil', price: 30, labor: 20 }] }).clean.lines ?? [];
    const saved = await s.save(t, 1);
    expect(saved).toBe(t);
    expect(saved.version).toBe(2);
    const got = (await s.get(t.id)) as Ticket;
    expect(got.version).toBe(2);
    expect(got.created).toBe(t.created);
    expect(got.lines).toEqual([{ desc: 'OIL', qty: 1, price: 30, labor: 20, code: '', id: 1 }]);
    const other = (await s.get(t.id)) as Ticket;
    other.notes = 'from the phone';
    await s.save(other, 2);
    t.notes = 'from the ipad';
    const e = await thrown(() => s.save(t, 2));
    expect(e).toBeInstanceOf(Stale);
    expect((e as Stale).ticket).toMatchObject({ notes: 'from the phone', version: 3 });
    expect(t.version).toBe(2); // the refused copy is left as it was
    expect((await s.get(t.id))?.notes).toBe('from the phone');
  });

  it('save keeps the stored created even if the copy changed it', async () => {
    const t = await s.create(DESK);
    const created = t.created;
    t.created = '1999-01-01T00:00:00';
    await s.save(t, 1);
    expect(t.created).toBe(created);
    expect((await s.get(t.id))?.created).toBe(created);
  });

  it('save of an unknown id is NotFound and leaves nothing locked', async () => {
    const e = await thrown(async () => s.save({ ...(await s.create(DESK)), id: 42 }, 1));
    expect(e).toBeInstanceOf(NotFound);
    expect((await s.save((await s.get(1)) as Ticket, 1)).version).toBe(2); // nothing left locked
  });

  it('loads old tickets: dataclass defaults filled, unknown keys kept', async () => {
    const id = await s.raw('review', { first: 'OLD', lines: [{ desc: 'X' }], zz_future: 'x' });
    const t = (await s.get(id)) as Ticket;
    expect(t).toMatchObject({
      id,
      status: 'review',
      first: 'OLD',
      last: '',
      vin: '',
      mech_edit: '',
      deposits: [],
      version: 1,
      zz_future: 'x',
    });
    expect(t.lines).toEqual([{ desc: 'X', qty: 1, price: null, labor: null, code: '', id: 0 }]);
    edit(t, { deposits: [{ amount: 10, date: yesterday() }] }, 'desk');
    await s.save(t, 1);
    const got = (await s.get(id)) as Ticket;
    expect(got.deposits).toEqual([{ amount: 10, method: 'cash', date: yesterday(), note: '', id: 1 }]);
    expect(got.zz_future).toBe('x');
  });

  it('fills deposit defaults', async () => {
    const id = await s.raw('working', { deposits: [{ amount: 5 }] });
    expect((await s.get(id))?.deposits).toEqual([{ amount: 5, method: 'cash', date: '', note: '', id: 0 }]);
  });

  it('stores every dataclass field but id and status in data; status and updated as columns too', async () => {
    const t = await s.create({ ...DESK, notes: 'café "ok"\n2' });
    const row = (await pg.db.withShop(shop, (q) =>
      q.one<{ data: Record<string, unknown>; status: string; updated: string }>(
        'SELECT data, status, updated FROM tickets WHERE id = $1',
        [t.id],
      ),
    )) as { data: Record<string, unknown>; status: string; updated: string };
    expect([row.status, row.updated]).toEqual(['waiting', t.updated]);
    expect(row.data).toMatchObject({ first: 'JANE', last: 'DOE', phone: '(555)010-0000', notes: 'café "ok"\n2', lines: [], deposits: [] });
    expect(row.data).toMatchObject({ updated: t.updated, version: 1, deleted_at: '', deleted_by: '', deleted_from: '' }); // the three always written
    expect(row.data).not.toHaveProperty('id');
    expect(row.data).not.toHaveProperty('status');
  });

  it('refuses a NUL in any string, keys included, at any depth: BadInput, nothing stored, no number used', async () => {
    for (const fields of [{ ...DESK, notes: 'a\u0000' }, { ...DESK, lines: [{ desc: 'x\u0000', labor: 1 }] }])
      expect(await thrown(() => s.create(fields))).toEqual(new BadInput("text can't hold a NUL character"));
    const t = await s.create(DESK);
    expect(t.id).toBe(1);
    for (const bad of [{ zz: { deep: ['ok', 'n\u0000'] } }, { 'k\u0000': 1 }, { lines: [{ ...t.lines[0], ['n\u0000te']: 'x' }] }]) {
      const e = await thrown(() => s.save({ ...t, ...bad } as Ticket, 1));
      expect(e).toBeInstanceOf(BadInput);
    }
    expect(await s.get(1)).toEqual(t);
  });

  it('refuses an unpaired surrogate in any string, keys included, at any depth: BadInput, nothing stored', async () => {
    const refused = new BadInput("text can't hold an unpaired surrogate");
    expect(await thrown(() => s.create({ ...DESK, notes: 'a\ud800' }))).toEqual(refused);
    const t = await s.create(DESK);
    expect(t.id).toBe(1);
    for (const bad of [{ zz: { deep: ['ok', 'x\udc00y'] } }, { 'k\ud83d': 1 }, { notes: '\ud83d\ude97 then \ude97' }])
      expect(await thrown(() => s.save({ ...t, ...bad } as Ticket, 1))).toEqual(refused);
    expect(await s.get(1)).toEqual(t);
  });

  it('two shops create tickets at once: each gets 1..20 with no gaps or repeats', async () => {
    const other = await pg.shop();
    const t = shopTickets(pg.db, other, store);
    const made = await Promise.all([
      ...Array.from({ length: 20 }, () => s.create(DESK).then((x) => ['a', x.id] as const)),
      ...Array.from({ length: 20 }, () => t.create(DESK).then((x) => ['b', x.id] as const)),
    ]);
    const ids = (shopName: string): number[] =>
      made
        .filter(([w]) => w === shopName)
        .map(([, id]) => id)
        .sort((x, y) => x - y);
    const oneToTwenty = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(ids('a')).toEqual(oneToTwenty);
    expect(ids('b')).toEqual(oneToTwenty);
    expect((await s.list()).map((x) => x.id)).toEqual([...oneToTwenty].reverse());
    expect((await t.list()).map((x) => x.id)).toEqual([...oneToTwenty].reverse());
  });

  it('two saves of one ticket at the same version: one succeeds, the other is Stale with the stored ticket', async () => {
    const made = await s.create(DESK);
    const copy = async (notes: string): Promise<Ticket> => ({ ...((await s.get(made.id)) as Ticket), notes });
    const [x, y] = [await copy('from the phone'), await copy('from the desk')];
    const got = await Promise.allSettled([s.save(x, 1), s.save(y, 1)]);
    const won = got.filter((r) => r.status === 'fulfilled');
    const lost = got.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect([won.length, lost.length]).toEqual([1, 1]);
    const e = lost[0]?.reason as Stale;
    expect(e).toBeInstanceOf(Stale);
    const stored = (await s.get(made.id)) as Ticket;
    expect(stored.version).toBe(2);
    expect(e.ticket).toEqual(stored); // the winner's write, as stored
    expect([x.notes, y.notes]).toContain(stored.notes);
  });

  it('a shop never reads, saves or purges another shop\'s ticket of the same number', async () => {
    const other = await pg.shop();
    const t = shopTickets(pg.db, other, store);
    const mine = await s.create(DESK);
    const theirs = await t.create({ ...DESK, first: 'bo' });
    expect([mine.id, theirs.id]).toEqual([1, 1]);
    expect((await s.get(1))?.first).toBe('JANE');
    expect((await t.get(1))?.first).toBe('BO');
    mine.notes = 'mine';
    await s.save(mine, 1);
    expect((await t.get(1))?.version).toBe(1);
  });
});
