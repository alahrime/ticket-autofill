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

const SUPPLIES_CAP = 2000n;
const cents = (dollars: number): bigint => dec(dollars.toFixed(2));

/**
 * Supplies = min(20.00, 5% of parts + labor); tax = 6% of parts + supplies; each rounded half-up to the cent.
 * No tax-free option and no discount. Balance = total less deposits.
 */
export function billAmounts(t: Pick<Ticket, 'lines' | 'deposits'>): BillAmounts {
  const s = totals(t);
  const parts = cents(s.parts);
  const labor = cents(s.labor);
  const deposit = cents(s.deposits);
  const raw = ((parts + labor) * 5n + 50n) / 100n;
  const supplies = raw > SUPPLIES_CAP ? SUPPLIES_CAP : raw;
  const tax = ((parts + supplies) * 6n + 50n) / 100n;
  const total = parts + labor + supplies + tax;
  const n = (c: bigint): number => Number(c);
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
