// The listening server (shop.py serve() + pinweb.OnlyServer): one copy per port, stalled clients cut off.
import { createServer, type RequestListener, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { Accounts, shopIdBySlug } from './accounts';
import { OwnBills } from './billing/ownbills';
import { createApp } from './app';
import { className, logLine, poolGuard } from './http/log';
import { type Config, NO_DATABASE, retiredFilesWarning } from './config';
import { History } from './history/bills';
import { LinkStore } from './history/links';
import { CatalogStore } from './catalog/store';
import type { Deps } from './http/deps';
import { JobIndex } from './jobs/index';
import { JobMap } from './jobs/jobmap';
import { Db } from './pg/db';
import { pending } from './pg/migrate';
import { SettingsStore } from './settings/store';
import { type PurgeOpts, startPurge } from './purge';
import { makeSetupCode } from './routes/auth';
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

/** Why the server won't start on a database that lacks migrations, and what to run. */
const notMigrated = (missing: string[]): string =>
  `The database is missing migrations: ${missing.join(', ')}. Run: node shop-web/apps/api/dist/main.js migrate ` +
  '(with DATABASE_OWNER_URL set to the database as its owner), then start the server again.';

/**
 * Opens Postgres (config.databaseUrl), refuses to start unless every migration is applied, and serves; for the
 * sign-in shop (config.shopSlug, when the database has it) the kiosk's old sessions go and, with no admin yet, a
 * setup code is made. Every active shop's deleted tickets due for the purge go at start (before this resolves) and
 * every hour (opts.clock / opts.schedule: tests' own).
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
    const accounts = new Accounts(pg);
    const { links, ownBills, history, jobs, settings, catalog } = openHistory(store);
    const deps: Deps = { pg, store, accounts, config, links, history, jobs, ownBills, settings, catalog };
    server = await listen(createApp(deps), config, { log: config.log, ...listenOpts });
    // straight after listening: a second copy that failed above changed nothing
    try {
      const shop = await shopIdBySlug(pg, config.shopSlug);
      if (shop !== null)
        await pg.withShop(shop, async (q) => {
          await accounts.deleteKioskSessions(q);
          await makeSetupCode(q, accounts, config.setup);
        });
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
