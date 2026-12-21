// The tax report's sums and dates. Pure. Money arrives in dollars and is added up in whole cents.
import type { TaxBill } from '@shop/api-client';

export const MONEY = ['gross', 'nontaxable', 'taxable', 'tax', 'parts', 'supplies', 'labor'] as const;
export type Money = Record<(typeof MONEY)[number], number>;

export function sum(bills: readonly TaxBill[]): Money {
  const total = (k: (typeof MONEY)[number]): number => bills.reduce((n, b) => n + Math.round(b[k] * 100), 0) / 100;
  return Object.fromEntries(MONEY.map((k) => [k, total(k)])) as Money;
}

/** The bills by month (YYYY-MM), in the order given. */
export function byMonth(bills: readonly TaxBill[]): Array<[string, TaxBill[]]> {
  const months = new Map<string, TaxBill[]>();
  for (const b of bills) {
    const m = b.date.slice(0, 7);
    months.set(m, [...(months.get(m) ?? []), b]);
  }
  return [...months];
}

const pad = (n: number): string => String(n).padStart(2, '0');
const iso = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The first and last day of the month `back` months before today's. */
export function monthRange(today: Date, back = 0): { from: string; to: string } {
  const [y, m] = [today.getFullYear(), today.getMonth() - back];
  return { from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)) };
}

/** What is wrong with a range, or '' when it can be shown. A year being typed (0002) is not a day yet. */
export function rangeProblem(from: string, to: string): string {
  const day = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && s >= '1990-01-01' && s <= '2099-12-31';
  if (!day(from) || !day(to)) return 'Pick a start and an end date.';
  return from > to ? 'The start date is after the end date.' : '';
}

/** 2026-11-01 -> 11/01/2026. */
export const usDate = (day: string): string => `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}`;

/** 2026-11 -> November 2026. */
export const monthName = (ym: string): string =>
  new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
