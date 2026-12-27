// A shop's invitations, in invites (behind row-level security): the only way to join a shop. An invite is for one
// email address, lasts 7 days, can be withdrawn and is used once. ISO times compare as text.
import { nowIso } from '@shop/domain';
import { utf8, type Role } from '../accounts';
import { BadInput, NotFound } from '../errors';
import type { Db, Q } from '../pg/db';
import { Memberships } from './memberships';

export const INVITE_DAYS = 7;
const SHOP = "current_setting('app.shop_id')::int";
/** Unused and not withdrawn; with `expires > now`, live. */
const OPEN = 'used_at IS NULL AND withdrawn_at IS NULL';
const COLUMNS = 'id, email_norm AS email, role, invited_by AS "invitedBy", created, expires';

export type Invite = { id: number; email: string; role: Role; invitedBy: number | null; created: string; expires: string };
export type Accepted = { shopId: number; membershipId: number };

/** The role an invite may give, while technicians' sign-in is on or off (BadInput while off). */
export function checkInviteRole(role: Role, techSignIn: boolean): Role {
  if (role === 'mechanic' && !techSignIn) throw new BadInput("Technicians don't sign in yet.");
  return role;
}

/** How an address is stored and compared. */
export const normalEmail = (email: string): string => email.trim().toLowerCase();

/** One @, a dot after it, no spaces or control characters, at most 254. */
const usable = (email: string): boolean =>
  email.length <= 254 && utf8(email) && /^[^\s@\p{C}]+@[^\s@\p{C}]+\.[^\s@\p{C}]+$/u.test(email);

export class Invites {
  private readonly memberships: Memberships;

  constructor(private readonly now: () => number = () => Date.now() / 1000) {
    this.memberships = new Memberships(now);
  }

  private at(days = 0): string {
    return nowIso(new Date((this.now() + days * 86_400) * 1000));
  }

  /** Invites `email` to q's shop; `by` is the inviting membership (null: the command line). */
  async create(q: Q, email: string, role: Role, by: number | null): Promise<Invite> {
    const to = normalEmail(email);
    if (!usable(to)) throw new BadInput('Enter an email address.');
    // one invite at a time per shop and address, so two at once can't both pass the checks below
    await q.run(`SELECT pg_advisory_xact_lock(hashtextextended(current_setting('app.shop_id') || ':' || $1, 0))`, [to]);
    const member = await q.one(
      'SELECT 1 FROM memberships m JOIN people p ON p.id = m.person_id WHERE m.active AND lower(btrim(p.email)) = $1',
      [to],
    );
    if (member) throw new BadInput('That person is already a member.');
    if (await q.one(`SELECT 1 FROM invites WHERE email_norm = $1 AND ${OPEN} AND expires > $2`, [to, this.at()]))
      throw new BadInput('That address is already invited.');
    return (await q.one<Invite>(
      `INSERT INTO invites (shop_id, email_norm, role, invited_by, created, expires)
       VALUES (${SHOP}, $1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
      [to, role, by, this.at(), this.at(INVITE_DAYS)],
    )) as Invite;
  }

  /** The shop's invites that can still be accepted, oldest first. */
  live(q: Q): Promise<Invite[]> {
    return q.rows<Invite>(`SELECT ${COLUMNS} FROM invites WHERE ${OPEN} AND expires > $1 ORDER BY created, id`, [this.at()]);
  }

  /** NotFound unless the invite is unused and not already withdrawn. */
  async withdraw(q: Q, id: number): Promise<void> {
    if (!(await q.run(`UPDATE invites SET withdrawn_at = $2 WHERE id = $1 AND ${OPEN}`, [id, this.at()])))
      throw new NotFound(`no invite ${id}`);
  }

  /**
   * Joins the person to every active shop with a live invite for `email`, each in that shop's own transaction ->
   * the one with the oldest invite, or null if none. The invite row is locked, so of two sign-ins at once one joins.
   */
  async accept(db: Db, personId: number, email: string): Promise<Accepted | null> {
    const to = normalEmail(email);
    const shops = await this.invitedTo(db, personId, to);
    let first: Accepted | null = null;
    for (const { shop_id: shopId } of shops) {
      const membershipId = await db.withShop(shopId, (q) => this.join(q, personId, to));
      if (membershipId !== null) first ??= { shopId, membershipId };
    }
    return first;
  }

  /** True when an active shop has a live invite for `email`: someone not yet a person may then become one. */
  async anyLive(db: Db, email: string): Promise<boolean> {
    return (await this.invitedTo(db, null, normalEmail(email))).length > 0;
  }

  /** The active shops with a live invite for the normalized address `to`, oldest invite first. */
  private invitedTo(db: Db, personId: number | null, to: string): Promise<Array<{ shop_id: number }>> {
    return db.withPerson(personId, to, (q) =>
      q.rows<{ shop_id: number }>(
        `SELECT i.shop_id FROM invites i JOIN shops s ON s.id = i.shop_id AND s.status = 'active'
         WHERE i.email_norm = $1 AND ${OPEN} AND i.expires > $2 GROUP BY i.shop_id ORDER BY min(i.created), min(i.id)`,
        [to, this.at()],
      ),
    );
  }

  /** Uses q's shop's live invite for `email` -> the membership it made or turned back on, else null. */
  private async join(q: Q, personId: number, email: string): Promise<number | null> {
    const invite = await q.one<{ id: number; role: Role }>(
      `SELECT id, role FROM invites WHERE email_norm = $1 AND ${OPEN} AND expires > $2 ORDER BY created, id LIMIT 1 FOR UPDATE`,
      [email, this.at()],
    );
    if (!invite) return null;
    const had = await q.one<{ id: number; active: boolean }>(
      'SELECT id, active FROM memberships WHERE person_id = $1 FOR UPDATE',
      [personId],
    );
    // someone removed comes back with the invite's role; a current member keeps theirs, and the invite is used up
    if (had && !had.active) await q.run('UPDATE memberships SET active = true, role = $2 WHERE id = $1', [had.id, invite.role]);
    const id = had?.id ?? (await this.memberships.create(q, personId, invite.role)).id;
    await q.run('UPDATE invites SET used_at = $2, used_by = $3 WHERE id = $1', [invite.id, this.at(), id]);
    return had?.active ? null : id;
  }
}
