// The checks a shop's settings pass before they are stored: the bill header, names-only technicians, the bill's
// notice and Oil Change's lines. The admin's edit (checkEdit) and the owner's `shop-setup` both use them. Each part
// check gives the clean value or what is wrong with it; checkEdit throws BadInput naming the field.
import { BadInput } from '../errors';
import type { OilLine, SettingsEdit, ShopHeader } from './store';

/** Header strings print on every bill: short, one line, no control characters. */
export const SHOP_TEXT_MAX = 80;
export const SHOP_ADDRESS_MAX = 5;
/** A names-only technician: 1-40 characters once trimmed; at most this many. */
export const TECH_NAME_MAX = 40;
export const TECH_NAMES_MAX = 50;
export const NOTICE_MAX = 300;
export const OIL_LINES_MAX = 10;
export const OIL_DESC_MAX = 60;
export const OIL_QTY_MAX = 999;
export const OIL_MONEY_MAX = 99999.99;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;
const isText = (x: unknown, max: number): x is string => typeof x === 'string' && [...x].length <= max && !CONTROL.test(x);
const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

/** What a check gives: the clean value, or what is wrong (to follow the field's name). */
export type Checked<T> = { ok: T } | { bad: string };

const HEADER_RULE = `must be {name, address (up to ${SHOP_ADDRESS_MAX} lines), phone, hours}, each up to ${SHOP_TEXT_MAX} characters on one line`;

/** The bill header: name, address lines, phone and hours. */
export function checkHeader(x: unknown): Checked<ShopHeader> {
  if (!isObject(x)) return { bad: HEADER_RULE };
  const { name, address, phone, hours } = x;
  const line = (v: unknown): boolean => isText(v, SHOP_TEXT_MAX);
  if (!line(name) || !line(phone) || !line(hours) || !Array.isArray(address) || address.length > SHOP_ADDRESS_MAX || !address.every(line))
    return { bad: HEADER_RULE };
  return { ok: { name: name as string, address: [...(address as string[])], phone: phone as string, hours: hours as string } };
}

/** Names-only technicians: trimmed, in order, once each (case ignored, the first spelling wins). */
export function checkNames(x: unknown): Checked<string[]> {
  const rule = `must be a list of up to ${TECH_NAMES_MAX} names, each 1-${TECH_NAME_MAX} characters on one line`;
  if (!Array.isArray(x) || x.length > TECH_NAMES_MAX) return { bad: rule };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of x) {
    if (typeof v !== 'string' || CONTROL.test(v)) return { bad: rule };
    const n = v.trim();
    if (n.length < 1 || [...n].length > TECH_NAME_MAX) return { bad: rule };
    const key = n.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(n);
    }
  }
  return { ok: out };
}

/** The notice printed on every bill ('' prints none). */
export function checkNotice(x: unknown): Checked<string> {
  return isText(x, NOTICE_MAX) ? { ok: x } : { bad: `must be text of up to ${NOTICE_MAX} characters on one line` };
}

const isMoney = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= OIL_MONEY_MAX && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

/** Oil Change's lines (dollars): what its button adds to a ticket; [] means no button. */
export function checkOil(x: unknown): Checked<OilLine[]> {
  if (!Array.isArray(x) || x.length > OIL_LINES_MAX) return { bad: `must be a list of up to ${OIL_LINES_MAX} lines` };
  const out: OilLine[] = [];
  for (const [i, v] of x.entries()) {
    const at = `line ${i + 1}`;
    if (!isObject(v)) return { bad: `${at} must be {kind, desc, qty, price, labor}` };
    const { kind, desc, qty } = v;
    const price = v['price'] ?? null;
    const labor = v['labor'] ?? null;
    if (kind !== 'labor' && kind !== 'part') return { bad: `${at}: kind must be labor or part` };
    if (!isText(desc, OIL_DESC_MAX) || desc.trim() === '') return { bad: `${at}: desc must be 1-${OIL_DESC_MAX} characters on one line` };
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > OIL_QTY_MAX)
      return { bad: `${at}: qty must be a whole number from 1 to ${OIL_QTY_MAX}` };
    for (const [k, m] of [['price', price], ['labor', labor]] as const)
      if (m !== null && !isMoney(m)) return { bad: `${at}: ${k} must be empty or 0-${OIL_MONEY_MAX} with at most 2 decimals` };
    out.push({ kind, desc, qty, price: price as number | null, labor: labor as number | null });
  }
  return { ok: out };
}

/** One field's check: its clean value, else BadInput naming it. */
function field<T>(name: string, c: Checked<T>): T {
  if ('bad' in c) throw new BadInput(`${name} ${c.bad}`);
  return c.ok;
}

/** The keys of an admin's edit; nothing else is taken. */
export const EDIT_KEYS: readonly string[] = ['name', 'address', 'phone', 'hours', 'technicianNames', 'billNotice', 'oilChange', 'version'];
/** Only the owner sets these (Myopic support): an admin's edit holding one is refused, naming it. */
const OWNER_KEYS: readonly string[] = ['rule', 'firstInvoiceNo'];

/**
 * A shop admin's edit of the settings, checked: every field present and within its limits, else BadInput naming
 * the first bad field. The owner's keys (the rule, the first number) are refused by name; any other key is refused
 * without saying it back (errors never echo the input).
 */
export function checkEdit(x: unknown): SettingsEdit {
  if (!isObject(x)) throw new BadInput('the settings must be an object');
  for (const k of OWNER_KEYS) if (Object.hasOwn(x, k)) throw new BadInput(`${k} is set by Myopic support, not here`);
  if (Object.keys(x).some((k) => !EDIT_KEYS.includes(k))) throw new BadInput(`the settings take only ${EDIT_KEYS.join(', ')}`);
  const head = checkHeader(x);
  if ('bad' in head) {
    // name the first bad header field
    for (const k of ['name', 'phone', 'hours'] as const) if (!isText(x[k], SHOP_TEXT_MAX)) throw new BadInput(`${k} must be up to ${SHOP_TEXT_MAX} characters on one line`);
    throw new BadInput(`address must be up to ${SHOP_ADDRESS_MAX} lines, each up to ${SHOP_TEXT_MAX} characters`);
  }
  const version = x['version'];
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) throw new BadInput('version must be a whole number');
  return {
    ...head.ok,
    technicianNames: field('technicianNames', checkNames(x['technicianNames'])),
    billNotice: field('billNotice', checkNotice(x['billNotice'])),
    oilChange: field('oilChange', checkOil(x['oilChange'])),
    version,
  };
}
