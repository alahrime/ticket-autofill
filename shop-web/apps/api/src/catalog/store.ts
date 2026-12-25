// A shop's parts catalog, in parts_catalog (behind row-level security). Stateless: every call takes the request's
// in-shop q. Prices are stored as cents and read back as dollars; aliases are stored joined with |. The rows keep
// the file's order (`position`), as v1's hints took parts.csv's first matching rows.
import { dec } from '@shop/domain';
import type { Q } from '../pg/db';
import type { Part } from './csv';

const SHOP = "current_setting('app.shop_id')::int";
/** The file's order; code, byte by byte, as the tiebreak (rows from before 006 are all position 0). */
const ORDER = 'ORDER BY position, code COLLATE "C"';
/** The digest's order: by code alone (unique), byte by byte, the same on every server whatever its locale. */
const KEY_ORDER = 'ORDER BY code COLLATE "C"';

type Row = { code: string; description: string; aliases: string; sided: boolean; part_price: number | null; labor_price: number | null };

const fromRow = (r: Row): Part => ({
  code: r.code,
  description: r.description,
  aliases: r.aliases.split('|'),
  sided: r.sided,
  part_price: (r.part_price ?? 0) / 100,
  labor_price: (r.labor_price ?? 0) / 100,
});

const COLUMNS = 'code, description, aliases, sided, part_price, labor_price';

export class CatalogStore {
  /** The shop's parts, in the file's order. */
  async all(q: Q): Promise<Part[]> {
    return (await q.rows<Row>(`SELECT ${COLUMNS} FROM parts_catalog ${ORDER}`)).map(fromRow);
  }

  /** The shop's part with this code, or null. */
  async get(q: Q, code: string): Promise<Part | null> {
    const r = await q.one<Row>(`SELECT ${COLUMNS} FROM parts_catalog WHERE code = $1`, [code]);
    return r ? fromRow(r) : null;
  }

  /**
   * The shop's catalog becomes `parts` (codes once each, as parseParts gives them), each at its index -> how many. A
   * delete and one insert in the caller's transaction: all or nothing.
   */
  async replace(q: Q, parts: Part[]): Promise<number> {
    await q.run('DELETE FROM parts_catalog');
    if (!parts.length) return 0;
    await q.run(
      `INSERT INTO parts_catalog (shop_id, ${COLUMNS}, position)
       SELECT ${SHOP}, ${COLUMNS}, n - 1 FROM unnest($1::text[], $2::text[], $3::text[], $4::boolean[], $5::int[], $6::int[])
         WITH ORDINALITY AS u(code, description, aliases, sided, part_price, labor_price, n)`,
      [
        parts.map((p) => p.code),
        parts.map((p) => p.description),
        parts.map((p) => p.aliases.join('|')),
        parts.map((p) => p.sided),
        parts.map((p) => Number(dec(p.part_price))),
        parts.map((p) => Number(dec(p.labor_price))),
      ],
    );
    return parts.length;
  }

  /** A digest of the shop's rows as this transaction sees them (as JobMap.version): any change gives a new one. */
  async key(q: Q): Promise<string> {
    const r = await q.one<{ v: string }>(
      `SELECT md5(coalesce(json_agg(json_build_array(${COLUMNS}, position) ${KEY_ORDER})::text, '')) AS v FROM parts_catalog`,
    );
    return r?.v ?? '';
  }
}
