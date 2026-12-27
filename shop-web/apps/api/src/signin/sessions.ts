// Sessions, in sessions: a random token in the cookie, stored only as its hash, for one membership of one shop. A
// request finds its shop from its token (with no shop set, sessions allows that read and the delete); everything
// after that runs in the shop. An admin's session ends 12 hours after sign-in or after 2 hours unused; a
// technician's after 30 days unused. A removed member, a changed role or a shop that isn't active ends it at once.
// sessions.user_id holds the membership id.
import { createHash, randomBytes } from 'node:crypto';
import { type Role, type User, utf8 } from '../accounts';
import type { Db, Q } from '../pg/db';

const HOUR = 3600;
/** How long a role's session lasts: at most `life` seconds after sign-in (null: no cap), `idle` after its last use. */
export const LIFETIME: Record<Role, { life: number | null; idle: number }> = {
  admin: { life: 12 * HOUR, idle: 2 * HOUR },
  mechanic: { life: null, idle: 30 * 24 * HOUR },
};
/** last_seen is written at most this often (seconds). */
const TOUCH = 60;
const SHOP = "current_setting('app.shop_id')::int";

/** A live session: who, their shop (the only place a request's shop comes from) and their last passkey confirmation. */
export type SignedIn = { user: User; shopId: number; confirmedAt: number | null };

type Row = {
  shop_id: number;
  user_id: number;
  person_id: number;
  role: Role;
  created: number;
  last_seen: number;
  confirmed_at: number | null;
};

export const tokenHash = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/** When a `role` session made at `created` and last used at `seen` ends. */
function ends(role: Role, created: number, seen: number): number {
  const { life, idle } = LIFETIME[role];
  return Math.min(seen + idle, life === null ? Infinity : created + life);
}

export class Sessions {
  private readonly now: () => number;

  /** techSignIn: a technician's session counts only while technicians' sign-in is on. */
  constructor(
    private readonly db: Db,
    private readonly opts: { techSignIn: boolean; now?: () => number },
  ) {
    this.now = opts.now ?? (() => Date.now() / 1000);
  }

  /** A new session for `membership` (of q's shop, the caller checked it is active) -> its token. */
  async create(q: Q, membership: { id: number; role: Role }, person: { id: number }): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const t = this.now();
    await q.run(
      `INSERT INTO sessions (token_hash, shop_id, user_id, person_id, role, expires, created, last_seen)
       VALUES ($1, ${SHOP}, $2, $3, $4, $5, $6, $6)`,
      [tokenHash(token), membership.id, person.id, membership.role, ends(membership.role, t, t), t],
    );
    return token;
  }

  /**
   * The live session with this token, or null. One that has ended, or whose member was removed, changed role or
   * belongs to a shop that isn't active, is deleted. A use is recorded at most once a minute.
   */
  async find(token: unknown): Promise<SignedIn | null> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200 || !utf8(token)) return null;
    const th = tokenHash(token);
    const t = this.now();
    const row = await this.db.platform((q) =>
      q.one<Row>(
        'SELECT shop_id, user_id, person_id, role, created, last_seen, confirmed_at FROM sessions WHERE token_hash = $1',
        [th],
      ),
    );
    if (!row) return null;
    const allowed = row.role === 'admin' || (row.role === 'mechanic' && this.opts.techSignIn);
    if (!allowed || t >= ends(row.role, row.created, row.last_seen)) {
      await this.end(token);
      return null;
    }
    return this.db.withShop(row.shop_id, async (q) => {
      const who = await q.one<{ name: string; email: string }>(
        `SELECT p.name, p.email FROM memberships m
         JOIN people p ON p.id = m.person_id
         JOIN shops s ON s.id = m.shop_id AND s.status = 'active'
         WHERE m.id = $1 AND m.person_id = $2 AND m.role = $3 AND m.active`,
        [row.user_id, row.person_id, row.role],
      );
      if (!who) {
        await q.run('DELETE FROM sessions WHERE token_hash = $1', [th]);
        return null;
      }
      if (t - row.last_seen >= TOUCH)
        await q.run('UPDATE sessions SET last_seen = $2, expires = $3 WHERE token_hash = $1', [th, t, ends(row.role, row.created, t)]);
      const user: User = { id: row.user_id, personId: row.person_id, name: who.name, email: who.email, role: row.role };
      return { user, shopId: row.shop_id, confirmedAt: row.confirmed_at };
    });
  }

  /** Ends the session with this token (sign-out). */
  async end(token: unknown): Promise<void> {
    if (utf8(token)) await this.db.platform((q) => q.run('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]));
  }

  /** Ends every session of a membership of q's shop. */
  async endFor(q: Q, membershipId: number): Promise<void> {
    await q.run(`DELETE FROM sessions WHERE shop_id = ${SHOP} AND user_id = $1`, [membershipId]);
  }

  /** Deletes every shop's ended sessions, in a transaction of its own -> how many. */
  prune(): Promise<number> {
    return this.db.platform((q) => q.run('DELETE FROM sessions WHERE expires <= $1', [this.now()]));
  }
}
