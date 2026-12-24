// The links between tickets and bills (history/links.ts), per shop on Postgres.
import type { Q } from '@shop/pg';
import { freshDb, type TestDb } from '@shop/pg-testing';
import { LinkStore } from '../src/history/links';

// What is left of the links: old InvoMax links are kept and read (LinkStore.invomaxLinked / invomaxMarker feed
// the price suggestions). Nothing writes an InvoMax link any more.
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
  pg = await freshDb();
  shopId = await pg.shop();
});

afterEach(async () => {
  await pg.drop();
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
