// What the owner's `shop-setup` command reads from a folder in v1's formats: shop-settings.json (v1's `shop` and
// `technicianNames`, plus `billNotice`, `oilChange`, `firstInvoiceNo` and `taxRule`), the first of logo.png,
// logo.jpg, logo.jpeg and logo.svg, and parts.csv (the whole catalog). A key or file that is missing leaves its
// setting as it is; one bad key or a bad file refuses the whole folder, naming it. v1's `invomaxDir`, `backupTargets`
// and `ownBilling` are ignored; any other key is ignored with a warning.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkRule, type TaxRule } from '@shop/domain';
import { type Part, parseParts } from '../catalog/csv';
import { BadInput } from '../errors';
import { type Checked, checkHeader, checkNames, checkNotice, checkOil } from './check';
import { looksLike } from './logo';
import type { OwnerFields, ShopLogo } from './store';

/** The logo files, first found wins, and their types. */
export const LOGOS: ReadonlyArray<[string, string]> = [
  ['logo.png', 'image/png'],
  ['logo.jpg', 'image/jpeg'],
  ['logo.jpeg', 'image/jpeg'],
  ['logo.svg', 'image/svg+xml'],
];
export const LOGO_MAX = 256 * 1024;
/** parts.csv's limit, as an upload's. */
export const PARTS_MAX = 1024 * 1024;

/** The keys `shop-setup` reports on, in the order it reports them. */
export type SetupKey = 'shop' | 'technicianNames' | 'billNotice' | 'oilChange' | 'firstInvoiceNo' | 'taxRule' | 'logo' | 'parts';
/** shop-settings.json's keys that are read; v1's that are ignored without a word. */
const FILE_KEYS = ['shop', 'technicianNames', 'billNotice', 'oilChange', 'firstInvoiceNo', 'taxRule'];
const V1_IGNORED = ['invomaxDir', 'backupTargets', 'ownBilling'];

export type SetupFolder = {
  /** The settings the file gives (only the keys it has). */
  fields: OwnerFields;
  /** The keys given, file keys first, then `logo`, then `parts`. */
  given: SetupKey[];
  /** The logo found, or undefined when there is none (the stored one stays). */
  logo?: ShopLogo;
  /** parts.csv's parts, or undefined when there is no parts.csv (the stored catalog stays). */
  parts?: Part[];
  /** What the owner should know but doesn't stop the run (keys the file has that nothing reads). */
  warnings: string[];
};

const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const hundredths = (v: number): boolean => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

const TAX_KEYS = ['taxRatePercent', 'taxLabor', 'taxSupplies', 'suppliesPercent', 'suppliesCapDollars'];

/**
 * `taxRule` as v1-style percents and dollars -> a TaxRule (basis points and cents), checked with checkRule:
 * `{taxRatePercent: 6, taxLabor: false, taxSupplies: true, suppliesPercent: 5, suppliesCapDollars: 20}`;
 * `suppliesCapDollars: null` is no cap.
 */
export function taxRuleOf(x: unknown): Checked<TaxRule> {
  if (!isObject(x)) return { bad: `must be {${TAX_KEYS.join(', ')}}` };
  const extra = Object.keys(x).find((k) => !TAX_KEYS.includes(k));
  if (extra !== undefined) return { bad: `has an unknown key ${extra}` };
  const pct = (k: string): number | string => {
    const v = x[k];
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 25 && hundredths(v)
      ? Math.round(v * 100)
      : `${k} must be a number from 0 to 25 with at most 2 decimals`;
  };
  const rate = pct('taxRatePercent');
  if (typeof rate === 'string') return { bad: rate };
  const supplies = pct('suppliesPercent');
  if (typeof supplies === 'string') return { bad: supplies };
  for (const k of ['taxLabor', 'taxSupplies']) if (typeof x[k] !== 'boolean') return { bad: `${k} must be true or false` };
  const cap = x['suppliesCapDollars'];
  if (cap !== null && !(typeof cap === 'number' && Number.isFinite(cap) && cap >= 0 && cap <= 1000 && hundredths(cap)))
    return { bad: 'suppliesCapDollars must be null (no cap) or a number from 0 to 1000 with at most 2 decimals' };
  const rule = checkRule({
    taxRateBp: rate,
    taxLabor: x['taxLabor'],
    taxSupplies: x['taxSupplies'],
    suppliesBp: supplies,
    suppliesCapCents: cap === null ? null : Math.round(cap * 100),
  });
  return typeof rule === 'string' ? { bad: rule } : { ok: rule };
}

/** `folder`'s settings and logo, checked; or what is wrong (naming the file and key). Reads only. */
export function readSetupFolder(folder: string): SetupFolder | { bad: string } {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) return { bad: `${folder} is not a folder` };
  const out: SetupFolder = { fields: {}, given: [], warnings: [] };
  const file = join(folder, 'shop-settings.json');
  const found = LOGOS.find(([name]) => existsSync(join(folder, name)));
  const partsFile = join(folder, 'parts.csv');
  if (!existsSync(file) && !found && !existsSync(partsFile)) return { bad: `${folder} has no shop-settings.json, logo or parts.csv` };
  if (existsSync(file)) {
    let o: unknown;
    try {
      o = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return { bad: 'shop-settings.json is not valid JSON' };
    }
    if (!isObject(o)) return { bad: 'shop-settings.json must hold an object' };
    for (const k of Object.keys(o))
      if (!FILE_KEYS.includes(k) && !V1_IGNORED.includes(k)) out.warnings.push(`shop-settings.json has an unknown key ${k} (ignored).`);
    const take = <T>(key: SetupKey, c: Checked<T>, set: (v: T) => void): string | null => {
      if ('bad' in c) return `shop-settings.json: ${key} ${c.bad}`;
      set(c.ok);
      out.given.push(key);
      return null;
    };
    const f = out.fields;
    const checks: Array<[SetupKey, () => string | null]> = [
      ['shop', () => take('shop', checkHeader(o.shop), (h) => Object.assign(f, h))],
      ['technicianNames', () => take('technicianNames', checkNames(o.technicianNames), (v) => (f.technicianNames = v))],
      ['billNotice', () => take('billNotice', checkNotice(o.billNotice), (v) => (f.billNotice = v))],
      ['oilChange', () => take('oilChange', checkOil(o.oilChange), (v) => (f.oilChange = v))],
      [
        'firstInvoiceNo',
        () => {
          const v = o.firstInvoiceNo;
          const ok = typeof v === 'number' && Number.isInteger(v) && v >= 1_000_000 && v <= 9_999_999;
          return take('firstInvoiceNo', ok ? { ok: v } : { bad: 'must be a 7-digit whole number (1000000-9999999)' }, (n) => (f.firstInvoiceNo = n));
        },
      ],
      ['taxRule', () => take('taxRule', taxRuleOf(o.taxRule), (r) => (f.rule = r))],
    ];
    for (const [key, check] of checks) {
      if (o[key] === undefined) continue;
      const bad = check();
      if (bad) return { bad };
    }
  }
  if (found) {
    const [name, type] = found;
    // from its size first: a huge file is never read
    if (statSync(join(folder, name)).size > LOGO_MAX) return { bad: `${name}: the logo must be at most 256 KiB` };
    const bytes = readFileSync(join(folder, name));
    if (bytes.length > LOGO_MAX) return { bad: `${name}: the logo must be at most 256 KiB` };
    if (!looksLike(type, bytes)) return { bad: `${name}: the file is not the image its name says` };
    out.logo = { type, bytes };
    out.given.push('logo');
  }
  if (existsSync(partsFile)) {
    if (statSync(partsFile).size > PARTS_MAX) return { bad: 'parts.csv: the file must be at most 1 MiB' };
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(partsFile));
    } catch {
      return { bad: 'parts.csv: the file must be UTF-8 text' };
    }
    try {
      out.parts = parseParts(text);
    } catch (e) {
      if (e instanceof BadInput) return { bad: `parts.csv: ${e.message}` };
      throw e;
    }
    out.given.push('parts');
  }
  return out;
}
