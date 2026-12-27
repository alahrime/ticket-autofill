// The admins' passkeys, in passkeys (behind row-level security): each belongs to one membership of q's shop.
import { nowIso } from '@shop/domain';
import type { Q } from '../pg/db';

const SHOP = "current_setting('app.shop_id')::int";

export type NewPasskey = {
  membershipId: number;
  credentialId: string;
  publicKey: Buffer;
  counter: number;
  transports: string[];
  label: string;
};
export type Passkey = NewPasskey & { created: string; lastUsed: string | null };

type Row = Omit<Passkey, 'counter'> & { counter: string }; // bigint arrives as text

const COLUMNS =
  'membership_id AS "membershipId", credential_id AS "credentialId", public_key AS "publicKey", counter, transports, label, created, last_used AS "lastUsed"';
const toPasskey = (r: Row): Passkey => ({ ...r, counter: Number(r.counter) });

export class Passkeys {
  constructor(private readonly now: () => number = () => Date.now() / 1000) {}

  private at(): string {
    return nowIso(new Date(this.now() * 1000));
  }

  async list(q: Q, membershipId: number): Promise<Passkey[]> {
    const rows = await q.rows<Row>(`SELECT ${COLUMNS} FROM passkeys WHERE membership_id = $1 ORDER BY created, credential_id`, [
      membershipId,
    ]);
    return rows.map(toPasskey);
  }

  async add(q: Q, key: NewPasskey): Promise<void> {
    await q.run(
      `INSERT INTO passkeys (shop_id, membership_id, credential_id, public_key, counter, transports, label, created)
       VALUES (${SHOP}, $1, $2, $3, $4, $5, $6, $7)`,
      [key.membershipId, key.credentialId, key.publicKey, key.counter, key.transports, key.label, this.at()],
    );
  }

  async get(q: Q, credentialId: string): Promise<Passkey | null> {
    const row = await q.one<Row>(`SELECT ${COLUMNS} FROM passkeys WHERE credential_id = $1`, [credentialId]);
    return row ? toPasskey(row) : null;
  }

  /**
   * Records a use with the authenticator's new counter. False, and nothing changes, unless the counter went up
   * (or it was and stays 0: some authenticators never count), so one assertion can't be used twice at once.
   */
  async bump(q: Q, credentialId: string, counter: number): Promise<boolean> {
    return (
      (await q.run(
        'UPDATE passkeys SET counter = $2, last_used = $3 WHERE credential_id = $1 AND (counter < $2 OR (counter = 0 AND $2 = 0))',
        [credentialId, counter, this.at()],
      )) > 0
    );
  }

  /** Every passkey of the membership -> how many. */
  removeAll(q: Q, membershipId: number): Promise<number> {
    return q.run('DELETE FROM passkeys WHERE membership_id = $1', [membershipId]);
  }
}
