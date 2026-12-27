// The people who sign in, in people (shared by every shop, no row-level security): one row per Google sub.
import { nowIso } from '@shop/domain';
import type { Q } from '../pg/db';

export type Person = { id: number; sub: string; email: string; name: string; created: string };

const COLUMNS = 'id, sub, email, name, created';

export class People {
  constructor(private readonly now: () => number = () => Date.now() / 1000) {}

  /** The person with this sub, made on their first sign-in; the email and name are the latest sign-in's. */
  async upsertBySub(q: Q, who: { sub: string; email: string; name: string }): Promise<Person> {
    return (await q.one<Person>(
      `INSERT INTO people (sub, email, name, created) VALUES ($1, $2, $3, $4)
       ON CONFLICT (sub) DO UPDATE SET email = excluded.email, name = excluded.name RETURNING ${COLUMNS}`,
      [who.sub, who.email, who.name, nowIso(new Date(this.now() * 1000))],
    )) as Person;
  }

  async bySub(q: Q, sub: string): Promise<Person | null> {
    return (await q.one<Person>(`SELECT ${COLUMNS} FROM people WHERE sub = $1`, [sub])) ?? null;
  }

  async get(q: Q, id: number): Promise<Person | null> {
    return (await q.one<Person>(`SELECT ${COLUMNS} FROM people WHERE id = $1`, [id])) ?? null;
  }
}
