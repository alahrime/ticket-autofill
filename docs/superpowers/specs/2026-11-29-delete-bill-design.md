# Delete a bill (admin only): design

**Date:** 2026-11-29. **Status:** approved by the owner, 2026-11-29.

## Why
Sometimes a bill is printed just to show the customer, and the sale never happens: the customer can't pay, or doesn't agree with the owner. Every printed bill counts as final today, and nothing can remove it from our records. The owner wants to remove such a bill, so it doesn't count as a sale. The same button cleans up a test bill made on the live shop.

## Decisions (owner, 2026-11-29)
- A printed bill **is final unless the owner deletes it**. There is no "Signed" step and no time window.
- The deleted bill's **invoice number is skipped**: it is never issued again. A short note is kept: the number, when it was deleted, who deleted it, the total, and an optional reason.

## Goals
- **Delete bill** on our own bill: in Bill history (bill detail), and on a billed ticket at the desk (`web/admin.html`). Admins only; mechanics never see it.
- **Confirming:** one confirm box shows the number, the customer, the total and an optional reason field, and needs a second tap.
- **The result:**
  - The bill's `invoice_finals` row and **all** its `own_bill_revisions` go. It no longer shows in Bill history, the totals or the reports.
  - The ticket goes back to **approved**, with its lines and deposits as they were, its version + 1, and `back_note` left empty. The admin can then change it and Approve & print again (with a new number), or delete the ticket as usual.
- **The note:** a new `own_bill_deletions` table, insert-only, holding invoice_no, ticket_id, deleted_at, deleted_by, total (cents) and reason. Its rows are shown as a small "Deleted bills" list at the bottom of Bill history (number, date, who, total, reason). This list is the builder's call.

## Anti-goals
- A deleted number issued again, even when the deleted bill was the newest. `taken()` and `highestUsed()` must count `own_bill_deletions`.
- Two deletes at once (two devices, or a double tap) deleting twice or writing two notes. Delete is one `BEGIN IMMEDIATE` transaction: the second gets 404.
- A delete that half happens: final removed but ticket still filled, or similar. Everything happens in one transaction.
- Deleting an InvoMax bill (`source` invomax, typed or none), or any bill while `ownBilling` is off: both get 404.

## Not included
- Undo, and keeping the deleted bill's contents. The owner wants it gone; only the note stays.
- A "Signed" or "Void" state.

## API (the builder may adjust names)
- `DELETE /api/own-bills/:no`. Admin only; 404 while own billing is off or for a bill that isn't ours.
  - Body `{version, reason?}`, where version is the ticket's. Stale gives 409 with the ticket.
  - Reason: at most 200 characters, no control characters.
  - Answer: 200 with the ticket, now approved.
- `GET /api/own-bills/deleted`: the notes, newest first. Admin only; 404 while off.
- Both go in OpenAPI, with the Orval client regenerated.

## Constraints
The usual house rules hold:
- Money is in cents.
- No customer data in git, tests or logs (JANE DOE, (555)010-0000, XKS-4827, invoices 9000001+).
- Never write in `C:\hunni`.
- `shop.py` and `tickets.py` are unchanged.
- One implementer and two reviewers per task. Green `run-many -t test lint typecheck` and `pages-e2e`.
- Never push without the owner's yes.

The live shop runs the build on `main`, so build on a branch. It goes live only when the owner says yes: merge, rebuild, `start-shop.bat`.

## Approaches
- **Remove the bill and keep a note** (picked): matches "delete from our records", and the note explains the gap in the numbers.
- Mark it void and keep it hidden: safer for audits, but not what the owner asked for. Declined.
