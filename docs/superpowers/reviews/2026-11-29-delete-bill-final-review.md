# Final review: delete-bill (bd592f3..14cfc56)

Reviewer: final whole-branch review, read-only. Tests not run (implementers ran them; ledger records green run-many and pages-e2e 69/69).

## Strengths

- **One transaction, really.** `OwnBills.remove()` (apps/api/src/billing/ownbills.ts:414-440) validates the reason before taking the lock, then in one `BEGIN IMMEDIATE` does `ours(no)` -> ticket row -> version -> filled check -> total check -> `saveTx` (approved, version + 1, back_note '') -> DELETE revisions -> DELETE final -> INSERT note. Any throw rolls back. No half-done state is reachable.
- **Two deletes.** The second one sees no `source='ours'` row and gets NotFound (404) inside the lock; the PRIMARY KEY on `own_bill_deletions.invoice_no` is a second guard. Tested from a second `DatabaseSync` (ownbills.spec.ts:493).
- **Number never reissued.** `highestUsed()` unions `own_bill_deletions` into the finals query (ownbills.ts:202-210), so the deleted number is counted even when the counter is set back; `taken()` (ownbills.ts:222-228) checks the notes as well. Deleted numbers are not subject to the InvoMax outlier rule (that applies only to `im_invoices`), so a deleted number can't be filtered out. The counter never moves back. Tested with the counter set back (ownbills.spec.ts:463).
- **Typed finals** refuse a deleted number (history/links.ts:395), and the at-or-above-next rule already covers anything higher.
- **First-number check** counts deletions too (`firstNumber` -> `highestUsed`), though deletions can only exist after the confirm anyway.
- **Readers.** Every reader of bills keys on `status = 'filled'` (history/bills.ts:121 `TICKETS`, store.ts:119 `filledMarker`, links `filled()`), and the `invoice_finals` row is gone, so the deleted bill leaves Bill history, its totals, NeedsBill, and the job index (whose marker changes). There is no separate monthly report in the codebase; report.py and the Python side don't read `invoice_finals`.
- **Migration / first start.** `CREATE TABLE IF NOT EXISTS own_bill_deletions` runs in the `OwnBills` constructor, which `openHistory()` (server.ts:68) builds on every start whether own billing is on or off. `LinkStore.ownDeleted()` checks `sqlite_master` first, so it can't fail on a database the table was never added to. Restore requires the server stopped (backup.ts:346), so the table is made on the next start.
- **Routes**: `/deleted` is registered before `/:no`; the middleware chain matches Fix (ownBilling, admin, validNo, jsonBody, validRequest); Stale -> 409 with the ticket; money in dollars. OpenAPI and the Orval client were regenerated; the contract test now exercises DELETE with a real body.
- **UI**: React Delete is single-flight through a ref, Cancel/Escape are disabled mid-delete, it's gated on own billing (a 404 while off doesn't claim "deleted"), and `invalidateQueries()` refreshes the Deleted bills list. The desk guards double taps (`billAsking`, `S.busy`), checks `S.cur !== t` after each await, clears `S.bills`, and handles Review Focus 5 (stale page -> 404 -> "This bill was deleted", redraw as approved) on Reprint, Fix and Delete, with e2e coverage. The reason is rendered as text only (React), never as HTML.
- **Rules**: shop.py and tickets.py are unchanged. No `.superpowers` files are committed. All 4 commits carry the Co-Authored-By line. Test data uses JANE DOE, the fixture phone and plate, and invoices 9000001+; I found no other names, phones or VINs in the added lines.

## Issues

### Critical
None.

### Important
None.

### Minor

**M1. The desk treats any 404 on a bill as "deleted" (web/admin.html:1268, used at 1252, 1309, and in openFix).**
- What's wrong: `billGoneFor` is true for any 404 when `S.bills` still holds the number. `GET /api/own-bills/:no` also answers 404 for our bill whose saved copy is missing (ownbills.ts:479, `revisions === 0`, a state BillDetail already warns about). It does the same after a restart with `ownBilling` turned off while a desk page stayed open.
- Why it matters: in those cases the desk says "This bill was deleted." when the bill still exists and still counts. For a bill with a missing copy, Delete bill is also unreachable at the desk, because `deleteBillOpen` needs the GET to succeed. Bill history (React) can still delete it. Both cases are rare (damage, or a settings change plus a stale page), but the message is the kind an owner would trust.
- Fix: in `billGone`, after reloading the ticket, say "deleted" only if the ticket is no longer filled (or `by-ticket` now 404s). Otherwise say "This bill can't be opened" and keep the buttons. In `deleteBillOpen`, if the GET fails with a 404 while `by-ticket` still names the number, fall back to a confirm box without the total.

**M2. A typed final with leading zeros gets past the deleted-number check (apps/api/src/history/links.ts:395).**
- What's wrong: `ownDeleted` compares text, so typing `09000010` for a deleted `9000010` is accepted as a typed final.
- Why it matters: it's cosmetic only. `taken('9000010')` still holds through the note, and `highestUsed` CASTs it to the same value, so nothing is reissued. Bill history would show a typed final that looks like the deleted number.
- Fix: compare numerically, `WHERE CAST(invoice_no AS INTEGER) = ?`, or strip leading zeros before the lookup.

**M3. "Deleted bills" shows the raw `admin#<id>` in the By column (apps/admin-app/src/bills/BillHistory.tsx:199).**
- What's wrong: the column prints `deleted_by` as stored.
- Why it matters: it matches how revisions show `by`, but a shop owner reading an audit note expects a name.
- Fix: map the id to the user's name, server-side in `deletions()` or through the users list. This can be a follow-up.

## Triage of deferred items and rulings

| Ledger item | Verdict | Reason |
|---|---|---|
| Ruling: a typed final must also refuse a number in own_bill_deletions | Fine (agreed, and done) | Matches the spec's "never issued again". Ours sit above InvoMax's run, so a real InvoMax number can't collide. |
| T1: openapi DELETE example version 7 coupled to contract run order | Fine to leave | Test-only fragility. The contract test sorts deletes last and would fail loudly, not silently. |
| T1: control chars checked before trim (trailing newline -> 400) | Fine to leave | Both UIs use a single-line `<input>`, so a newline can't be typed. A pasted tab gives a clear 400, and nothing is deleted. |
| T1: C1/bidi chars pass | Fine to leave | Only React renders the reason, and as text (no HTML injection). At worst a display oddity in an admin-only list. |
| T1: damaged ticket row -> bill can't be deleted (404) | Fine to leave | It refuses safely, with no half-delete. Damaged ticket JSON already blocks Fix and Approve. |
| T1: GET /deleted unbounded | Fine to leave | Rows are tiny and deletes are rare (a handful a year). |
| T2: Reprint opens tab before check | Fine to leave | Needed to keep the popup inside the click gesture. The tab is closed on failure, matching Approve & print. |
| T2: S.bills not cleared if desk left ticket mid-DELETE | Fine to leave | The next by-ticket ask 404s and the poll redraws, so there is no wrong action. |
| T2: billGone message lost when re-billed elsewhere | Fine to leave | The ticket shows its new bill correctly; only an info line is lost. |
| T2: React focus after success/404 | Fine to leave | Accessibility polish. The flash is a role=status live region. |
| T2: alertdialog aria-describedby | Fine to leave | Accessibility polish. The e2e axe check passes. |
| T2: history flash not cleared on later searches | Fine to leave | Cosmetic. It clears when a row is opened. |
| T2: hidden-section test weak | Fine to leave | Low-risk UI branch (`notes.length === 0 -> null`). |
| T2: .confirm #a11 hard-coded | Fine to leave | Style token nit. |
| T2: desk Escape/Enter and error-path e2e missing | Fine to leave | The behaviour is simple (native dialog plus an Enter preventDefault). Worth adding later. |

## Declined to judge

- The generated Orval client (`libs/api-client/src/gen`): I skimmed it for shape only. It matches the OpenAPI operations and schemas, and I didn't review it line by line.
- Whether the test suites are green: per instructions, I didn't run them. I relied on the ledger.
- The visual styling in styles.css and the desk dialog's look.

## Assessment

**Ready to merge: Yes.** No Critical or Important issues. On the questions that matter for a live shop:
- Number reuse: no path issues or accepts a deleted number again. That covers approve, the first number, typed finals, InvoMax import, and the outlier rule.
- Atomicity: one IMMEDIATE transaction, so a delete can't half happen.
- Readers: every reader of bills drops the deleted bill.
- Existing databases: a live tickets.db gets the table on first start with no manual step.
- House rules: held.

M1 is worth a small follow-up, because a false "deleted" message would mislead the owner, but it only shows up on rare damage or settings-change paths. M2 and M3 are cosmetic.
