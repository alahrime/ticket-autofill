// Request limits counted in Postgres (rate_limits, a platform table), so every process shares them. Fixed windows:
// `bucket` is the window's first second.
import type { Q } from '../pg/db';

const KEEP = 3600; // buckets that started longer ago than this are deleted

export class RateLimit {
  private pruned = 0;

  constructor(private readonly now: () => number = () => Date.now() / 1000) {}

  /** Counts one more for `key` in the current window of `windowSec`; false once there are more than `limit`. */
  async hit(q: Q, key: string, limit: number, windowSec: number): Promise<boolean> {
    return (await this.count(q, key, windowSec)) <= limit;
  }

  /** Counts one more for `key` in the current window of `windowSec` -> how many there are now. */
  async count(q: Q, key: string, windowSec: number): Promise<number> {
    const t = this.now();
    if (t - this.pruned >= 60) {
      this.pruned = t; // once a minute is plenty
      await q.run('DELETE FROM rate_limits WHERE bucket::bigint < $1', [Math.floor(t - KEEP)]);
    }
    const r = (await q.one<{ count: number }>(
      `INSERT INTO rate_limits (key, bucket, count) VALUES ($1, $2, 1)
       ON CONFLICT (key, bucket) DO UPDATE SET count = rate_limits.count + 1 RETURNING count`,
      [key, String(Math.floor(t / windowSec) * windowSec)],
    )) as { count: number };
    return r.count;
  }
}
