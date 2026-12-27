// Who may sign in to a shop, in memberships (behind row-level security): one row per person per shop, turned off
// rather than removed. Ids come from the shop's counter (next_user), so they never collide with v1's user ids.
import { nowIso } from '@shop/domain';
import { NotFound } from '../errors';
import type { Q } from '../pg/db';
import type { Role } from '../accounts';

const SHOP = "current_setting('app.shop_id')::int";

export type Membership = { id: number; personId: number; role: Role; active: boolean; created: string };
/** A shop's member, with who they are. */
export type Member = Membership & { email: string; name: string };
/** One of a person's shops, for the sign-in to choose from. */
export type PersonShop = { shopId: number; id: number; role: Role; active: boolean; shopName: string };

export class Memberships {
  constructor(private readonly now: () => number = () => Date.now() / 1000) {}

  /** The person's memberships of active shops, by shop name. q: Db.withPerson's. */
  forPerson(q: Q): Promise<PersonShop[]> {
    return q.rows<PersonShop>(
      `SELECT m.shop_id AS "shopId", m.id, m.role, m.active, s.name AS "shopName"
       FROM memberships m JOIN shops s ON s.id = m.shop_id AND s.status = 'active'
       WHERE m.person_id = NULLIF(current_setting('app.person_id', true), '')::int
       ORDER BY s.name, m.shop_id`,
    );
  }

  /** The shop's members, turned off ones included, by id. */
  list(q: Q): Promise<Member[]> {
    return q.rows<Member>(
      `SELECT m.id, m.person_id AS "personId", m.role, m.active, m.created, p.email, p.name
       FROM memberships m JOIN people p ON p.id = m.person_id ORDER BY m.id`,
    );
  }

  /** A new active member of q's shop; a person who already has a row here is refused by the database. */
  async create(q: Q, personId: number, role: Role): Promise<Membership> {
    // the shop's next user id, as Accounts.add takes it
    const next = (await q.one<{ id: number }>(
      `INSERT INTO shop_counters (shop_id, next_user) VALUES (${SHOP}, 2)
       ON CONFLICT (shop_id) DO UPDATE SET next_user = shop_counters.next_user + 1 RETURNING next_user - 1 AS id`,
    )) as { id: number };
    const created = nowIso(new Date(this.now() * 1000));
    await q.run(`INSERT INTO memberships (shop_id, id, person_id, role, created) VALUES (${SHOP}, $1, $2, $3, $4)`, [
      next.id,
      personId,
      role,
      created,
    ]);
    return { id: next.id, personId, role, active: true, created };
  }

  async setRole(q: Q, id: number, role: Role): Promise<void> {
    if (!(await q.run('UPDATE memberships SET role = $2 WHERE id = $1', [id, role]))) throw new NotFound(`no member ${id}`);
  }

  async remove(q: Q, id: number): Promise<void> {
    if (!(await q.run('UPDATE memberships SET active = false WHERE id = $1', [id]))) throw new NotFound(`no member ${id}`);
  }
}
