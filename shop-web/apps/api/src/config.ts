// Where the server's files are and where it listens (shop.py's constants). A shop's own settings (the bill header,
// technicians, rule, logo, parts catalog) are in Postgres (settings/, catalog/), set with the `shop-setup` command.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export type Config = {
  host: string;
  port: number;
  root: string;
  vehicles: string;
  web: string;
  setup: string;
  log: string;
  /** The Postgres database, as the app role (`DATABASE_URL`); '' when unset. */
  databaseUrl: string;
  /** The shop the sign-in pages and the `admin` command serve (`MYOPIC_SHOP`, a slug; default shop-1). */
  shopSlug: string;
  app: string;
};

export const HOST = '127.0.0.1'; // loopback only: a reverse proxy in front takes outside requests
export const PORT = 8081;
export const DEFAULT_SHOP = 'shop-1';
export const NO_DATABASE = 'Set DATABASE_URL to the Postgres database (as the app role).';
export const NO_OWNER_DATABASE = 'Set DATABASE_OWNER_URL to the Postgres database (as its owner) to migrate it.';

/** SHOP_ROOT, else the nearest folder at or above `start` holding web/admin.html (the repo root). */
function shopRoot(env: NodeJS.ProcessEnv, start: string): string {
  if (env['SHOP_ROOT']) return resolve(env['SHOP_ROOT']);
  for (let d = resolve(start); ; d = dirname(d)) {
    if (existsSync(join(d, 'web', 'admin.html'))) return d;
    if (dirname(d) === d) break;
  }
  throw new Error('web/admin.html not found; set SHOP_ROOT to the folder holding web/');
}

function port(text: string | undefined): number {
  if (text === undefined || text === '') return PORT;
  const n = Number(text);
  if (!/^[0-9]{1,5}$/.test(text) || n > 65535) throw new Error(`SHOP_PORT must be a port number, not ${JSON.stringify(text)}`);
  return n;
}

/** v1's per-shop files, which the server no longer reads: `shop-setup` loads them into a shop. */
export const RETIRED_FILES = ['shop-settings.json', 'parts.csv', 'logo.png', 'logo.jpg', 'logo.jpeg', 'logo.svg'] as const;

/** The start-up warning for the retired files still in `root`, or null when there are none. */
export function retiredFilesWarning(root: string): string | null {
  const found = RETIRED_FILES.filter((f) => existsSync(join(root, f)));
  return found.length ? `${found.join(', ')} are no longer read; load them into the shop with shop-setup.` : null;
}

/** The files in the repo root (vehicles.json, web/, setup_code.txt, shop.log) and the database's env. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, start: string = __dirname): Config {
  const root = shopRoot(env, start);
  const at = (name: string): string => join(root, name);
  return {
    host: HOST,
    port: port(env['SHOP_PORT']),
    root,
    vehicles: at('vehicles.json'),
    web: at('web'),
    setup: at('setup_code.txt'),
    log: at('shop.log'),
    databaseUrl: env['DATABASE_URL'] ?? '',
    shopSlug: env['MYOPIC_SHOP'] || DEFAULT_SHOP,
    app: join(root, 'shop-web', 'apps', 'admin-app', 'dist'),
  };
}
