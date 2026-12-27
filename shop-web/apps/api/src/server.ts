// The listening server (shop.py serve() + pinweb.OnlyServer): one copy per port, stalled clients cut off.
import { createServer, type RequestListener, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { OwnBills } from './billing/ownbills';
import { createApp } from './app';
import { className, logLine, poolGuard } from './http/log';
import { type Config, NO_DATABASE, retiredFilesWarning } from './config';
import { History } from './history/bills';
import { LinkStore } from './history/links';
import { CatalogStore } from './catalog/store';
import type { Deps, SignInParts } from './http/deps';
import { JobIndex } from './jobs/index';
import { JobMap } from './jobs/jobmap';
import { Audit } from './people/audit';
import { Invites } from './people/invites';
import { Memberships } from './people/memberships';
import { Passkeys } from './people/passkeys';
import { People } from './people/people';
import { RateLimit } from './people/ratelimit';
import { Db } from './pg/db';
import { pending } from './pg/migrate';
import { SettingsStore } from './settings/store';
import { type PurgeOpts, startPurge } from './purge';
import { Google } from './signin/google';
import { PasskeyCeremonies } from './signin/passkeys';
import { Sessions } from './signin/sessions';
import { TicketStore } from './store';

export const STALL_MS = 20_000; // a client may take this long to send a request; then it ends with no reply

/** stallMs: the stall limit (tests shorten it); log: where server errors after listening go (shop.log). */
export type ListenOpts = { stallMs?: number; log?: string };

/**
 * Listens on host:port alone (exclusive: a second copy fails with EADDRINUSE, as OnlyServer). A request
 * not fully received in stallMs is dropped without a reply; other malformed requests get Node's bare 400.
 * An error after listening (EMFILE, a failed accept) is logged as `error <Class>`; the server keeps serving.
 */
export function listen(app: RequestListener, where: { host: string; port: number }, opts: ListenOpts = {}): Promise<Server> {
  const stall = opts.stallMs ?? STALL_MS;
  const server = createServer(
    { requestTimeout: stall, headersTimeout: stall, connectionsCheckingInterval: Math.min(1000, Math.max(stall / 4, 50)) },
    app,
  );
  server.requestTimeout = stall;
  server.headersTimeout = stall;
  server.on('clientError', (err: NodeJS.ErrnoException, socket: Socket) => {
    if (err.code !== 'ERR_HTTP_REQUEST_TIMEOUT' && socket.writable && socket.bytesWritten === 0)
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
  });
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen({ host: where.host, port: where.port, exclusive: true }, () => {
      server.off('error', fail);
      server.on('error', (e) => {
        if (opts.log) logLine(opts.log, `error ${className(e)}`);
      });
      ok(server);
    });
  });
}

/**
 * The links between tickets and bills, our own bills, Bill history (with the shop's old bills) and the job index:
 * all on Postgres, each call in the request's shop transaction.
 */
export type HistoryParts = {
  links: LinkStore;
  ownBills: OwnBills;
  history: History;
  jobs: JobIndex;
  settings: SettingsStore;
  catalog: CatalogStore;
};

/**
 * Makes the parts Bill history, our bills (with the shop settings) and the job index (with the shop's catalog) need
 * (nothing to open: the job index is built per shop on first use).
 */
export function openHistory(store: TicketStore): HistoryParts {
  const links = new LinkStore();
  const settings = new SettingsStore();
  const catalog = new CatalogStore();
  const ownBills = new OwnBills(store, settings);
  return { links, ownBills, history: new History(store, ownBills), jobs: new JobIndex(new JobMap(), catalog), settings, catalog };
}

/**
 * Google (only once its client id and secret and APP_ORIGIN are set), sessions and the sign-in stores, on `pg`, with
 * the clock `now` (seconds).
 */
export function openSignIn(pg: Db, config: Config, now: () => number = () => Date.now() / 1000): SignInParts {
  const google =
    config.google && config.appOrigin
      ? new Google({ issuer: config.oidcIssuer, ...config.google, redirectUri: `${config.appOrigin}/auth/google/callback` })
      : null;
  const sessions = new Sessions(pg, { techSignIn: config.techSignIn, now });
  const passkeys = new Passkeys(now);
  return {
    google,
    sessions,
    people: new People(now),
    memberships: new Memberships(now),
    invites: new Invites(now),
    passkeys,
    webauthn: new PasskeyCeremonies(sessions, passkeys, config.appOrigin, now),
    audit: new Audit(now),
    rateLimit: new RateLimit(now),
    now,
  };
}

/** Why the server won't start on a database that lacks migrations, and what to run. */
const notMigrated = (missing: string[]): string =>
  `The database is missing migrations: ${missing.join(', ')}. Run: node shop-web/apps/api/dist/main.js migrate ` +
  '(with DATABASE_OWNER_URL set to the database as its owner), then start the server again.';

/**
 * Opens Postgres (config.databaseUrl), refuses to start unless every migration is applied, and serves. Every active
 * shop's deleted tickets due for the purge go at start (before this resolves) and every hour (opts.clock /
 * opts.schedule: tests' own).
 */
export async function startServer(
  config: Config,
  opts: ListenOpts & PurgeOpts = {},
): Promise<{ port: number; close(): Promise<void> }> {
  const { clock, schedule, ...listenOpts } = opts;
  if (!config.databaseUrl) throw new Error(NO_DATABASE);
  const pg = Db.open(config.databaseUrl, { onError: poolGuard(config.log) });
  let server: Server;
  let purge: ReturnType<typeof startPurge>;
  try {
    const missing = await pending(pg);
    if (missing.length) throw new Error(notMigrated(missing));
    const store = new TicketStore();
    const deps: Deps = { pg, store, config, ...openHistory(store), ...openSignIn(pg, config) };
    server = await listen(createApp(deps), config, { log: config.log, ...listenOpts });
    // straight after listening: a second copy that failed above changed nothing
    try {
      purge = startPurge(pg, store, config.log, { clock, schedule });
      await purge.started;
    } catch (e) {
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      throw e;
    }
  } catch (e) {
    await pg.close();
    throw e;
  }
  const retired = retiredFilesWarning(config.root); // a v1 folder: say its settings files are ignored now
  if (retired) console.warn(retired);
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : config.port,
    close: async () => {
      await purge.stop();
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      await pg.close();
    },
  };
}
