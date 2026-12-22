// Made-up old (v1) bills for tests, written into a shop's legacy_invoices, legacy_lines and legacy_imports as v1's
// InvoMax import left them: nothing in the app writes old bills any more. The derived columns the readers use are
// filled by the import's own rules, copied from the deleted apps/api/src/invomax/import.ts and libs/invomax
// (vehicle.ts, records.ts), as phase 1's apps/api/test/legacy-seed.ts (deleted) did for invomax.db. This is now the
// only copy of those rules:
// - plate_norm: normalPlate(plate); phone: phoneDigits(phone). Unlike v1's import, which stored normalPlate(plate)
//   as the plate, this stores `plate` as given, so pass an already-normalized plate where v1's would be;
// - first and last: the name's words (last is the last word), unless given;
// - each line's year, make, model and trim: parseVehicle(vehicle text, the vehicles list), or none when there is no
//   list; amount: qty x unit, rounded.
// One legacy_imports row per call (ok = 1) tells the job index there are new lines.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { normalPlate, phoneDigits } from '@shop/domain';
import type { Db } from '@shop/pg';

export type SeedLine = {
  code: string;
  desc: string;
  qty: number;
  unit: number /* cents */;
  /** Default 'part'. */
  kind?: 'part' | 'labor' | 'other';
};

export type SeedInvoice = {
  no: string;
  /** null: a bill whose date InvoMax had wrong (stored as ''). */
  date: string | null;
  name: string;
  phone: string;
  plate: string;
  vehicle: string;
  total: number /* cents */;
  lines: SeedLine[];
  /** As InvoMax kept them, when not the name's words. */
  first?: string;
  last?: string;
  /** Cents. parts and labor default to the sum of the lines of that kind; the rest to 0. */
  parts?: number;
  labor?: number;
  supplies?: number;
  discount?: number;
  deposit?: number;
  tax?: number;
  balance?: number;
  tax_rate?: number;
  /** When a v1 import found the bill gone from InvoMax; default '' (not gone). */
  gone_at?: string;
};

/** The shape of the repo's vehicles.json: make -> model -> [first year, last year]. */
export type Vehicles = Record<string, Record<string, [number, number]>>;

// ---- parseVehicle, copied unchanged from libs/invomax/src/vehicle.ts (deleted) ----

type ParsedVehicle = { year: number | null; make: string; model: string; trim: string };

const ALIASES: Record<string, string> = { CHEVY: 'CHEVROLET', VW: 'VOLKSWAGEN', MERCEDES: 'MERCEDES-BENZ' };

const squash = (s: string): string => s.toUpperCase().replace(/[\s-]+/g, '');

function parseVehicle(text: string, v: Vehicles): ParsedVehicle {
  let words = text.trim().split(/\s+/).filter(Boolean);
  let year: number | null = null;
  if (words.length > 0 && /^\d{4}$/.test(words[0] as string)) {
    year = Number(words[0]);
    words = words.slice(1);
  } else if (words.length > 0 && /^\d{2}$/.test(words[0] as string)) {
    const yy = Number(words[0]);
    year = yy <= 40 ? 2000 + yy : 1900 + yy;
    words = words.slice(1);
  }

  const makes = new Map<string, string>(); // squashed name -> make
  for (const make of Object.keys(v)) makes.set(squash(make), make);
  for (const [alias, make] of Object.entries(ALIASES)) if (v[make]) makes.set(squash(alias), make);

  let make = '';
  let used = 0;
  for (let n = Math.min(3, words.length); n >= 1 && !make; n--) {
    const hit = makes.get(squash(words.slice(0, n).join(' ')));
    if (hit) {
      make = hit;
      used = n;
    }
  }
  if (!make) return { year, make: '', model: '', trim: words.join(' ') };

  const rest = words.slice(used);
  const models = new Map<string, string>();
  for (const m of Object.keys(v[make] as Record<string, [number, number]>)) models.set(squash(m), m);
  let model = '';
  let modelWords = 0;
  for (let n = Math.min(4, rest.length); n >= 1 && !model; n--) {
    const hit = models.get(squash(rest.slice(0, n).join(' ')));
    if (hit) {
      model = hit;
      modelWords = n;
    }
  }
  return { year, make, model, trim: rest.slice(modelWords).join(' ') };
}

// ---- the import's rules ----

const NO_VEHICLE: ParsedVehicle = { year: null, make: '', model: '', trim: '' };

/**
 * The repo's vehicles.json: the first found from the working folder up (Jest and Playwright run inside the repo),
 * or null when none is found or it can't be read: lines then get no vehicle.
 */
function repoVehicles(): Vehicles | null {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const path = join(dir, 'vehicles.json');
    if (existsSync(path)) {
      try {
        const v: unknown = JSON.parse(readFileSync(path, 'utf8'));
        return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Vehicles) : null;
      } catch {
        return null;
      }
    }
    if (dirname(dir) === dir) return null;
  }
}

/** The name's words: last is the last word, first the words before it (as InvoMax's records were read). */
function nameParts(name: string): { first: string; last: string } {
  const words = name.trim().replace(/ {2,}/g, ' ').split(' ').filter(Boolean);
  return { first: words.slice(0, -1).join(' '), last: words.at(-1) ?? '' };
}

/**
 * Writes the bills, their lines and one legacy_imports row for shop `shopId`, in one transaction.
 * `vehicles`: what the lines' vehicle text is read against (phase 1: the vehicles.json next to invomax.db);
 * default the repo's vehicles.json, null for none.
 */
export async function seedLegacy(
  db: Db,
  shopId: number,
  invoices: SeedInvoice[],
  opts: { vehicles?: Vehicles | null } = {},
): Promise<void> {
  const vehicles = opts.vehicles === undefined ? repoVehicles() : opts.vehicles;
  const cache = new Map<string, ParsedVehicle>();
  const vehicleOf = (text: string): ParsedVehicle => {
    if (!vehicles) return NO_VEHICLE;
    let v = cache.get(text);
    if (!v) cache.set(text, (v = parseVehicle(text, vehicles)));
    return v;
  };
  const now = new Date().toISOString().slice(0, 19);
  const amount = (l: SeedLine): number => Math.round(l.qty * l.unit);
  const sum = (i: SeedInvoice, kind: string): number =>
    i.lines.filter((l) => (l.kind ?? 'part') === kind).reduce((n, l) => n + amount(l), 0);
  const bills: unknown[][] = [];
  const lines: unknown[][] = [];
  for (const i of invoices) {
    const named = nameParts(i.name);
    bills.push([
      i.no, i.date ?? '', i.name, i.first ?? named.first, i.last ?? named.last, phoneDigits(i.phone), i.plate,
      i.parts ?? sum(i, 'part'), i.labor ?? sum(i, 'labor'), i.supplies ?? 0, i.discount ?? 0, i.deposit ?? 0,
      i.tax ?? 0, i.total, i.balance ?? 0, i.tax_rate ?? 0, i.gone_at ?? '', normalPlate(i.plate),
    ]);
    const v = vehicleOf(i.vehicle);
    for (const [k, l] of i.lines.entries())
      lines.push([i.no, k + 1, l.code, l.desc, l.kind ?? 'part', l.qty, l.unit, amount(l), i.vehicle, v.year, v.make, v.model, v.trim]);
  }
  await db.withShop(shopId, async (q) => {
    // many rows per statement (one array per column, unnest'ed): 50 000 bills seed in seconds, not minutes
    for (let at = 0; at < bills.length; at += CHUNK) {
      await q.run(
        `INSERT INTO legacy_invoices (shop_id, invoice_no, "date", "key", name, "first", "last", phone, plate, address, parts,
           labor, supplies, discount, deposit, tax, total, balance, tax_rate, hash, lines_hash, first_seen, updated_at,
           gone_at, plate_norm)
         SELECT $1, no, d, '', name, f, l, phone, plate, '', parts, labor, supplies, discount, deposit, tax, total, balance,
           rate, '', '', $2, $2, gone, pn
         FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::int[], $11::int[],
           $12::int[], $13::int[], $14::int[], $15::int[], $16::int[], $17::int[], $18::float8[], $19::text[], $20::text[])
           AS x(no, d, name, f, l, phone, plate, parts, labor, supplies, discount, deposit, tax, total, balance, rate, gone, pn)`,
        [shopId, now, ...columns(bills.slice(at, at + CHUNK), 18)],
      );
    }
    for (let at = 0; at < lines.length; at += CHUNK) {
      await q.run(
        `INSERT INTO legacy_lines (shop_id, invoice_no, line_no, code, description, kind, qty, unit, amount, vehicle, year,
           make, model, trim)
         SELECT $1, x.* FROM unnest($2::text[], $3::int[], $4::text[], $5::text[], $6::text[], $7::float8[], $8::int[],
           $9::int[], $10::text[], $11::int[], $12::text[], $13::text[], $14::text[]) AS x`,
        [shopId, ...columns(lines.slice(at, at + CHUNK), 13)],
      );
    }
    await q.run(
      `INSERT INTO legacy_imports (shop_id, started, finished, ok, tries, invoices, lines, added, changed, gone)
       VALUES ($1, $2, $3, 1, 1, $4, $5, $6, 0, 0)`,
      [shopId, now, now, invoices.length, lines.length, invoices.length],
    );
  });
}

const CHUNK = 5000;

/** Rows as `n` column arrays. */
function columns(rows: unknown[][], n: number): unknown[][] {
  const out: unknown[][] = Array.from({ length: n }, () => []);
  for (const r of rows) for (let c = 0; c < n; c++) (out[c] as unknown[]).push(r[c]);
  return out;
}
