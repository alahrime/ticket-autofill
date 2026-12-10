// A real server on a free port over a temp SHOP_ROOT and a fresh Postgres database with the shop-1 shop, and a
// client like tests/test_shop.py's call().
import { copyFileSync, cpSync, existsSync, readFileSync } from 'node:fs';
import { request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Ticket } from '@shop/domain';
import { type Db, type Q } from '@shop/pg';
import { freshDb, type TestDb } from '@shop/pg-testing';
import { Accounts } from '../src/accounts';
import { createApp } from '../src/app';
import { type Config, loadConfig } from '../src/config';
import { openDb } from '../src/db';
import type { History } from '../src/history/bills';
import type { LinkStore } from '../src/history/links';
import type { Deps } from '../src/http/deps';
import { listen, openHistory } from '../src/server';
import { SqliteTickets } from '../src/sqlite-tickets';
import { type SaveOpts, TicketStore } from '../src/store';
import { type SeedInvoice, seedLegacy } from './legacy-seed';
import { REPO_ROOT, tempDir } from './tmp';

export const ADMIN = 'Owner Test';
export const PASSWORD = 'made-up-pass-1';
export const PINS: Record<string, string> = { 'Al Fixit': '246810', 'Bo Wrench': '135790' };
export const CAR = {
  first: 'Jane',
  last: 'Testcase',
  phone: '555 010 0000',
  year: '2019',
  make: 'Cadillac',
  model: 'XT5',
  plate: 'tst-0001',
  request: 'brakes squeak',
};

export type Reply = {
  status: number;
  /** Parsed JSON, else the body as text. */
  body: unknown;
  text: string;
  headers: IncomingHttpHeaders;
};

/** One request on its own connection (Connection: close, as urllib). */
export function send(
  base: string,
  method: string,
  path: string,
  body?: Buffer,
  headers: Record<string, string> = {},
): Promise<Reply> {
  return new Promise((ok, fail) => {
    const req = request(base + path, { method, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed: unknown = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          // not JSON: the text
        }
        ok({ status: res.statusCode ?? 0, body: parsed, text, headers: res.headers });
      });
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end(body);
  });
}

/** The sid cookie a reply set, as a Cookie header value. */
export function sid(r: Reply): string {
  const c = r.headers['set-cookie']?.[0];
  if (!c) throw new Error(`no Set-Cookie (status ${r.status})`);
  return c.split(';')[0] as string;
}

export type TestServer = {
  base: string;
  config: Config;
  /** The test's Postgres database (pools as the app role and the owner); dropped on close. */
  pgDb: TestDb;
  pg: Db;
  /** The shop-1 shop every sign-in page serves. */
  shopId: number;
  /** fn in one transaction for shop-1. */
  inShop<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  /** tickets.db: the tables not on Postgres yet (the job map, and what Bill history reads). */
  db: DatabaseSync;
  /** The routes' ticket store (stateless: every call takes an in-shop q). */
  store: TicketStore;
  /** shop-1's tickets through `store`, each call in its own transaction. */
  tickets: ShopTickets;
  /** TEMPORARY (until Task 5): tickets.db's tickets, which Bill history still reads. */
  sqliteTickets: SqliteTickets;
  accounts: Accounts;
  server: Server;
  /** invomax.db, read-only (an empty in-memory one when there is none), the links and Bill history. */
  im: DatabaseSync;
  links: LinkStore;
  history: History;
  deps: Deps;
  ids: Record<string, number>;
  /** GET without data; POST with it. Objects go as JSON to /api/ paths, as a form elsewhere. */
  call(path: string, data?: unknown, cookie?: string, headers?: Record<string, string>): Promise<Reply>;
  signIn(role: 'admin' | 'mechanic', name: string, secret: string): Promise<string>;
  admin(password?: string): Promise<string>;
  tech(name: string): Promise<string>;
  log(): string;
  close(): Promise<void>;
};

export type ShopTickets = {
  create(fields: Record<string, unknown>): Promise<Ticket>;
  get(id: number): Promise<Ticket | null>;
  list(statuses?: string[]): Promise<Ticket[]>;
  save(t: Ticket, version: number, opts?: SaveOpts): Promise<Ticket>;
  purge(now: Date): Promise<number>;
  /** A row written straight into tickets with `data` as given (any JSON), numbered from the shop's counter. */
  raw(status: string, data: unknown): Promise<number>;
  /** Ticket `id`'s data column as stored (undefined: no such row). */
  data(id: number): Promise<unknown>;
};

/** `store` on shop `shopId` of `db`, one transaction per call. */
export function shopTickets(db: Db, shopId: number, store: TicketStore): ShopTickets {
  const inShop = <T>(fn: (q: Q) => Promise<T>): Promise<T> => db.withShop(shopId, fn);
  return {
    create: (fields) => inShop((q) => store.create(q, fields)),
    get: (id) => inShop((q) => store.get(q, id)),
    list: (statuses) => inShop((q) => store.list(q, statuses)),
    save: (t, version, opts) => inShop((q) => store.save(q, t, version, opts)),
    purge: (now) => inShop((q) => store.purge(q, now)),
    raw: (status, data) =>
      inShop(async (q) => {
        const shop = "current_setting('app.shop_id')::int";
        const r = (await q.one<{ id: number }>(
          `INSERT INTO shop_counters (shop_id, next_ticket) VALUES (${shop}, 2) ` +
            'ON CONFLICT (shop_id) DO UPDATE SET next_ticket = shop_counters.next_ticket + 1 RETURNING next_ticket - 1 AS id',
        )) as { id: number };
        await q.run(`INSERT INTO tickets (shop_id, id, status, data, updated) VALUES (${shop}, $1, $2, $3::jsonb, '')`, [
          r.id,
          status,
          JSON.stringify(data),
        ]);
        return r.id;
      }),
    data: (id) => inShop(async (q) => (await q.one<{ data: unknown }>('SELECT data FROM tickets WHERE id = $1', [id]))?.data),
  };
}

/**
 * Temp SHOP_ROOT holding a copy of web/, parts.csv and vehicles.json, a fresh DB, and the admin and two mechanics.
 * `legacy`: old bills seeded into invomax.db before the server starts (none: the shop has no invomax.db, so bills
 * seeded later are not seen; [] makes an empty one that later seedLegacy calls add to).
 */
export async function makeServer(opts: { admin?: boolean; stallMs?: number; legacy?: SeedInvoice[] } = {}): Promise<TestServer> {
  const { dir, done } = tempDir();
  cpSync(join(REPO_ROOT, 'web'), join(dir, 'web'), { recursive: true });
  for (const f of ['parts.csv', 'vehicles.json']) copyFileSync(join(REPO_ROOT, f), join(dir, f));
  const pgDb = await freshDb();
  const shopId = await pgDb.shop('shop-1');
  const inShop = <T>(fn: (q: Q) => Promise<T>): Promise<T> => pgDb.db.withShop(shopId, fn);
  const config = loadConfig({ SHOP_ROOT: dir, SHOP_PORT: '0', DATABASE_URL: pgDb.url });
  if (opts.legacy) seedLegacy(config.invomaxDb, opts.legacy);
  const db = openDb(config.db);
  const store = new TicketStore();
  const accounts = new Accounts(pgDb.db, { iterations: 1000 }); // fast hashes
  const ids: Record<string, number> = {};
  if (opts.admin !== false) ids[ADMIN] = (await inShop((q) => accounts.add(q, ADMIN, 'admin', PASSWORD))).id;
  for (const [name, pin] of Object.entries(PINS)) ids[name] = (await inShop((q) => accounts.add(q, name, 'mechanic', pin))).id;
  const parts = openHistory(config, db, store);
  const deps: Deps = {
    pg: pgDb.db,
    store,
    accounts,
    config,
    links: parts.links,
    history: parts.history,
    jobs: parts.jobs,
    ownBills: parts.ownBills,
  };
  const server = await listen(createApp(deps), config, { stallMs: opts.stallMs });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const call: TestServer['call'] = (path, data, cookie, headers = {}) => {
    const api = path.startsWith('/api/');
    const h: Record<string, string> = cookie ? { Cookie: cookie } : {};
    let body: Buffer | undefined;
    if (data !== undefined) {
      if (Buffer.isBuffer(data)) body = data;
      else if (typeof data === 'string') body = Buffer.from(data);
      else if (api) body = Buffer.from(JSON.stringify(data));
      else body = Buffer.from(new URLSearchParams(data as Record<string, string>).toString());
      h['Content-Type'] = api ? 'application/json' : 'application/x-www-form-urlencoded';
    }
    return send(base, data === undefined ? 'GET' : 'POST', path, body, { ...h, ...headers });
  };
  const signIn: TestServer['signIn'] = async (role, name, secret) => {
    const r = await call(role === 'admin' ? '/login/admin' : '/login/tech', { name, secret });
    const home = role === 'admin' ? '/admin' : '/tech';
    if (r.status !== 303 || r.headers.location !== home) throw new Error(`sign-in failed: ${r.status}`);
    return sid(r);
  };
  return {
    base,
    config,
    pgDb,
    pg: pgDb.db,
    shopId,
    inShop,
    db,
    store,
    tickets: shopTickets(pgDb.db, shopId, store),
    sqliteTickets: new SqliteTickets(db),
    accounts,
    server,
    im: parts.im,
    links: parts.links,
    history: parts.history,
    deps,
    ids,
    call,
    signIn,
    admin: (password = PASSWORD) => signIn('admin', ADMIN, password),
    tech: (name) => signIn('mechanic', name, PINS[name] as string),
    log: () => (existsSync(config.log) ? readFileSync(config.log, 'utf8') : ''),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
      parts.close();
      db.close();
      await pgDb.drop();
      done();
    },
  };
}

/** The sign-in / setup page's error line. */
export function errLine(r: Reply): [number, string] {
  const m = /class="err">(.*?)</.exec(r.text);
  return [r.status, m ? (m[1] as string) : ''];
}
