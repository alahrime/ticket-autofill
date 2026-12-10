// Where the shop's files are and where the server listens (shop.py's constants).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export type Config = {
  host: string;
  port: number;
  root: string;
  db: string;
  catalog: string;
  vehicles: string;
  web: string;
  setup: string;
  log: string;
  /** The Postgres database, as the app role (`DATABASE_URL`); '' when unset. */
  databaseUrl: string;
  /** The shop the sign-in pages and the `admin` command serve (`MYOPIC_SHOP`, a slug; default shop-1). */
  shopSlug: string;
  /** The old InvoMax bills, read only (nothing writes it any more). */
  invomaxDb: string;
  app: string;
  /** The shop's details for the bill header (`"shop"` in shop-settings.json); all empty until set. */
  shopInfo: ShopInfo;
  /**
   * Technicians with no sign-in account (`"technicianNames"` in shop-settings.json): offered on the desk's
   * Technician list and accepted on a ticket, after the accounts. Default [].
   */
  technicianNames: string[];
};

export type ShopInfo = { name: string; address: string[]; phone: string; hours: string };

type Settings = { shopInfo: ShopInfo; technicianNames: string[] };

/** Shop strings print on every bill: short, one line, no control characters. */
const SHOP_TEXT_MAX = 80;
const SHOP_ADDRESS_MAX = 5;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;
const isText = (x: unknown): x is string => typeof x === 'string' && x.length <= SHOP_TEXT_MAX && !CONTROL.test(x);
/** A names-only technician: 1-40 characters once trimmed, no control characters. */
const TECH_NAME_MAX = 40;
const techName = (x: unknown): string | null => {
  if (typeof x !== 'string' || CONTROL.test(x)) return null;
  const t = x.trim();
  return t.length >= 1 && [...t].length <= TECH_NAME_MAX ? t : null;
};

/**
 * shop-settings.json: missing -> defaults; unreadable JSON or not an object -> defaults and one warning (the server
 * still starts). Each key is checked on its own: a bad one falls back to its default and is named in the one
 * warning, the good ones are kept. Other keys are ignored: a v1 file's `invomaxDir`, `backupTargets` and
 * `ownBilling` load without a warning (own billing is always on).
 */
function settings(file: string): Settings {
  const defaults: Settings = {
    shopInfo: { name: '', address: [], phone: '', hours: '' },
    technicianNames: [],
  };
  const warn = (bad: string): void =>
    console.warn(
      `shop-settings.json is not valid (${bad}); using the defaults for it. Expected: ` +
        `shop: {name, address (up to ${SHOP_ADDRESS_MAX} lines), phone, hours} (each up to ${SHOP_TEXT_MAX} characters, one line), ` +
        `technicianNames: list of names (each 1-${TECH_NAME_MAX} characters, one line).`,
    );
  if (!existsSync(file)) return defaults;
  let o: Record<string, unknown>;
  try {
    const j: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (j === null || typeof j !== 'object' || Array.isArray(j)) throw new Error('shape');
    o = j as Record<string, unknown>;
  } catch {
    warn('the file');
    return defaults;
  }
  const bad: string[] = [];
  const out: Settings = { ...defaults };

  const shop = o['shop'];
  if (shop !== undefined) {
    const s = shop !== null && typeof shop === 'object' && !Array.isArray(shop) ? (shop as Record<string, unknown>) : {};
    const { name, address, phone, hours } = s;
    if (isText(name) && isText(phone) && isText(hours) && Array.isArray(address) && address.length <= SHOP_ADDRESS_MAX && address.every(isText)) {
      out.shopInfo = { name, address: [...address], phone, hours };
    } else bad.push('shop');
  }

  const techs = o['technicianNames'];
  if (techs === undefined) {
    // default
  } else if (Array.isArray(techs)) {
    // each name on its own: a bad one is dropped (and warned about), the good ones are kept, the first spelling wins
    const seen = new Set<string>();
    for (const x of techs) {
      const n = techName(x);
      if (n === null) continue;
      const key = n.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.technicianNames.push(n);
      }
    }
    if (techs.some((x) => techName(x) === null)) bad.push('technicianNames');
  } else bad.push('technicianNames');

  if (bad.length > 0) warn(bad.join(', '));
  return out;
}

export const HOST = '127.0.0.1'; // loopback only: a reverse proxy in front takes outside requests
export const PORT = 8081;
export const DEFAULT_SHOP = 'shop-1';
export const NO_DATABASE = 'Set DATABASE_URL to the Postgres database (as the app role).';

/** SHOP_ROOT, else the nearest folder at or above `start` holding web/admin.html (the repo root). */
function shopRoot(env: NodeJS.ProcessEnv, start: string): string {
  if (env['SHOP_ROOT']) return resolve(env['SHOP_ROOT']);
  for (let d = resolve(start); ; d = dirname(d)) {
    if (existsSync(join(d, 'web', 'admin.html'))) return d;
    if (dirname(d) === d) break;
  }
  throw new Error('web/admin.html not found; set SHOP_ROOT to the folder holding tickets.db');
}

function port(text: string | undefined): number {
  if (text === undefined || text === '') return PORT;
  const n = Number(text);
  if (!/^[0-9]{1,5}$/.test(text) || n > 65535) throw new Error(`SHOP_PORT must be a port number, not ${JSON.stringify(text)}`);
  return n;
}

/** The files in the repo root (tickets.db, parts.csv, vehicles.json, web/, setup_code.txt, shop.log). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, start: string = __dirname): Config {
  const root = shopRoot(env, start);
  const at = (name: string): string => join(root, name);
  const set = settings(at('shop-settings.json'));
  return {
    host: HOST,
    port: port(env['SHOP_PORT']),
    root,
    db: at('tickets.db'),
    catalog: at('parts.csv'),
    vehicles: at('vehicles.json'),
    web: at('web'),
    setup: at('setup_code.txt'),
    log: at('shop.log'),
    databaseUrl: env['DATABASE_URL'] ?? '',
    shopSlug: env['MYOPIC_SHOP'] || DEFAULT_SHOP,
    invomaxDb: at('invomax.db'),
    app: join(root, 'shop-web', 'apps', 'admin-app', 'dist'),
    shopInfo: set.shopInfo,
    technicianNames: set.technicianNames,
  };
}
