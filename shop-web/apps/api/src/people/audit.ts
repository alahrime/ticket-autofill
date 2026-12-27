// The audit log, in audit_log: append-only (the app role can't change or delete), each shop reading its own. An
// entry written with no shop set (a refused sign-in) belongs to none. `detail` holds ids, numbers and field names
// only: never customer data, anyone's email or ticket text.
import { nowIso } from '@shop/domain';
import type { Q } from '../pg/db';

export type AuditAction =
  | 'signin.ok'
  | 'signin.refused'
  | 'signout'
  | 'invite.create'
  | 'invite.withdraw'
  | 'member.remove'
  | 'member.role'
  | 'passkey.add'
  | 'passkey.confirm'
  | 'passkey.refused'
  | 'passkey.reset'
  | 'ticket.create'
  | 'ticket.change'
  | 'ticket.delete'
  | 'ticket.restore'
  | 'deposit.add'
  | 'deposit.change'
  | 'bill.approve'
  | 'bill.fix'
  | 'bill.delete'
  | 'settings.change'
  | 'logo.change'
  | 'catalog.upload';
export type AuditDetail = Record<string, string | number | boolean>;

/** Who an entry is by: a signed-in member's person (GET /api/audit names them), or 'cli' for the command line. */
export const actorOf = (user: { personId: number }): string => `person#${user.personId}`;
export type AuditEntry = {
  id: number;
  at: string;
  actor: string;
  action: AuditAction;
  target: string;
  ip: string;
  detail: AuditDetail;
};

export class Audit {
  constructor(private readonly now: () => number = () => Date.now() / 1000) {}

  /** One entry for q's shop, or for none. No RETURNING: an entry with no shop can't be read back. */
  async write(q: Q, e: { actor: string; action: AuditAction; target?: string; ip?: string; detail?: AuditDetail }): Promise<void> {
    await q.run(
      `INSERT INTO audit_log (shop_id, at, actor, action, target, ip, detail)
       VALUES (NULLIF(current_setting('app.shop_id', true), '')::int, $1, $2, $3, $4, $5, $6)`,
      [nowIso(new Date(this.now() * 1000)), e.actor, e.action, e.target ?? '', e.ip ?? '', JSON.stringify(e.detail ?? {})],
    );
  }

  /**
   * The shop's entries, newest first; `before` is the last id of the page before. With `names`, an actor that is
   * `person#<id>` of one of the shop's members (removed ones too) reads as that person's name; any other ('cli') as
   * written.
   */
  async list(q: Q, page: { before?: number; limit: number; names?: boolean }): Promise<AuditEntry[]> {
    const actor = page.names
      ? `COALESCE((SELECT p.name FROM memberships m JOIN people p ON p.id = m.person_id
                   WHERE a.actor = 'person#' || m.person_id), a.actor) AS actor`
      : 'a.actor';
    const rows = await q.rows<Omit<AuditEntry, 'id'> & { id: string }>(
      `SELECT a.id, a.at, ${actor}, a.action, a.target, a.ip, a.detail FROM audit_log a
       WHERE $1::bigint IS NULL OR a.id < $1 ORDER BY a.id DESC LIMIT $2`,
      [page.before ?? null, page.limit],
    );
    return rows.map((r) => ({ ...r, id: Number(r.id) }));
  }
}
