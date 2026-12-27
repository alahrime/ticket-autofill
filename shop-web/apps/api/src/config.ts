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
  log: string;
  /** The Postgres database, as the app role (`DATABASE_URL`); '' when unset. */
  databaseUrl: string;
  app: string;
  /** The address people open (`APP_ORIGIN`, e.g. https://app.example.com): Google returns there; '' when unset. */
  appOrigin: string;
  /** The OpenID Connect issuer (`OIDC_ISSUER`): Google, unless tests point it at their fake. */
  oidcIssuer: string;
  /** Google's client for this app (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`); null until both are set. */
  google: { clientId: string; clientSecret: string } | null;
  /** Technicians sign in too (`MYOPIC_TECH_SIGNIN=on`); off in v2.0. */
  techSignIn: boolean;
};

export const HOST = '127.0.0.1'; // loopback only: a reverse proxy in front takes outside requests
export const PORT = 8081;
export const GOOGLE_ISSUER = 'https://accounts.google.com';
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

/** APP_ORIGIN: an http(s) origin only (no path, query or trailing slash), or '' when unset. */
function appOrigin(text: string | undefined): string {
  if (!text) return '';
  let u: URL | null = null;
  try {
    u = new URL(text);
  } catch {
    // not a URL
  }
  if (!u || !/^https?:$/.test(u.protocol) || u.origin !== text)
    throw new Error(`APP_ORIGIN must be an address like https://app.example.com, not ${JSON.stringify(text)}`);
  return u.origin;
}

/** OIDC_ISSUER: an http(s) URL; Google's when unset. */
function issuer(text: string | undefined): string {
  if (!text) return GOOGLE_ISSUER;
  if (!/^https?:\/\/[^\s]+$/.test(text)) throw new Error(`OIDC_ISSUER must be an http(s) address, not ${JSON.stringify(text)}`);
  return text;
}

/** MYOPIC_TECH_SIGNIN: on or off (the default). */
export function techSignIn(text: string | undefined): boolean {
  if (text === undefined || text === '' || text === 'off') return false;
  if (text === 'on') return true;
  throw new Error(`MYOPIC_TECH_SIGNIN must be on or off, not ${JSON.stringify(text)}`);
}

/** v1's per-shop files, which the server no longer reads: `shop-setup` loads them into a shop. */
export const RETIRED_FILES = ['shop-settings.json', 'parts.csv', 'logo.png', 'logo.jpg', 'logo.jpeg', 'logo.svg'] as const;

/** The start-up warning for the retired files still in `root`, or null when there are none. */
export function retiredFilesWarning(root: string): string | null {
  const found = RETIRED_FILES.filter((f) => existsSync(join(root, f)));
  return found.length ? `${found.join(', ')} are no longer read; load them into the shop with shop-setup.` : null;
}

/** The files in the repo root (vehicles.json, web/, shop.log), the database's and sign-in's env. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, start: string = __dirname): Config {
  const root = shopRoot(env, start);
  const at = (name: string): string => join(root, name);
  return {
    host: HOST,
    port: port(env['SHOP_PORT']),
    root,
    vehicles: at('vehicles.json'),
    web: at('web'),
    log: at('shop.log'),
    databaseUrl: env['DATABASE_URL'] ?? '',
    app: join(root, 'shop-web', 'apps', 'admin-app', 'dist'),
    appOrigin: appOrigin(env['APP_ORIGIN']),
    oidcIssuer: issuer(env['OIDC_ISSUER']),
    google: env['GOOGLE_CLIENT_ID'] && env['GOOGLE_CLIENT_SECRET'] ? { clientId: env['GOOGLE_CLIENT_ID'], clientSecret: env['GOOGLE_CLIENT_SECRET'] } : null,
    techSignIn: techSignIn(env['MYOPIC_TECH_SIGNIN']),
  };
}
