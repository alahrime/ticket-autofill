// Our own bills (own billing): the invoice number, Approve (number, fill, store) and Fix (a new revision under the
// same number), on Postgres, one shop's at a time: every method takes the request's in-shop q, and row-level
// security keeps every other shop's rows out. A bill is an invoice_finals row with source 'ours' plus one snapshot
// per revision in own_bill_revisions, only ever inserted: what a reprint prints. Delete removes both and keeps a
// note in own_bill_deletions (insert-only), so its number is never issued again. Each shop numbers from its own
// own_bill_counter row, locked (FOR UPDATE) while a bill is numbered. Money is integer cents here.
import {
  addressLines,
  billAmounts,
  type BillAmounts,
  billRows,
  type Deposit,
  edit,
  ESTIMATE,
  estimateNo,
  type LaborRow,
  type Line,
  normalize,
  nowIso,
  type PartRow,
  phoneDigits,
  Refused,
  SHOP1_RULE,
  squash,
  Stale,
  type TaxRule,
  taxedCents,
  type Ticket,
} from '@shop/domain';
import { AlreadyBilled, BadInput, NotConfirmed, NotFound } from '../errors';
import type { Q } from '../pg/db';
import type { SettingsStore, ShopHeader, ShopSettings } from '../settings/store';
import type { TicketStore } from '../store';

const SHOP = "current_setting('app.shop_id')::int";
/** The advisory lock class of a shop's first-number confirm (the second key is the shop id). */
const CONFIRM_FIRST = 0x6f776e31; // 'own1'

/** Everything a bill prints, as stored for one revision (cents). */
export type BillSnapshot = {
  invoice_no: string;
  revision: number;
  /** YYYY-MM-DD, local: the day it was first approved (every revision keeps it). */
  date: string;
  /** HH:MM, 24 h, local: when it was first approved. */
  time: string;
  /** `address`: its printed lines; absent when the ticket has none. */
  customer: { first: string; last: string; phone: string; address?: string[] };
  vehicle: { year: string; make: string; model: string; plate: string; vin: string; odometer: string };
  mechanic: string;
  labor: LaborRow[];
  parts: PartRow[];
  amounts: BillAmounts;
  /** The shop's header and notice when it was first approved; no `notice` (made before phase 3): v1's notice. */
  shop: ShopHeader & { notice?: string };
  /** The tax and supplies rule it was worked out with; absent (made before phase 3): SHOP1_RULE. */
  rule?: TaxRule;
  /** The estimate it was made from: its number and the day it was made; absent when there was none. */
  estimate?: { no: string; date: string };
};

/** An open estimate in the list (cents; null when its lines can't be added up). */
export type EstimateRow = {
  id: number;
  no: string;
  date: string;
  name: string;
  phone: string;
  vehicle: string;
  plate: string;
  total: number | null;
};

export type BillRevision = { revision: number; at: string; by: string };
/** The note a deleted bill leaves (cents): its number is never issued again. */
export type Deletion = { invoice_no: string; ticket_id: number; deleted_at: string; deleted_by: string; total: number; reason: string };

/** A delete's reason, at most this many characters once trimmed. */
export const REASON_MAX = 200;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;
type StoredRevision = BillRevision & { snapshot: string };
/** One revision's snapshot, every revision's when and who, and the bill's ticket. */
export type OwnBill = { bill: BillSnapshot; revisions: BillRevision[]; ticket_id: number };

/** InvoMax's bills from this many days back count toward the highest number used. */
export const INVOMAX_DAYS = 400;
/**
 * An InvoMax number more than this far above the median of those window's 7-digit numbers is left out: a typo
 * in InvoMax, not the run. The rule, checked once against the import data (numbers only, kept out of git): the
 * window holds one 7-digit run that grows by about 2000 a year and spans about 2500 numbers, while the odd
 * numbers in the history sit tens of thousands to millions away from their run. So a margin of 10000 keeps the
 * whole run and drops a mistyped jump. The median, not the mean, so one such number can't move it.
 */
export const INVOMAX_OUTLIER = 10_000;
/** Our numbers continue InvoMax's run: 7 digits, no leading zero. */
export const OWN_NO = /^[1-9]\d{6}$/;
// exactly 7 digits (InvoMax's run; the 8-digit outlier and odd numbers are left out)
const SEVEN = "invoice_no ~ '^[0-9]{7}$'";
// all digits, at most 15 (fits a bigint)
const DIGITS = "invoice_no ~ '^[0-9]+$' AND length(invoice_no) <= 15";

/** Where the highest number used came from: what the first-number dialog shows, so an odd one is caught. */
export type HighestFrom = {
  source: 'invomax' | 'typed' | 'ours' | 'counter' | 'none';
  invoice_no: string | null;
  /** An InvoMax bill's date; else null. */
  date: string | null;
  /** A typed final's or our bill's ticket; else null. */
  ticket_id: number | null;
};

const ymd = (d: Date): string =>
  `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const isCents = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

/**
 * The bill's lines, deposits and amounts from the ticket as stored, checked rather than trusted: the raw JSON must
 * hold lists, every line and deposit must pass the ticket rules again, and every amount must be whole cents, 0 or
 * more. Anything else is BadInput: the desk fixes the ticket first. `d` is the stored data column (jsonb, as
 * read); `sent`: what a fix replaced with a list the ticket rules checked (its raw value no longer counts).
 * `estimate`: only to be priced, so it may have no technician and no lines yet. `rule`: the tax and supplies rule.
 */
function billable(
  t: Ticket,
  d: unknown,
  rule: TaxRule,
  sent: { lines?: boolean; deposits?: boolean; estimate?: boolean } = {},
): { lines: Line[]; deposits: Deposit[]; amounts: BillAmounts } {
  const o = d !== null && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>) : null;
  if (!o) throw new BadInput("the ticket's data is damaged: fix it before billing");
  if (!sent.lines && !Array.isArray(o['lines'])) throw new BadInput("the ticket's lines are damaged: fix them before billing");
  if (!sent.deposits && o['deposits'] !== undefined && !Array.isArray(o['deposits']))
    throw new BadInput("the ticket's deposits are damaged: fix them before billing");
  if (!sent.estimate && !squash(t.mechanic)) throw new BadInput('pick the technician before billing');
  if (!sent.estimate && !t.lines.length) throw new BadInput('add at least one line before billing');
  const { clean, errors } = normalize(
    { lines: t.lines, deposits: t.deposits },
    { kept: new Set(t.deposits.map((x) => x.id)) }, // stored deposits keep their dates
  );
  const bad = errors['lines'] ?? errors['deposits'];
  if (bad || !clean.lines || !clean.deposits) throw new BadInput(`the ticket can't be billed as it is (${bad ?? 'damaged'})`);
  let amounts: BillAmounts;
  try {
    amounts = billAmounts({ lines: clean.lines, deposits: clean.deposits }, rule);
  } catch {
    throw new BadInput("the ticket's amounts can't be worked out: fix its lines before billing");
  }
  const { balance, ...rest } = amounts;
  if (!Object.values(rest).every(isCents) || !Number.isSafeInteger(balance))
    throw new BadInput("the ticket's amounts are out of range: fix its lines before billing");
  return { lines: clean.lines, deposits: clean.deposits, amounts };
}

/** The header and notice a new bill prints, from the shop's settings now. */
const printed = (s: ShopSettings): BillSnapshot['shop'] => ({
  name: s.name,
  address: [...s.address],
  phone: s.phone,
  hours: s.hours,
  notice: s.billNotice,
});

export class OwnBills {
  /** `tickets` and `settings`: the shop's (read and saved on the same q, in the same transaction). */
  constructor(
    private readonly tickets: TicketStore,
    private readonly settings: SettingsStore,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The shop's counter (undefined before the confirm); `lock`: FOR UPDATE, held until the transaction ends. */
  private async counter(q: Q, lock = false): Promise<{ next_no: number } | undefined> {
    return q.one<{ next_no: number }>(`SELECT next_no FROM own_bill_counter${lock ? ' FOR UPDATE' : ''}`);
  }

  /**
   * The highest number used and where it came from: the shop's old (InvoMax) bills' exactly-7-digit numbers dated
   * within INVOMAX_DAYS, but none more than INVOMAX_OUTLIER above their median; every all-digit number of a typed
   * final or ours, and of a deleted bill of ours; and the counter's last (next_no - 1). Numbers are text,
   * compared as numbers. `now` dates the window (approve's own time; else the clock). On a tie the first of
   * InvoMax, a final, the counter names it.
   */
  private async highestUsed(q: Q, now: Date = this.clock()): Promise<{ n: number; from: HighestFrom }> {
    const since = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - INVOMAX_DAYS));
    const run = await q.rows<{ n: number; invoice_no: string; date: string }>(
      `SELECT invoice_no::int AS n, invoice_no, "date" AS date FROM legacy_invoices
       WHERE ${SEVEN} AND "date" >= $1 ORDER BY n`,
      [since],
    );
    const median = run.length ? (run[Math.floor((run.length - 1) / 2)] as { n: number }).n : 0;
    const im = run.filter((r) => r.n <= median + INVOMAX_OUTLIER).at(-1);
    const fin = await q.one<{ invoice_no: string; source: 'typed' | 'ours'; ticket_id: number }>(
      `SELECT invoice_no, source, ticket_id FROM (
         SELECT invoice_no, source, ticket_id FROM invoice_finals WHERE source IN ('typed', 'ours') AND ${DIGITS}
         UNION ALL
         SELECT invoice_no, 'ours', ticket_id FROM own_bill_deletions WHERE ${DIGITS}
       ) AS used ORDER BY invoice_no::bigint DESC LIMIT 1`,
    );
    const next = (await this.counter(q))?.next_no;
    let best: { n: number; from: HighestFrom } = { n: 0, from: { source: 'none', invoice_no: null, date: null, ticket_id: null } };
    if (im && im.n > best.n) best = { n: im.n, from: { source: 'invomax', invoice_no: im.invoice_no, date: im.date, ticket_id: null } };
    if (fin && Number(fin.invoice_no) > best.n)
      best = { n: Number(fin.invoice_no), from: { source: fin.source, invoice_no: fin.invoice_no, date: null, ticket_id: fin.ticket_id } };
    if (next !== undefined && next - 1 > best.n)
      best = { n: next - 1, from: { source: 'counter', invoice_no: String(next - 1), date: null, ticket_id: null } };
    return best;
  }

  /** Whether any bill of the shop (an old one of any date, a final, or a deleted bill of ours) already has this number. */
  private async taken(q: Q, no: string): Promise<boolean> {
    const hit = await q.one(
      `SELECT 1 AS x FROM legacy_invoices WHERE invoice_no = $1
       UNION ALL SELECT 1 FROM invoice_finals WHERE invoice_no = $1
       UNION ALL SELECT 1 FROM own_bill_deletions WHERE invoice_no = $1 LIMIT 1`,
      [no],
    );
    return hit !== undefined;
  }

  /**
   * Whether the first number was confirmed, the number the next bill would get (or the one to propose: above the
   * highest used, and at least the shop's first invoice number), and where the highest number used came from.
   */
  async firstNumber(q: Q): Promise<{ confirmed: boolean; proposed: string; from: HighestFrom }> {
    const high = await this.highestUsed(q);
    const confirmed = (await this.counter(q)) !== undefined;
    const proposed = confirmed ? high.n + 1 : Math.max(high.n + 1, (await this.settings.get(q)).firstInvoiceNo);
    return { confirmed, proposed: String(proposed), from: high.from };
  }

  /**
   * Confirms the first number, once: BadInput unless 7 digits above the highest used; Refused (409) once
   * confirmed, a confirm at the same moment included. The shop's confirms take turns (an advisory lock held to the
   * end of the transaction), so the second one sees the first's counter at its first check and is Refused, never
   * judged against the first's number (BadInput).
   */
  async confirmFirst(q: Q, no: string, by: string): Promise<void> {
    if (typeof no !== 'string' || !OWN_NO.test(no)) throw new BadInput('invoice_no must be 7 digits');
    await q.one(`SELECT pg_advisory_xact_lock(${CONFIRM_FIRST}, ${SHOP})`);
    if (await this.counter(q)) throw new Refused('the first invoice number is already confirmed');
    const high = (await this.highestUsed(q)).n;
    if (Number(no) <= high) throw new BadInput(`invoice_no must be above ${high}, the highest number used`);
    const made = await q.run(
      `INSERT INTO own_bill_counter (shop_id, next_no, confirmed_at, confirmed_by) VALUES (${SHOP}, $1, $2, $3)
       ON CONFLICT (shop_id) DO NOTHING`,
      [Number(no), nowIso(this.clock()), by],
    );
    if (!made) throw new Refused('the first invoice number is already confirmed');
  }

  /** The next number free everywhere, the old bills' window dated by `now`; call with the counter locked. */
  private async takeNumber(q: Q, now: Date): Promise<string> {
    let n = (await this.highestUsed(q, now)).n + 1;
    while (await this.taken(q, String(n))) n++; // an old InvoMax bill outside the window
    if (!OWN_NO.test(String(n))) throw new BadInput('no 7-digit invoice number is left');
    return String(n);
  }

  /** `when`, `shop` and `rule`: revision 1's (a fix keeps what the original printed); approve passes its own. */
  private snapshot(
    t: Ticket,
    no: string,
    revision: number,
    when: { date: string; time: string },
    shop: BillSnapshot['shop'],
    rule: TaxRule,
    lines: Line[],
    amounts: BillAmounts,
  ): BillSnapshot {
    const rows = billRows(lines);
    const address = addressLines(t);
    return {
      invoice_no: no,
      revision,
      date: when.date,
      time: when.time,
      customer: { first: t.first, last: t.last, phone: t.phone, ...(address.length ? { address } : {}) },
      vehicle: { year: t.year, make: t.make, model: t.model, plate: t.plate, vin: t.vin, odometer: t.odometer },
      mechanic: t.mechanic,
      labor: rows.labor,
      parts: rows.parts,
      amounts,
      shop: { ...shop, address: [...shop.address] },
      rule: { ...rule },
      ...(t.estimated ? { estimate: { no: estimateNo(t.id), date: t.estimated } } : {}),
    };
  }

  private async putRevision(q: Q, b: BillSnapshot, at: string, by: string): Promise<void> {
    await q.run(
      `INSERT INTO own_bill_revisions (shop_id, invoice_no, revision, snapshot, at, "by") VALUES (${SHOP}, $1, $2, $3, $4, $5)`,
      [b.invoice_no, b.revision, JSON.stringify(b), at, by],
    );
  }

  /**
   * The stored ticket and its data column as stored. `lock` (the default): the row is locked (FOR UPDATE) until the
   * transaction ends, so no save gets in between; false: a plain read, for a read-only GET. NotFound if missing.
   */
  private async ticketRow(q: Q, id: number, lock = true): Promise<{ t: Ticket; raw: unknown }> {
    const row = await q.one<{ data: unknown }>(`SELECT data FROM tickets WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    const t = row ? await this.tickets.get(q, id) : null;
    if (!row || !t) throw new NotFound(`no ticket ${id}`);
    return { t, raw: row.data };
  }

  /**
   * Bills the ticket, in `q`'s transaction: with the shop's counter and the ticket locked it checks the version,
   * takes the number, saves the ticket as filled, writes the invoice_finals row and revision 1, and moves the
   * counter. NotConfirmed (428) before the first number; AlreadyBilled (409, its number) when the ticket has our
   * bill; Stale for another version; Refused for a filled or deleted ticket; BadInput with no mechanic, no line or
   * lines that won't bill.
   */
  async approve(q: Q, ticketId: number, version: number, by: string, now: Date): Promise<BillSnapshot> {
    if (!(await this.counter(q, true))) throw new NotConfirmed(); // locked first: one bill numbered at a time per shop
    const { t, raw } = await this.ticketRow(q, ticketId);
    const fin = await q.one<{ invoice_no: string | null; source: string }>(
      'SELECT invoice_no, source FROM invoice_finals WHERE ticket_id = $1',
      [ticketId],
    );
    if (fin?.source === 'ours' && fin.invoice_no) throw new AlreadyBilled(fin.invoice_no);
    if (t.status === 'deleted') throw new Refused("can't bill a deleted ticket");
    if (t.status === 'filled' || fin) throw new Refused('this ticket is already filled');
    // 1. the version (save checks it again, in this transaction)
    if (t.version !== version) throw new Stale(t);
    const set = await this.settings.get(q);
    const { lines, deposits, amounts } = billable(t, raw, set.rule);
    // 2. the number
    const no = await this.takeNumber(q, now);
    // 3. the ticket, filled, holding exactly the lines billed
    t.lines = lines;
    t.deposits = deposits;
    if (t.status === ESTIMATE) t.estimated = t.created.slice(0, 10); // its bills say so from now on
    t.status = 'filled';
    t.back_note = '';
    await this.tickets.save(q, t, version);
    // 4. the final and revision 1
    const at = nowIso(now);
    const bill = this.snapshot(t, no, 1, { date: at.slice(0, 10), time: at.slice(11, 16) }, printed(set), set.rule, lines, amounts);
    await q.run(
      `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by, parts, labor, supplies, tax, total, taxable)
       VALUES (${SHOP}, $1, $2, 'ours', $3, $4, $5, $6, $7, $8, $9, $10)`,
      [ticketId, no, at, by, amounts.parts, amounts.labor, amounts.supplies, amounts.tax, amounts.total, taxedCents(amounts, set.rule)],
    );
    await this.putRevision(q, bill, at, by);
    // 5. the counter
    await q.run('UPDATE own_bill_counter SET next_no = $1', [Number(no) + 1]);
    return bill;
  }

  /**
   * Our bill's row (its ticket and total), locked (FOR UPDATE) until the transaction ends: a fix or delete of the
   * same bill at the same moment waits, then reads it again (gone after a delete). NotFound unless `no` is ours.
   */
  private async ours(q: Q, no: string): Promise<{ ticket_id: number; total: number | null }> {
    const row = await q.one<{ ticket_id: number; total: number | null }>(
      "SELECT ticket_id, total FROM invoice_finals WHERE invoice_no = $1 AND source = 'ours' FOR UPDATE",
      [no],
    );
    if (!row) throw new NotFound(`no bill ${no}`);
    return row;
  }

  private revisionsOf(q: Q, no: string): Promise<StoredRevision[]> {
    return q.rows<StoredRevision>(
      'SELECT revision, at, "by", snapshot FROM own_bill_revisions WHERE invoice_no = $1 ORDER BY revision',
      [no],
    );
  }

  /**
   * A fix: the desk's edit of the billed ticket (as the edit route, a filled ticket allowed), then a new revision
   * under the same number with revision 1's date, time, shop details and rule (SHOP1_RULE for a bill made before
   * bills kept their rule), and the final's amounts updated, in
   * `q`'s transaction, the final and the ticket locked. Earlier revisions are never changed. NotFound unless `no`
   * is ours; Stale; Invalid / BadInput as approve.
   */
  async fix(q: Q, no: string, fields: Record<string, unknown>, version: number, by: string, now: Date): Promise<BillSnapshot> {
    const { ticket_id } = await this.ours(q, no);
    const revs = await this.revisionsOf(q, no);
    const first = revs[0];
    const last = revs[revs.length - 1];
    if (!first || !last) throw new NotFound(`no bill ${no}`);
    const { t, raw } = await this.ticketRow(q, ticket_id);
    if (t.version !== version) throw new Stale(t);
    if (t.status !== 'filled') throw new Refused("this bill's ticket is not filled");
    const was = JSON.parse(first.snapshot) as BillSnapshot;
    const rule = was.rule ?? SHOP1_RULE;
    const d: Record<string, unknown> = { ...fields };
    for (const k of ['version', 'who', 'status']) delete d[k];
    const depositsSent = Object.hasOwn(d, 'deposits');
    edit(t, d, 'desk', () => nowIso(now), now, { billFix: true });
    // checked as approve does; lines or deposits sent (checked by edit) replace the stored ones
    const { lines, deposits, amounts } = billable(t, raw, rule, { lines: Object.hasOwn(d, 'lines'), deposits: depositsSent });
    t.lines = lines;
    t.deposits = deposits;
    await this.tickets.save(q, t, version, { depositsSent });
    const bill = this.snapshot(t, no, last.revision + 1, { date: was.date, time: was.time }, was.shop, rule, lines, amounts);
    const at = nowIso(now);
    await q.run(
      `UPDATE invoice_finals SET parts = $1, labor = $2, supplies = $3, tax = $4, total = $5, taxable = $6, version = version + 1
       WHERE ticket_id = $7 AND source = 'ours'`,
      [amounts.parts, amounts.labor, amounts.supplies, amounts.tax, amounts.total, taxedCents(amounts, rule), ticket_id],
    );
    await this.putRevision(q, bill, at, by);
    return bill;
  }

  /**
   * Deletes our bill, in `q`'s transaction, the final and the ticket locked: it checks the version, puts the
   * ticket back to approved (its lines and deposits as they are, back_note empty), removes the invoice_finals row
   * and every revision, and writes the note (the final's total). The number is never issued again. NotFound
   * unless `no` is ours (a second delete too, at the same moment as well); Stale for another version; Refused
   * unless the ticket is filled, or when the final has no total; BadInput for a reason over REASON_MAX characters
   * or with a control character.
   */
  async remove(q: Q, no: string, version: number, reason: string, by: string, now: Date): Promise<Ticket> {
    if (typeof reason !== 'string' || CONTROL.test(reason)) throw new BadInput('the reason must be plain text on one line');
    const why = reason.trim();
    if (why.length > REASON_MAX) throw new BadInput(`the reason must be at most ${REASON_MAX} characters`);
    const fin = await this.ours(q, no);
    const { t } = await this.ticketRow(q, fin.ticket_id);
    if (t.version !== version) throw new Stale(t);
    if (t.status !== 'filled') throw new Refused("this bill's ticket is not filled");
    if (fin.total === null) throw new Refused("this bill's total is missing");
    // set directly, as approve does: the domain's move refuses filled -> approved
    t.status = 'approved';
    t.back_note = '';
    const saved = await this.tickets.save(q, t, version);
    await q.run('DELETE FROM own_bill_revisions WHERE invoice_no = $1', [no]);
    await q.run("DELETE FROM invoice_finals WHERE invoice_no = $1 AND source = 'ours'", [no]);
    await q.run(
      `INSERT INTO own_bill_deletions (shop_id, invoice_no, ticket_id, deleted_at, deleted_by, total, reason)
       VALUES (${SHOP}, $1, $2, $3, $4, $5, $6)`,
      [no, fin.ticket_id, nowIso(now), by, fin.total, why],
    );
    return saved;
  }

  /** Every open estimate, newest first. One whose lines are damaged is listed too, without a total. */
  async estimates(q: Q): Promise<EstimateRow[]> {
    const tickets = await this.tickets.list(q, [ESTIMATE]);
    const raws = await q.rows<{ id: number; data: unknown }>('SELECT id, data FROM tickets WHERE status = $1', [ESTIMATE]);
    const raw = new Map(raws.map((r) => [r.id, r.data]));
    const { rule } = await this.settings.get(q);
    return tickets.flatMap((t) => {
      if (!raw.has(t.id)) return []; // gone between the two reads
      let total: number | null = null;
      try {
        total = billable(t, raw.get(t.id), rule, { estimate: true }).amounts.total;
      } catch {
        // no total
      }
      return {
        id: t.id,
        no: estimateNo(t.id),
        date: t.created.slice(0, 10),
        name: `${t.first} ${t.last}`.trim(),
        phone: phoneDigits(t.phone),
        vehicle: [t.year, t.make, t.model].filter(Boolean).join(' '),
        plate: t.plate,
        total,
      };
    });
  }

  /**
   * An open estimate as it prints: what its bill would say today, numbered E-<ticket id> and dated the day it was
   * made. NotFound unless the ticket is an open estimate; BadInput when its lines can't be priced.
   */
  async estimate(q: Q, id: number): Promise<BillSnapshot> {
    const { t, raw } = await this.ticketRow(q, id, false);
    if (t.status !== ESTIMATE) throw new NotFound(`no estimate ${id}`);
    const set = await this.settings.get(q);
    const { lines, amounts } = billable(t, raw, set.rule, { estimate: true });
    const when = { date: t.created.slice(0, 10), time: t.created.slice(11, 16) };
    return this.snapshot(t, estimateNo(id), 1, when, printed(set), set.rule, lines, amounts);
  }

  /** Every deleted bill's note, newest first (cents); notes of one second in the order written, the last first. */
  deletions(q: Q): Promise<Deletion[]> {
    return q.rows<Deletion>(
      'SELECT invoice_no, ticket_id, deleted_at, deleted_by, total, reason FROM own_bill_deletions ORDER BY deleted_at DESC, seq DESC',
    );
  }

  /** The ticket's own bill number (ours, source 'ours'), or null: no bill, or one InvoMax made. */
  async ofTicket(q: Q, ticketId: number): Promise<string | null> {
    const row = await q.one<{ invoice_no: string }>(
      "SELECT invoice_no FROM invoice_finals WHERE ticket_id = $1 AND source = 'ours' AND invoice_no IS NOT NULL",
      [ticketId],
    );
    return row ? row.invoice_no : null;
  }

  /** Our bill's latest revision, every revision's when and who, and its ticket; null unless `no` is ours. */
  latest(q: Q, no: string): Promise<OwnBill | null> {
    return this.read(q, no, (revs) => revs[revs.length - 1]);
  }

  /**
   * Revision `rev` of our bill as it was stored (what that print showed: read-only), every revision's when and
   * who, and its ticket; null unless `no` is ours and has that revision.
   */
  revision(q: Q, no: string, rev: number): Promise<OwnBill | null> {
    return this.read(q, no, (revs) => revs.find((r) => r.revision === rev));
  }

  private async read(q: Q, no: string, pick: (revs: StoredRevision[]) => StoredRevision | undefined): Promise<OwnBill | null> {
    const row = await q.one<{ ticket_id: number }>("SELECT ticket_id FROM invoice_finals WHERE invoice_no = $1 AND source = 'ours'", [no]);
    if (!row) return null;
    const revs = await this.revisionsOf(q, no);
    const got = pick(revs);
    if (!got) return null;
    return {
      bill: JSON.parse(got.snapshot) as BillSnapshot,
      revisions: revs.map(({ revision, at, by }) => ({ revision, at, by })),
      ticket_id: row.ticket_id,
    };
  }
}
