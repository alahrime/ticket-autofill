// The listening server (shop.py serve() + pinweb.OnlyServer): one copy per port, stalled clients cut off.
import { existsSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { Socket } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { Accounts, shopIdBySlug } from './accounts';
import { OwnBills } from './billing/ownbills';
import { createApp } from './app';
import { className, logLine } from './http/log';
import { type Config, NO_DATABASE } from './config';
import { openDb } from './db';
import { History } from './history/bills';
import { LinkStore } from './history/links';
import type { Deps } from './http/deps';
import { JobIndex } from './jobs/index';
import { JobMap } from './jobs/jobmap';
import { emptyImDb, openImDb } from './legacy/imdb';
import { Db } from './pg/db';
import { type PurgeOpts, startPurge } from './purge';
import { makeSetupCode } from './routes/auth';
import { sqliteBillTables } from './sqlite-tickets';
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
 * invomax.db's old bills (read-only; none when the file is missing, and it is never made), the links between
 * tickets and bills and our own bills (both on Postgres), Bill history's read-only connection and the job index.
 */
export type HistoryParts = { im: DatabaseSync; links: LinkStore; ownBills: OwnBills; history: History; jobs: JobIndex; close(): void };

/** Opens what Bill history needs next to tickets.db (`db`); close() closes what it opened, never `db`. */
export function openHistory(config: Config, db: DatabaseSync, store: TicketStore): HistoryParts {
  const im = existsSync(config.invomaxDb) ? openImDb(config.invomaxDb) : emptyImDb();
  try {
    sqliteBillTables(db); // before the read-only connection looks for them
    const links = new LinkStore();
    const ownBills = new OwnBills(store, config);
    const jobs = new JobIndex(new JobMap(db), im, config.catalog); // makes job_map; built on first use
    const history = new History(config.db, config.invomaxDb);
    return {
      im,
      links,
      ownBills,
      history,
      jobs,
      close: () => {
        history.close();
        im.close();
      },
    };
  } catch (e) {
    im.close();
    throw e;
  }
}

/**
 * Opens Postgres (config.databaseUrl) and tickets.db (the tables not on Postgres yet) and serves; for the sign-in shop (config.shopSlug, when the
 * database has it) the kiosk's old sessions go and, with no admin yet, a setup code is made. Every active shop's
 * deleted tickets due for the purge go at start (before this resolves) and every hour (opts.clock / opts.schedule:
 * tests' own).
 */
export async function startServer(
  config: Config,
  opts: ListenOpts & PurgeOpts = {},
): Promise<{ port: number; close(): Promise<void> }> {
  const { clock, schedule, ...listenOpts } = opts;
  if (!config.databaseUrl) throw new Error(NO_DATABASE);
  const pg = Db.open(config.databaseUrl);
  let db: DatabaseSync | undefined;
  let server: Server;
  let purge: ReturnType<typeof startPurge>;
  let parts: HistoryParts | undefined;
  try {
    db = openDb(config.db);
    const store = new TicketStore();
    const accounts = new Accounts(pg);
    parts = openHistory(config, db, store);
    const { links, ownBills, history, jobs } = parts;
    const deps: Deps = { pg, store, accounts, config, links, history, jobs, ownBills };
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
    parts?.close();
    db?.close();
    await pg.close();
    throw e;
  }
  const address = server.address();
  const opened = parts;
  const sqlite = db;
  return {
    port: typeof address === 'object' && address ? address.port : config.port,
    close: async () => {
      await purge.stop();
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      opened.close();
      sqlite.close();
      await pg.close();
    },
  };
}
