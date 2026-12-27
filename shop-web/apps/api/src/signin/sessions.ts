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
/** A passkey confirmation counts for a sensitive action this long (seconds). */
export const CONFIRMED_FOR = 15 * 60;
/** last_seen is written at most this often (seconds). */
const TOUCH = 60;
const SHOP = "current_setting('app.shop_id')::int";

/**
 * A live session: who, their shop (the only place a request's shop comes from), when they last confirmed with a
 * passkey, and whether their membership has a passkey at all.
 */
export type SignedIn = { user: User; shopId: number; confirmedAt: number | null; enrolled: boolean };

/** A passkey challenge on a session: what it is for, the challenge, and when it was made (seconds). */
export type Challenge = { kind: 'register' | 'confirm'; challenge: string; at: number };

type Row = {
  shop_id: number;
  user_id: number;
  person_id: number;
  role: Role;
  created: number;
  last_seen: number;
  confirmed_at: number | null;
};

/** The session confirmed with a passkey in the last CONFIRMED_FOR seconds (at `now`). */
export const confirmedRecently = (s: SignedIn, now: number): boolean => s.confirmedAt !== null && now - s.confirmedAt <= CONFIRMED_FOR;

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
      const who = await q.one<{ name: string; email: string; enrolled: boolean }>(
        `SELECT p.name, p.email, EXISTS (SELECT 1 FROM passkeys k WHERE k.membership_id = m.id) AS enrolled
         FROM memberships m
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
      return { user, shopId: row.shop_id, confirmedAt: row.confirmed_at, enrolled: who.enrolled };
    });
  }

  /** Ends the session with this token (sign-out). */
  async end(token: unknown): Promise<void> {
    if (utf8(token)) await this.db.platform((q) => q.run('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]));
  }

  /** Records a passkey confirmation now on the session with this token (of q's shop). */
  async confirm(q: Q, token: string): Promise<void> {
    await q.run('UPDATE sessions SET confirmed_at = $2 WHERE token_hash = $1', [tokenHash(token), this.now()]);
  }

  /** Puts a new passkey challenge on the session with this token (of q's shop), in place of any before it. */
  async setChallenge(q: Q, token: string, kind: Challenge['kind'], challenge: string): Promise<void> {
    await q.run('UPDATE sessions SET challenge = $2, challenge_at = $3 WHERE token_hash = $1', [
      tokenHash(token),
      `${kind}:${challenge}`,
      this.now(),
    ]);
  }

  /**
   * The session's passkey challenge, taken off it: each is used once, whatever the answer (null: there was none).
   * Two takes at once: the second waits for the first's row lock and finds none.
   */
  async takeChallenge(q: Q, token: string): Promise<Challenge | null> {
    const row = await q.one<{ challenge: string | null; challenge_at: number | null }>(
      `WITH old AS (SELECT token_hash, challenge, challenge_at FROM sessions WHERE token_hash = $1 FOR UPDATE)
       UPDATE sessions s SET challenge = NULL, challenge_at = NULL FROM old
       WHERE s.token_hash = old.token_hash RETURNING old.challenge, old.challenge_at`,
      [tokenHash(token)],
    );
    const m = /^(register|confirm):(.+)$/.exec(row?.challenge ?? '');
    if (!m || row?.challenge_at == null) return null;
    return { kind: m[1] as Challenge['kind'], challenge: m[2] as string, at: row.challenge_at };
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
