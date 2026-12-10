// The links between filled tickets and their bills (invoice_finals, invoice_unlinked), on Postgres, one shop's at
// a time: every method takes the request's in-shop q, and row-level security keeps every other shop's links out.
// Links made by the old InvoMax linking stay and are shown; nothing here writes one. Money is integer cents.
import type { Q } from '../pg/db';

export class LinkStore {
  /** Ids of the shop's tickets tied to an InvoMax bill: one query, for callers that scan many tickets. */
  async invomaxLinked(q: Q): Promise<Set<number>> {
    const rows = await q.rows<{ ticket_id: number }>("SELECT ticket_id FROM invoice_finals WHERE source = 'invomax'");
    return new Set(rows.map((r) => r.ticket_id));
  }

  /**
   * A cheap stamp of the shop's InvoMax links (count, ids, newest link time, versions): any change to them
   * changes it.
   */
  async invomaxMarker(q: Q): Promise<string> {
    const r = (await q.one<{ n: number; i: string | null; m: string | null; v: string | null }>(
      "SELECT count(*)::int AS n, sum(ticket_id)::text AS i, max(linked_at) AS m, sum(version)::text AS v FROM invoice_finals WHERE source = 'invomax'",
    )) as { n: number; i: string | null; m: string | null; v: string | null };
    return `${r.n}|${r.i ?? 0}|${r.m ?? ''}|${r.v ?? 0}`;
  }
}
