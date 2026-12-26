// Our own bill: supplies, tax, total and balance, and the labor/part rows. Pure: no storage. Cents inside.
import { dec, mulCents, totals } from './rules.js';
import type { Line, Ticket } from './ticket.js';

export type BillAmounts = {
  parts: number;
  labor: number;
  supplies: number;
  tax: number;
  total: number;
  deposit: number;
  balance: number;
};
/** `note`: the line's note, printed under it; absent when it has none. */
export type LaborRow = { desc: string; amount: number; note?: string };
export type PartRow = { desc: string; qty: number; price: number; total: number; note?: string };

const cents = (dollars: number): bigint => dec(dollars.toFixed(2));

/** A shop's tax and supplies rule. Rates are basis points (600 = 6%). Parts are always taxed. */
export type TaxRule = {
  taxRateBp: number;
  taxLabor: boolean;
  taxSupplies: boolean;
  /** Supplies charge on parts + labor; 0 = no supplies charge. */
  suppliesBp: number;
  /** Most the supplies charge can be; null = no cap. */
  suppliesCapCents: number | null;
};

/** The rule v1 had built in: 6% on parts + supplies; supplies 5% of parts + labor, at most 20.00. */
export const SHOP1_RULE: TaxRule = Object.freeze({
  taxRateBp: 600,
  taxLabor: false,
  taxSupplies: true,
  suppliesBp: 500,
  suppliesCapCents: 2000,
});

/** The storage notice v1 printed on every bill; a snapshot without its own notice prints this. */
export const V1_NOTICE = 'DAILY STORAGE 24HRS AFTER JOB DONE $135.00. BY SIGNING I WILL NOT DISPUTE THE CHARGES.';

const MAX_BP = 2500;
const MAX_CAP_CENTS = 100000;
const isFlag = (v: unknown): boolean => typeof v === 'boolean';
const isInt = (v: unknown, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
const RULE_KEYS: Record<keyof TaxRule, [ok: (v: unknown) => boolean, must: string]> = {
  taxRateBp: [(v) => isInt(v, MAX_BP), `an integer from 0 to ${MAX_BP}`],
  taxLabor: [isFlag, 'true or false'],
  taxSupplies: [isFlag, 'true or false'],
  suppliesBp: [(v) => isInt(v, MAX_BP), `an integer from 0 to ${MAX_BP}`],
  suppliesCapCents: [(v) => v === null || isInt(v, MAX_CAP_CENTS), `null or an integer from 0 to ${MAX_CAP_CENTS}`],
};

/** `x` as a rule, or what is wrong with it (naming the key). */
export function checkRule(x: unknown): TaxRule | string {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return 'the rule must be an object';
  const given = x as Record<string, unknown>;
  const extra = Object.keys(given).find((k) => !Object.hasOwn(RULE_KEYS, k));
  if (extra !== undefined) return `unknown key ${extra}`;
  for (const [key, [ok, must]] of Object.entries(RULE_KEYS)) {
    if (!Object.hasOwn(given, key)) return `${key} is missing`;
    if (!ok(given[key])) return `${key} must be ${must}`;
  }
  return { ...(given as TaxRule) };
}

/** The part of a bill the rule taxes (cents): parts, plus labor and supplies where the rule says so. */
export function taxedCents(a: { parts: number; labor: number; supplies: number }, rule: TaxRule): number {
  return a.parts + (rule.taxLabor ? a.labor : 0) + (rule.taxSupplies ? a.supplies : 0);
}

/** `bp` basis points of `amount` cents, half-up to the cent. */
const atRate = (amount: bigint, bp: number): bigint => (amount * BigInt(bp) + 5000n) / 10000n;

/**
 * Supplies = the rule's rate on parts + labor, at most its cap; tax = the rule's rate on what it taxes; each
 * rounded half-up to the cent. No tax-free ticket and no discount. Balance = total less deposits.
 */
export function billAmounts(t: Pick<Ticket, 'lines' | 'deposits'>, rule: TaxRule = SHOP1_RULE): BillAmounts {
  const s = totals(t);
  const parts = cents(s.parts);
  const labor = cents(s.labor);
  const deposit = cents(s.deposits);
  const n = (c: bigint): number => Number(c);
  const raw = atRate(parts + labor, rule.suppliesBp);
  const cap = rule.suppliesCapCents;
  const supplies = cap !== null && raw > BigInt(cap) ? BigInt(cap) : raw;
  const taxed = taxedCents({ parts: n(parts), labor: n(labor), supplies: n(supplies) }, rule);
  const tax = atRate(BigInt(taxed), rule.taxRateBp);
  const total = parts + labor + supplies + tax;
  return {
    parts: n(parts),
    labor: n(labor),
    supplies: n(supplies),
    tax: n(tax),
    total: n(total),
    deposit: n(deposit),
    balance: n(total - deposit),
  };
}

const has = (v: number | null | undefined): v is number => v !== null && v !== undefined;

/**
 * The bill's labor rows and part rows, in line order. A line with neither gives nothing. A line's note goes with
 * its part row when it has a part, else with its labor row (once, never on both).
 */
export function billRows(lines: Line[]): { labor: LaborRow[]; parts: PartRow[] } {
  const labor: LaborRow[] = [];
  const parts: PartRow[] = [];
  for (const ln of lines) {
    if (has(ln.labor)) {
      const note = !has(ln.price) && ln.note ? { note: ln.note } : {};
      labor.push({ desc: has(ln.price) ? `Remove & Install: ${ln.desc}` : ln.desc, amount: Number(dec(ln.labor)), ...note });
    }
    if (has(ln.price)) {
      const note = ln.note ? { note: ln.note } : {};
      parts.push({ desc: ln.desc, qty: ln.qty, price: Number(dec(ln.price)), total: Number(mulCents(ln.qty, ln.price)), ...note });
    }
  }
  return { labor, parts };
}

/** What the tax charged may differ from parts + supplies x rate and still be rounding (cents). */
const TAX_SLACK = 2;

/**
 * The part of a bill that was taxed (cents), for the tax report. That is parts + supplies; when the tax charged
 * says otherwise (part of an InvoMax bill marked as not taxed), it is worked back from the tax: tax / rate, never
 * more than the bill before tax. No tax charged, or no rate: nothing was taxed.
 */
export function taxableCents(b: { parts: number; labor: number; supplies: number; tax: number }, rate = 0.06): number {
  if (b.tax === 0 || !(rate > 0)) return 0;
  const usual = b.parts + b.supplies;
  if (Math.abs(b.tax - usual * rate) <= TAX_SLACK) return usual;
  return Math.min(Math.round(b.tax / rate), usual + b.labor);
}

/** The customer's address as printed: the street, then "CITY, STATE ZIP"; no line for what is blank. */
export function addressLines(t: Pick<Ticket, 'street' | 'city' | 'state' | 'zip'>): string[] {
  const region = [t.state, t.zip].filter(Boolean).join(' ');
  return [t.street ?? '', [t.city, region].filter(Boolean).join(', ')].filter(Boolean);
}
