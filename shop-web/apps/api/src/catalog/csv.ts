// A shop's parts catalog as a CSV file (v1's parts.csv): columns code, description, aliases, sided, part_price and
// labor_price, in any order, others ignored. parseParts reads one (an upload, or `shop-setup`'s parts.csv) and
// refuses the whole file on its first bad row; toCsv writes one (the download) that parseParts reads back.
import { pyStrip } from '@shop/domain';
import { BadInput } from '../errors';

export type Hint = {
  code: string;
  description: string;
  part_price: number;
  labor_price: number;
};
/** A catalog row; aliases are lower-cased, split on |. Prices are dollars. */
export type Part = Hint & { aliases: string[]; sided: boolean };

export const COLUMNS = ['code', 'description', 'aliases', 'sided', 'part_price', 'labor_price'] as const;
export const MAX_PARTS = 5000;
/** A job code's length, as price suggestions take it (MAX_JOB_CODE). */
export const MAX_CODE = 20;
/** A description's and the whole aliases field's lengths (the hints and the download carry them). */
export const MAX_DESCRIPTION = 200;
export const MAX_ALIASES = 500;
const PRICE = /^(\d{1,5}(\.\d{0,2})?|\.\d{1,2})$/; // 0 to 99999.99, at most 2 decimals
const BAD_PRICE = 'must be a number from 0 to 99999.99';

/** Rows of an excel-dialect CSV (Python's csv module): quoted fields, "" inside quotes, CRLF / LF / CR. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const endRow = (): void => {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row); // DictReader skips blank lines
    row = [];
    field = '';
  };
  while (i < text.length) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 2;
        continue;
      }
      if (c === '"') quoted = false;
      else field += c;
      i++;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\r' || c === '\n') {
      endRow();
      if (c === '\r' && text[i + 1] === '\n') i++;
    } else field += c;
    i++;
  }
  if (field !== '' || row.length) endRow();
  return rows;
}

/**
 * A catalog file -> its parts, by code (a later row with the same code replaces the earlier, in its place). A BOM
 * is dropped. BadInput('no <column> column'), or BadInput('row <n>: <what>') for the first bad row, counting the
 * header as row 1 (blank lines are not counted). At most MAX_PARTS rows.
 */
export function parseParts(text: string): Part[] {
  const [head = [], ...rows] = csvRows(text.replace(/^\ufeff/, ''));
  const at = Object.fromEntries(
    COLUMNS.map((name) => {
      const i = head.indexOf(name);
      if (i < 0) throw new BadInput(`no ${name} column`);
      return [name, i];
    }),
  ) as Record<(typeof COLUMNS)[number], number>;
  const width = Math.max(...Object.values(at)) + 1;
  const byCode = new Map<string, Part>();
  rows.forEach((r, i) => {
    const bad = (what: string): never => {
      throw new BadInput(`row ${i + 2}: ${what}`);
    };
    if (i >= MAX_PARTS) bad(`more than ${MAX_PARTS} parts`);
    if (r.length < width) bad('too few columns');
    const get = (name: (typeof COLUMNS)[number]): string => r[at[name]] as string;
    const code = get('code');
    if (code.length < 1 || code.length > MAX_CODE) bad(`code must be 1 to ${MAX_CODE} characters`);
    if (get('description').length > MAX_DESCRIPTION) bad('description too long');
    if (get('aliases').length > MAX_ALIASES) bad('aliases too long');
    const sided = pyStrip(get('sided')).toLowerCase();
    if (sided !== 'yes' && sided !== 'no') bad('sided must be yes or no');
    const price = (name: 'part_price' | 'labor_price'): number => {
      const t = pyStrip(get(name));
      return PRICE.test(t) ? Number(t) : bad(`${name} ${BAD_PRICE}`);
    };
    const part_price = price('part_price');
    const labor_price = price('labor_price');
    byCode.set(code, {
      code,
      description: get('description'),
      aliases: get('aliases').toLowerCase().split('|'),
      sided: sided === 'yes',
      part_price,
      labor_price,
    });
  });
  return [...byCode.values()];
}

/** A field as Python's csv writes it: quoted (with "" inside) only when it holds a comma, a quote or a line break. */
const field = (v: string): string => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The parts as a catalog file: the same header, prices with 2 decimals, CRLF line ends. */
export function toCsv(parts: Part[]): string {
  const lines = [COLUMNS.join(',')];
  for (const p of parts)
    lines.push(
      [p.code, p.description, p.aliases.join('|'), p.sided ? 'yes' : 'no', p.part_price.toFixed(2), p.labor_price.toFixed(2)]
        .map(field)
        .join(','),
    );
  return lines.map((l) => `${l}\r\n`).join('');
}
