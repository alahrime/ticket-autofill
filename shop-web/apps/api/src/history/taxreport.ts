// The Monthly Tax Gross Income report's rows: every bill dated in a range, once, with what was taxed. The shop's
// old (v1) bills still there, our own, and typed finals the old bills don't have. The page adds them up, so leaving
// a bill out needs no second request. InvoMax reused numbers we issued: `key` tells the two apart. Read in the
// request's shop transaction (`q`): row-level security keeps every other shop's bills, finals and tickets out.
import { normalPlate, taxableCents } from '@shop/domain';
import type { Q } from '../pg/db';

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
  /** Our bill's taxed part as its rule worked it out (cents); null for old bills, typed finals and ours from before. */
  taxed: number | null;
};

const dollars = (cents: number): number => Math.round(cents) / 100;
const days = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/** `tickets`: the SQL of the filled tickets (bills.ts TICKETS). `from`/`to`: real days (YYYY-MM-DD), checked. */
export async function taxReport(q: Q, tickets: string, from: string, to: string): Promise<TaxReport> {
  const im = await q.rows<Row>(
    `SELECT 'im' || invoice_no AS key, 'invomax' AS source, invoice_no AS no, "date" AS day,
       CASE WHEN trim("first" || "last") <> '' THEN trim("first" || ' ' || "last") ELSE name END AS name,
       plate_norm AS plate, parts, labor, supplies, tax, tax_rate AS rate, NULL::int AS taxed
     FROM legacy_invoices WHERE gone_at = '' AND "date" >= $1 AND "date" <= $2`,
    [from, to],
  );
  // our bill's day is its first approval (linked_at, which a fix never changes); a typed final's is its ticket's
  const finals = await q.rows<Row>(
    `SELECT * FROM (
       SELECT 't' || f.ticket_id AS key, f.source AS source, coalesce(f.invoice_no, '') AS no,
         CASE WHEN f.source = 'ours' THEN substr(f.linked_at, 1, 10) ELSE coalesce(t.day, substr(f.linked_at, 1, 10)) END AS day,
         trim(coalesce(t.first, '') || ' ' || coalesce(t.last, '')) AS name, coalesce(t.plate, '') AS plate,
         coalesce(f.parts, 0) AS parts, coalesce(f.labor, 0) AS labor, coalesce(f.supplies, 0) AS supplies,
         coalesce(f.tax, 0) AS tax, 0.06::float8 AS rate,
         CASE WHEN f.source = 'ours' THEN f.taxable END AS taxed
       FROM invoice_finals f LEFT JOIN (${tickets}) t ON t.id = f.ticket_id
       WHERE f.source = 'ours' OR (f.source = 'typed' AND NOT EXISTS (
         SELECT 1 FROM legacy_invoices i WHERE i.invoice_no = f.invoice_no AND i.gone_at = ''))
     ) b WHERE day >= to_char($1::date - ${DUPLICATE_DAYS}, 'YYYY-MM-DD') AND day <= to_char($2::date + ${DUPLICATE_DAYS}, 'YYYY-MM-DD')`,
    [from, to],
  );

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
      // our bill's own rule, frozen when it was made; else worked back from the tax at the bill's rate
      const taxable = r.taxed ?? taxableCents(r, r.rate);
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
