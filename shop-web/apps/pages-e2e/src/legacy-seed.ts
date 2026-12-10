// A copy of apps/api/test/legacy-seed.ts for the e2e shops (lint forbids importing another project by path), with
// invomax.db's tables from apps/api/src/legacy/imdb.ts written out: keep the three in step.
// Made-up old (v1) bills for tests, written into invomax.db as v1's InvoMax import left them: nothing in the app
// writes old bills any more. The derived columns the readers use are filled by the import's own rules, copied
// here from the deleted apps/api/src/invomax/import.ts and libs/invomax (vehicle.ts, records.ts):
// - plate_norm: normalPlate(plate); phone: phoneDigits(phone);
// - first and last: the name's words (last is the last word), unless given;
// - each line's year, make, model and trim: parseVehicle(vehicle text, vehicles.json next to invomax.db), or none
//   when that file can't be read; amount: qty x unit, rounded.
// One im_imports row per call (ok = 1) tells the job index there are new lines.
// Seed before the server starts where you can: a server only reads an invomax.db that was there when it started.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalPlate, phoneDigits } from '@shop/domain';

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

/** invomax.db's tables and indexes (apps/api/src/legacy/imdb.ts imSchema()). */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS im_invoices (
  invoice_no TEXT PRIMARY KEY,
  "date" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  name TEXT NOT NULL,
  "first" TEXT NOT NULL,
  "last" TEXT NOT NULL,
  phone TEXT NOT NULL,
  plate TEXT NOT NULL,
  address TEXT NOT NULL,
  parts INTEGER NOT NULL,
  labor INTEGER NOT NULL,
  supplies INTEGER NOT NULL,
  discount INTEGER NOT NULL,
  deposit INTEGER NOT NULL,
  tax INTEGER NOT NULL,
  total INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  tax_rate REAL NOT NULL,
  hash TEXT NOT NULL,
  lines_hash TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  gone_at TEXT NOT NULL DEFAULT '',
  plate_norm TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS im_invoices_date ON im_invoices ("date");
CREATE INDEX IF NOT EXISTS im_invoices_plate ON im_invoices (plate);
CREATE INDEX IF NOT EXISTS im_invoices_phone ON im_invoices (phone);
CREATE INDEX IF NOT EXISTS im_invoices_name ON im_invoices (name);
CREATE TABLE IF NOT EXISTS im_lines (
  invoice_no TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  code TEXT NOT NULL,
  description TEXT NOT NULL,
  kind TEXT NOT NULL,
  qty REAL NOT NULL,
  unit INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  vehicle TEXT NOT NULL,
  year INTEGER,
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  trim TEXT NOT NULL,
  PRIMARY KEY (invoice_no, line_no)
);
CREATE INDEX IF NOT EXISTS im_lines_code ON im_lines (code);
CREATE TABLE IF NOT EXISTS im_imports (
  id INTEGER PRIMARY KEY,
  started TEXT NOT NULL,
  finished TEXT NOT NULL,
  ok INTEGER NOT NULL,
  tries INTEGER NOT NULL,
  invoices INTEGER NOT NULL,
  lines INTEGER NOT NULL,
  added INTEGER NOT NULL,
  changed INTEGER NOT NULL,
  gone INTEGER NOT NULL,
  odd INTEGER NOT NULL DEFAULT 0,
  bad INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  relabeled INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  vehicles_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS im_invoices_plate_norm ON im_invoices (plate_norm, "date");
CREATE INDEX IF NOT EXISTS im_invoices_phone_date ON im_invoices (phone, "date");
`;

// ---- parseVehicle, copied unchanged from libs/invomax/src/vehicle.ts (deleted) ----

/** The shape of the repo's vehicles.json: make -> model -> [first year, last year]. */
type Vehicles = Record<string, Record<string, [number, number]>>;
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

/** vehicles.json next to invomax.db (the shop root), or null when it can't be read: lines then get no vehicle. */
function loadVehicles(dbPath: string): Vehicles | null {
  try {
    const v: unknown = JSON.parse(readFileSync(join(dirname(dbPath), 'vehicles.json'), 'utf8'));
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Vehicles) : null;
  } catch {
    return null;
  }
}

/** The name's words: last is the last word, first the words before it (as InvoMax's records were read). */
function nameParts(name: string): { first: string; last: string } {
  const words = name.trim().replace(/ {2,}/g, ' ').split(' ').filter(Boolean);
  return { first: words.slice(0, -1).join(' '), last: words.at(-1) ?? '' };
}

/** Opens or creates dbPath with invomax.db's tables and writes the bills, their lines and one im_imports row. */
export function seedLegacy(dbPath: string, invoices: SeedInvoice[]): void {
  const vehicles = loadVehicles(dbPath);
  const cache = new Map<string, ParsedVehicle>();
  const vehicleOf = (text: string): ParsedVehicle => {
    if (!vehicles) return NO_VEHICLE;
    let v = cache.get(text);
    if (!v) cache.set(text, (v = parseVehicle(text, vehicles)));
    return v;
  };
  const now = new Date().toISOString().slice(0, 19);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(SCHEMA);
    const invoice = db.prepare(
      `INSERT INTO im_invoices (invoice_no, "date", "key", name, "first", "last", phone, plate, address, parts, labor, supplies,
         discount, deposit, tax, total, balance, tax_rate, hash, lines_hash, first_seen, updated_at, gone_at, plate_norm)
       VALUES (?, ?, '', ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, ?)`,
    );
    const line = db.prepare(
      `INSERT INTO im_lines (invoice_no, line_no, code, description, kind, qty, unit, amount, vehicle, year, make, model, trim)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let lines = 0;
    db.exec('BEGIN IMMEDIATE');
    const amount = (l: SeedLine): number => Math.round(l.qty * l.unit);
    const sum = (i: SeedInvoice, kind: string): number =>
      i.lines.filter((l) => (l.kind ?? 'part') === kind).reduce((n, l) => n + amount(l), 0);
    for (const i of invoices) {
      const named = nameParts(i.name);
      invoice.run(
        i.no, i.date ?? '', i.name, i.first ?? named.first, i.last ?? named.last, phoneDigits(i.phone), i.plate,
        i.parts ?? sum(i, 'part'), i.labor ?? sum(i, 'labor'), i.supplies ?? 0, i.discount ?? 0, i.deposit ?? 0, i.tax ?? 0,
        i.total, i.balance ?? 0, i.tax_rate ?? 0, now, now, i.gone_at ?? '', normalPlate(i.plate),
      );
      const v = vehicleOf(i.vehicle);
      i.lines.forEach((l, k) => {
        line.run(i.no, k + 1, l.code, l.desc, l.kind ?? 'part', l.qty, l.unit, amount(l), i.vehicle, v.year, v.make, v.model, v.trim);
        lines++;
      });
    }
    db.prepare(
      `INSERT INTO im_imports (started, finished, ok, tries, invoices, lines, added, changed, gone)
       VALUES (?, ?, 1, 1, ?, ?, ?, 0, 0)`,
    ).run(now, now, invoices.length, lines, invoices.length);
    db.exec('COMMIT');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
}
