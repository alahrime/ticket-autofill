// The 14-day purge of deleted tickets, for every active shop: once at start, then every hour while the server runs.
import { className, logLine } from './http/log';
import type { Db } from './pg/db';
import type { TicketStore } from './store';

export const PURGE_EVERY_MS = 3_600_000;

/** Runs `run` every `ms` until stop(); tests pass their own to tick by hand. */
export type Schedule = (run: () => Promise<void>, ms: number) => { stop(): void };

/** setInterval, not holding the process open. */
export const every: Schedule = (run, ms) => {
  const h = setInterval(() => void run(), ms);
  h.unref();
  return { stop: () => clearInterval(h) };
};

export type PurgeOpts = { clock?: () => Date; schedule?: Schedule };

/**
 * One purge of every active shop, each in its own transaction: logs `purged N` (all shops together) when it
 * removed any, and nothing about the tickets or the shops. A failure (the database gone, a bad clock) is logged as
 * `purge error <Class>` and never thrown; one shop's failure doesn't stop the others, and the next hour tries again.
 */
export async function purgeOnce(db: Db, store: TicketStore, log: string, clock: () => Date = () => new Date()): Promise<void> {
  let n = 0;
  try {
    const now = clock();
    const shops = await db.platform((q) => q.rows<{ id: number }>("SELECT id FROM shops WHERE status = 'active' ORDER BY id"));
    for (const { id } of shops) {
      try {
        n += await db.withShop(id, (q) => store.purge(q, now));
      } catch (e) {
        logLine(log, `purge error ${className(e)}`);
      }
    }
  } catch (e) {
    logLine(log, `purge error ${className(e)}`);
  }
  if (n) logLine(log, `purged ${n}`);
}

/**
 * Purges now and every PURGE_EVERY_MS. `started`: the first run, done. stop() ends the timer (the server's
 * close) and resolves once a run still going has finished, so nothing runs on a closed pool.
 */
export function startPurge(
  db: Db,
  store: TicketStore,
  log: string,
  opts: PurgeOpts = {},
): { started: Promise<void>; stop(): Promise<void> } {
  let running = Promise.resolve();
  const run = (): Promise<void> => (running = running.then(() => purgeOnce(db, store, log, opts.clock)));
  const started = run();
  const timer = (opts.schedule ?? every)(run, PURGE_EVERY_MS);
  return {
    started,
    stop: () => {
      timer.stop();
      return running;
    },
  };
}
