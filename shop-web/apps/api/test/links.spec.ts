// The links between tickets and bills (history/links.ts), per shop on Postgres; and invomax.db's reader
// (legacy/imdb.ts), which the job index still uses.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Q } from '@shop/pg';
import { freshDb, type TestDb } from '@shop/pg-testing';
import { LinkStore } from '../src/history/links';
import { emptyImDb, openImDb } from '../src/legacy/imdb';
import { seedLegacy } from './legacy-seed';
import { tempDir } from './tmp';

// What is left of the links: old InvoMax links are kept and read (LinkStore.invomaxLinked / invomaxMarker feed
// the price suggestions). Nothing writes an InvoMax link any more.
let tmp: { dir: string; done: () => void };
let pg: TestDb;
let shopId: number;
const links = new LinkStore();

const inShop = <T>(fn: (q: Q) => Promise<T>, shop = shopId): Promise<T> => pg.db.withShop(shop, fn);
const insert = (id: number, no: string | null, source: string, at: string, version = 1, shop = shopId): Promise<number> =>
  inShop(
    (q) =>
      q.run(
        `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by, version)
         VALUES (current_setting('app.shop_id')::int, $1, $2, $3, $4, 'x', $5)`,
        [id, no, source, at, version],
      ),
    shop,
  );
const linked = (shop = shopId): Promise<number[]> => inShop(async (q) => [...(await links.invomaxLinked(q))], shop);
const marker = (shop = shopId): Promise<string> => inShop((q) => links.invomaxMarker(q), shop);

beforeEach(async () => {
  tmp = tempDir();
  pg = await freshDb();
  shopId = await pg.shop();
});

afterEach(async () => {
  await pg.drop();
  tmp.done();
});

describe('LinkStore', () => {
  it('invomaxLinked is the tickets tied to an InvoMax bill, no others', async () => {
    await insert(3, '9000001', 'invomax', '2026-11-21T09:00:00');
    await insert(4, '9000555', 'typed', '2026-11-21T09:00:00');
    await insert(5, null, 'none', '2026-11-21T09:00:00');
    await insert(6, '9000003', 'ours', '2026-11-21T09:00:00');
    expect(await linked()).toEqual([3]);
  });

  it('invomaxMarker changes with any InvoMax link and with nothing else', async () => {
    const empty = await marker();
    await insert(4, '9000555', 'typed', '2026-11-21T09:00:00');
    expect(await marker()).toBe(empty);
    await insert(3, '9000001', 'invomax', '2026-11-21T09:00:00');
    const one = await marker();
    expect(one).not.toBe(empty);
    await inShop((q) => q.run('UPDATE invoice_finals SET version = 2 WHERE ticket_id = 3'));
    expect(await marker()).not.toBe(one);
  });

  it("a shop's links are its own: another shop's never count", async () => {
    const other = await pg.shop();
    const empty = await marker(other);
    await insert(3, '9000001', 'invomax', '2026-11-21T09:00:00');
    expect([await linked(other), await marker(other)]).toEqual([[], empty]);
    await insert(7, '9000001', 'invomax', '2026-11-21T09:00:00', 1, other); // the same number, the other shop's
    expect([await linked(), await linked(other)]).toEqual([[3], [7]]);
  });
});

describe('invomax.db', () => {
  it('openImDb reads an existing invomax.db and can never write it', () => {
    const path = join(tmp.dir, 'invomax.db');
    seedLegacy(path, [{ no: '9000001', date: '2026-11-20', name: 'JANE DOE', phone: '(555)010-0000', plate: 'XKS-4827', vehicle: '', total: 100, lines: [] }]);
    const im = openImDb(path);
    try {
      expect(im.prepare('SELECT invoice_no, phone, plate_norm FROM im_invoices').all()).toEqual([
        { invoice_no: '9000001', phone: '5550100000', plate_norm: 'XKS4827' },
      ]);
      expect(() => im.exec('UPDATE im_invoices SET total = 0')).toThrow(/readonly/);
    } finally {
      im.close();
    }
  });

  it('with no invomax.db: openImDb fails, emptyImDb has the tables with no rows and takes no writes, and no file is made', () => {
    const path = join(tmp.dir, 'invomax.db');
    expect(() => openImDb(path)).toThrow();
    const im = emptyImDb();
    try {
      for (const t of ['im_invoices', 'im_lines', 'im_imports'])
        expect((im.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n).toBe(0);
      expect(() => im.exec("INSERT INTO im_imports (started, finished, ok, tries, invoices, lines, added, changed, gone) VALUES ('', '', 1, 1, 0, 0, 0, 0, 0)")).toThrow(/readonly/);
    } finally {
      im.close();
    }
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(tmp.dir).filter((f) => f.startsWith('invomax'))).toEqual([]);
  });
});
