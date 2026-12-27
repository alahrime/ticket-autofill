// The app's Postgres access: a pool, and every piece of work in one transaction. withShop sets the transaction's
// app.shop_id (transaction-local), which the row-level security policies on every shop table match; platform sets
// none, so shop tables read as empty there; withPerson sets no shop but names a person, who then reads their own
// memberships and invites. A throw rolls the whole transaction back and is rethrown.
import pg from 'pg';

export type Row = Record<string, unknown>;

/** A query executor bound to one transaction. */
export interface Q {
  rows<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = Row>(sql: string, params?: unknown[]): Promise<T | undefined>;
  /** The number of rows the statement touched. */
  run(sql: string, params?: unknown[]): Promise<number>;
}

const executor = (client: pg.PoolClient): Q => ({
  rows: async <T>(sql: string, params?: unknown[]) => (await client.query(sql, params)).rows as T[],
  one: async <T>(sql: string, params?: unknown[]) => (await client.query(sql, params)).rows[0] as T | undefined,
  run: async (sql: string, params?: unknown[]) => (await client.query(sql, params)).rowCount ?? 0,
});

export class Db {
  private constructor(private readonly pool: pg.Pool) {}

  /**
   * A pool on `url` (`max` connections, pg's default 10). `onError` hears of an idle connection that dropped (the
   * pool replaces it on next use); the server logs it.
   */
  static open(url: string, opts: { max?: number; onError?: (e: Error) => void } = {}): Db {
    const pool = new pg.Pool({ connectionString: url, ...(opts.max ? { max: opts.max } : {}) });
    const onError = opts.onError;
    pool.on('error', (e) => {
      try {
        onError?.(e);
      } catch {
        // a reporter that throws must not take the process down
      }
    });
    return new Db(pool);
  }

  /** `fn` in one transaction for shop `shopId`. */
  withShop<T>(shopId: number, fn: (q: Q) => Promise<T>): Promise<T> {
    if (!Number.isSafeInteger(shopId) || shopId < 1) return Promise.reject(new Error(`bad shop id: ${String(shopId)}`));
    return this.tx({ 'app.shop_id': String(shopId) }, fn);
  }

  /** `fn` in one transaction with no shop set: platform tables only. */
  platform<T>(fn: (q: Q) => Promise<T>): Promise<T> {
    return this.tx({}, fn);
  }

  /**
   * `fn` in one transaction with no shop set, for the person signing in: app.person_id and app.email (their
   * normalized address) open their own memberships and invites. null names none.
   */
  withPerson<T>(personId: number | null, email: string | null, fn: (q: Q) => Promise<T>): Promise<T> {
    if (personId !== null && (!Number.isSafeInteger(personId) || personId < 1))
      return Promise.reject(new Error(`bad person id: ${String(personId)}`));
    return this.tx({ 'app.person_id': String(personId ?? ''), 'app.email': email ?? '' }, fn);
  }

  close(): Promise<void> {
    return this.pool.end();
  }

  private async tx<T>(settings: Record<string, string>, fn: (q: Q) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      for (const [name, value] of Object.entries(settings)) await client.query('SELECT set_config($1, $2, true)', [name, value]);
      const out = await fn(executor(client));
      // A statement failed earlier and fn caught it: the transaction is aborted, and Postgres answers COMMIT with
      // ROLLBACK, raising nothing. Nothing was kept, so the call must not look like it succeeded.
      if ((await client.query('COMMIT')).command === 'ROLLBACK') {
        throw new Error('transaction rolled back: a statement in it failed');
      }
      return out;
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch (r) {
        broken = r as Error; // the connection is gone or unusable: don't hand it back to the pool
      }
      throw e;
    } finally {
      client.release(broken);
    }
  }
}
