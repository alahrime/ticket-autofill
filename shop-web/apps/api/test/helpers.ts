// A real server on a free port over a temp SHOP_ROOT and a fresh Postgres database with the shop-1 shop, and a
// client like tests/test_shop.py's call(). People are signed in through the stores (signInAs); signin.spec runs the
// whole Google flow against the fake issuer.
import { copyFileSync, cpSync, existsSync, readFileSync } from 'node:fs';
import { request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Ticket } from '@shop/domain';
import { type Db, type Q } from '@shop/pg';
import type { FakeGoogle } from '@shop/oidc-testing';
import { freshDb, type SeedInvoice, seedLegacy, type TestDb } from '@shop/pg-testing';
import type { Role } from '../src/accounts';
import { parseParts } from '../src/catalog/csv';
import { createApp } from '../src/app';
import { type Config, loadConfig } from '../src/config';
import type { History } from '../src/history/bills';
import type { LinkStore } from '../src/history/links';
import type { Deps } from '../src/http/deps';
import { sessionName } from '../src/http/security';
import { listen, openHistory, openSignIn } from '../src/server';
import { type SaveOpts, TicketStore } from '../src/store';
import { REPO_ROOT, tempDir } from './tmp';

export const ADMIN = 'Owner Test';
/** shop-1's two technician members. */
export const TECHS = ['Al Fixit', 'Bo Wrench'] as const;
/** A made-up Google client for the fake issuer. */
export const CLIENT = { id: 'made-up-client-id', secret: 'made-up-client-secret' };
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

/** A signed-in session's Cookie header value. */
export type Agent = string;

export type TestServer = {
  base: string;
  config: Config;
  /** The test's Postgres database (pools as the app role and the owner); dropped on close. */
  pgDb: TestDb;
  pg: Db;
  /** The shop-1 shop the default people are members of. */
  shopId: number;
  /** fn in one transaction for shop-1. */
  inShop<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  /** The routes' ticket store (stateless: every call takes an in-shop q). */
  store: TicketStore;
  /** shop-1's tickets through `store`, each call in its own transaction. */
  tickets: ShopTickets;
  server: Server;
  /** The links, Bill history (shop-1's old bills are its legacy_* rows) and the rest of the routes' parts. */
  links: LinkStore;
  history: History;
  deps: Deps;
  /** shop-1's members by name -> membership id. */
  ids: Record<string, number>;
  /** GET without data; POST with it. Objects go as JSON to /api/ paths, as a form elsewhere. */
  call(path: string, data?: unknown, cookie?: string, headers?: Record<string, string>): Promise<Reply>;
  /** A new session for shop-1's admin (ADMIN). */
  admin(): Promise<Agent>;
  /** A new session for one of shop-1's technicians. */
  tech(name: string): Promise<Agent>;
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

/** A made-up person's Google sub and email, from their name. */
const madeUp = (label: string): { sub: string; email: string } => {
  const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return { sub: `made-up-sub-${key}`, email: `${key}@example.test` };
};

/** The made-up person `label` as an active `role` member of `shopId` (made, or turned back on) -> the membership id. */
async function member(deps: Deps, shopId: number, role: Role, label: string): Promise<{ id: number; personId: number }> {
  const person = await deps.pg.platform((q) => deps.people.upsertBySub(q, { ...madeUp(label), name: label }));
  const id = await deps.pg.withShop(shopId, async (q) => {
    const had = await q.one<{ id: number }>('SELECT id FROM memberships WHERE person_id = $1', [person.id]);
    if (!had) return (await deps.memberships.create(q, person.id, role)).id;
    await q.run('UPDATE memberships SET role = $2, active = true WHERE id = $1', [had.id, role]);
    return had.id;
  });
  return { id, personId: person.id };
}

/**
 * Signs `label` (a made-up person, made on first use with their Google sub and email from the name) in to shop
 * `shopSlug` as `role` through the stores: a person, an active membership and a session -> its cookie. An admin is
 * enrolled (a made-up passkey row, unless they have one) and the session confirmed just now, so a sensitive action
 * goes through; `enrolled: false` leaves a new admin with no passkey and the session unconfirmed.
 */
export async function signInAs(
  s: Pick<TestServer, 'deps'>,
  shopSlug: string,
  role: Role,
  label: string,
  opts: { enrolled?: boolean } = {},
): Promise<Agent> {
  const { deps } = s;
  const shop = await deps.pg.platform((q) => q.one<{ id: number }>('SELECT id FROM shops WHERE slug = $1', [shopSlug]));
  if (!shop) throw new Error(`no shop ${shopSlug}`);
  const m = await member(deps, shop.id, role, label);
  const token = await deps.pg.withShop(shop.id, async (q) => {
    const t = await deps.sessions.create(q, { id: m.id, role }, { id: m.personId });
    if (role === 'admin' && opts.enrolled !== false) {
      if (!(await deps.passkeys.list(q, m.id)).length)
        await deps.passkeys.add(q, {
          membershipId: m.id,
          credentialId: `made-up-credential-${m.id}`,
          publicKey: Buffer.from('made-up-public-key'),
          counter: 0,
          transports: [],
          label: 'Made-up passkey',
        });
      await deps.sessions.confirm(q, t);
    }
    return t;
  });
  return `${sessionName(deps.config.appOrigin)}=${token}`;
}

export type ServerOpts = {
  /** Make shop-1's admin (default true). */
  admin?: boolean;
  stallMs?: number;
  legacy?: SeedInvoice[];
  /** Sign-in through this fake Google (none: Google's values unset, "Sign-in isn't set up yet."). */
  google?: FakeGoogle;
  /** MYOPIC_TECH_SIGNIN: on here unless false, so the technician flows stay tested. */
  techSignIn?: boolean;
  /** APP_ORIGIN (default http://app.example.test). */
  appOrigin?: string;
  /** The sign-in clock, in seconds. */
  now?: () => number;
};

/**
 * Temp SHOP_ROOT holding a copy of web/ and vehicles.json, a fresh DB with the repo's parts.csv as shop-1's catalog,
 * and shop-1's admin and two technicians as members (made-up people).
 * `legacy`: old bills seeded into shop-1's legacy_invoices before the server starts (none: the shop has no old bills
 * until seedLegacy adds some).
 */
export async function makeServer(opts: ServerOpts = {}): Promise<TestServer> {
  const { dir, done } = tempDir();
  cpSync(join(REPO_ROOT, 'web'), join(dir, 'web'), { recursive: true });
  copyFileSync(join(REPO_ROOT, 'vehicles.json'), join(dir, 'vehicles.json'));
  const pgDb = await freshDb();
  const shopId = await pgDb.shop('shop-1');
  const inShop = <T>(fn: (q: Q) => Promise<T>): Promise<T> => pgDb.db.withShop(shopId, fn);
  const config = loadConfig({
    SHOP_ROOT: dir,
    SHOP_PORT: '0',
    DATABASE_URL: pgDb.url,
    APP_ORIGIN: opts.appOrigin ?? 'http://app.example.test',
    MYOPIC_TECH_SIGNIN: opts.techSignIn === false ? 'off' : 'on',
    ...(opts.google ? { OIDC_ISSUER: opts.google.issuer, GOOGLE_CLIENT_ID: CLIENT.id, GOOGLE_CLIENT_SECRET: CLIENT.secret } : {}),
  });
  if (opts.legacy) await seedLegacy(pgDb.db, shopId, opts.legacy);
  const store = new TicketStore();
  const parts = openHistory(store);
  await inShop((q) => parts.catalog.replace(q, parseParts(readFileSync(join(REPO_ROOT, 'parts.csv'), 'utf8'))));
  const deps: Deps = { pg: pgDb.db, store, config, ...parts, ...openSignIn(pgDb.db, config, opts.now) };
  const ids: Record<string, number> = {};
  if (opts.admin !== false) ids[ADMIN] = (await member(deps, shopId, 'admin', ADMIN)).id;
  for (const name of TECHS) ids[name] = (await member(deps, shopId, 'mechanic', name)).id;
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
  return {
    base,
    config,
    pgDb,
    pg: pgDb.db,
    shopId,
    inShop,
    store,
    tickets: shopTickets(pgDb.db, shopId, store),
    server,
    links: parts.links,
    history: parts.history,
    deps,
    ids,
    call,
    admin: () => signInAs({ deps }, 'shop-1', 'admin', ADMIN),
    tech: (name) => signInAs({ deps }, 'shop-1', 'mechanic', name),
    log: () => (existsSync(config.log) ? readFileSync(config.log, 'utf8') : ''),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
      await pgDb.drop();
      done();
    },
  };
}
