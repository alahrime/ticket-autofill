// The Monthly Tax Gross Income report's rows: every bill dated in a range, once, with what was taxed. InvoMax's
// bills still in InvoMax, our own, and typed finals InvoMax's copy doesn't have. The page adds them up, so leaving
// a bill out needs no second request. InvoMax reused numbers we issued: `key` tells the two apart.
import type { DatabaseSync } from 'node:sqlite';
import { taxableCents } from '@shop/domain';
import { normalPlate } from '@shop/invomax';

export type TaxBill = {
  key: string;
  source: 'invomax' | 'ours' | 'typed';
  invoice_no: string;
  date: string;
  name: string;
  /** Before tax: net = parts + labor + supplies. gross = net + tax. */
  gross: number;
  nontaxable: number;
  taxable: number;
  tax: number;
  parts: number;
  labor: number;
  supplies: number;
  /** Our bills for the same plate within DUPLICATE_DAYS: this InvoMax bill may be the same job. */
  maybe_same: { invoice_no: string; date: string; gross: number }[];
};
export type TaxReport = { from: string; to: string; bills: TaxBill[] };

/** An InvoMax bill and one of ours for the same plate this many days apart, or fewer, may be one job billed twice. */
export const DUPLICATE_DAYS = 7;

type Row = {
  key: string;
  source: TaxBill['source'];
  no: string;
  day: string;
  name: string;
  plate: string;
  parts: number;
  labor: number;
  supplies: number;
  tax: number;
  rate: number;
};

const dollars = (cents: number): number => Math.round(cents) / 100;
const days = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/** `tickets`: the SQL of the filled tickets (bills.ts TICKETS). Run it inside one read transaction. */
export function taxReport(db: DatabaseSync, tickets: string, from: string, to: string): TaxReport {
  const im = db
    .prepare(
      `SELECT 'im' || invoice_no AS key, 'invomax' AS source, invoice_no AS no, "date" AS day,
         CASE WHEN trim("first" || "last") <> '' THEN trim("first" || ' ' || "last") ELSE name END AS name,
         plate_norm AS plate, parts, labor, supplies, tax, tax_rate AS rate
       FROM im.im_invoices WHERE gone_at = '' AND "date" >= ? AND "date" <= ?`,
    )
    .all(from, to) as unknown as Row[];
  // our bill's day is its first approval (linked_at, which a fix never changes); a typed final's is its ticket's
  const finals = db
    .prepare(
      `SELECT * FROM (
         SELECT 't' || f.ticket_id AS key, f.source AS source, coalesce(f.invoice_no, '') AS no,
           CASE WHEN f.source = 'ours' THEN substr(f.linked_at, 1, 10) ELSE coalesce(t.day, substr(f.linked_at, 1, 10)) END AS day,
           trim(coalesce(t.first, '') || ' ' || coalesce(t.last, '')) AS name, coalesce(t.plate, '') AS plate,
           coalesce(f.parts, 0) AS parts, coalesce(f.labor, 0) AS labor, coalesce(f.supplies, 0) AS supplies,
           coalesce(f.tax, 0) AS tax, 0.06 AS rate
         FROM main.invoice_finals f LEFT JOIN (${tickets}) t ON t.id = f.ticket_id
         WHERE f.source = 'ours' OR (f.source = 'typed' AND NOT EXISTS (
           SELECT 1 FROM im.im_invoices i WHERE i.invoice_no = f.invoice_no AND i.gone_at = ''))
       ) WHERE day >= date(?, '-${DUPLICATE_DAYS} days') AND day <= date(?, '+${DUPLICATE_DAYS} days')`,
    )
    .all(from, to) as unknown as Row[];

  const ours = new Map<string, Row[]>(); // plate -> our bills
  for (const r of finals) {
    r.plate = normalPlate(r.plate);
    if (r.source === 'ours' && r.plate) ours.set(r.plate, [...(ours.get(r.plate) ?? []), r]);
  }
  const grossOf = (r: Row): number => r.parts + r.labor + r.supplies + r.tax;
  const same = (r: Row): Row[] =>
    r.source === 'invomax' && r.plate
      ? (ours.get(r.plate) ?? []).filter((o) => Math.abs(days(o.day) - days(r.day)) <= DUPLICATE_DAYS)
      : [];

  const bills = [...im, ...finals.filter((r) => r.day >= from && r.day <= to)]
    .sort((a, b) => a.day.localeCompare(b.day) || Number(a.no) - Number(b.no) || a.key.localeCompare(b.key))
    .map((r): TaxBill => {
      const taxable = taxableCents(r, r.rate);
      return {
        key: r.key,
        source: r.source,
        invoice_no: r.no,
        date: r.day,
        name: r.name,
        gross: dollars(grossOf(r)),
        nontaxable: dollars(r.parts + r.labor + r.supplies - taxable),
        taxable: dollars(taxable),
        tax: dollars(r.tax),
        parts: dollars(r.parts),
        labor: dollars(r.labor),
        supplies: dollars(r.supplies),
        maybe_same: same(r).map((o) => ({ invoice_no: o.no, date: o.day, gross: dollars(grossOf(o)) })),
      };
    });
  return { from, to, bills };
}
