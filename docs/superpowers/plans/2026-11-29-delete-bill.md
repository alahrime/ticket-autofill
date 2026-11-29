# Delete a bill: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin can delete one of our own bills. The ticket goes back to approved, the invoice number is never issued again, and a note of the deletion is kept.

**Architecture:**
- A new `OwnBills.remove()` in `apps/api/src/billing/ownbills.ts` does all the work in one `BEGIN IMMEDIATE` transaction (the existing `this.transaction`).
- The routes go in `routes/ownbills.ts`.
- The note table `own_bill_deletions` feeds `taken()` and `highestUsed()`.
- The UI is a Delete bill button in BillDetail and admin.html, plus a "Deleted bills" list in BillHistory.

**Tech Stack:**
- Express 5 and `node:sqlite`.
- OpenAPI with Orval (`NX_DAEMON=false npx nx run api-client:generate`).
- React 19 function components and hooks.
- Jest (the flag is `--testPathPatterns`) and Playwright (`NX_DAEMON=false npx nx e2e pages-e2e`).

**Spec:** `docs/superpowers/specs/2026-11-29-delete-bill-design.md`

## Global Constraints
- Admin only. 404 while `ownBilling` is off, and for a number that isn't `source='ours'`.
- Everything runs in one transaction:
  - the `invoice_finals` row is removed;
  - all of the bill's `own_bill_revisions` rows are removed;
  - the ticket moves to `approved` with version + 1, keeping its lines and deposits;
  - one `own_bill_deletions` row is inserted.
- A deleted number is never issued again, even when it was the newest.
- The reason is optional: at most 200 characters, no control characters (`/[\x00-\x1f\x7f]/`, written with escapes), and trimmed.
- No customer data in git, tests or logs. Use JANE DOE, (555)010-0000, XKS-4827 and invoice numbers 9000001+.
- `shop.py` and `tickets.py` are unchanged. Never write in `C:\hunni`. No CDN.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push. Never commit `.superpowers` files.
- Each task ends green, run in `shop-web/`:
  - `NX_DAEMON=false npx nx run-many -t test lint typecheck`
  - Task 2 also runs `NX_DAEMON=false npx nx e2e pages-e2e`.

## Review Focus
1. **The deleted bill was the newest one, and the counter or the finals no longer show its number.** The next Approve & print must still skip it (Task 1 test).
2. **Two deletes at once.** Exactly one note is written, and the second delete gets 404 (Task 1 test).
3. **Delete, then Approve & print the same ticket again.** It gets a new, higher number, and Bill history shows only the new bill (Task 1 test).
4. **A Stale version.** Nothing changes, and the reply is 409 with the ticket (Task 1 test).
5. **The desk shows a ticket whose bill another device just deleted.** The page must not offer Reprint or Fix for a bill that is gone. After the action fails with 404, it refreshes (Task 2 e2e).

---

### Task 1: Server: delete, the note, the number guard

**Files:**
- Modify: `apps/api/src/billing/ownbills.ts`, `apps/api/src/routes/ownbills.ts`, `apps/api/openapi.yaml`.
- Regenerate: `libs/api-client`.
- Check: anything else that reads `invoice_finals` by ticket, such as `history/links.ts` and `routes/bills.ts`. Make sure it copes with the row being gone.
- Test: `apps/api/test/ownbills.spec.ts`.

**Interfaces:**
- Produces:
  - `OwnBills.remove(no: string, version: number, reason: string, by: string, now: Date): Ticket`. It throws `NotFound` (not ours or unknown), `Stale` or `BadInput` (reason).
  - `OwnBills.deletions(): Deletion[]`, where `Deletion = { invoice_no: string; ticket_id: number; deleted_at: string; deleted_by: string; total: number /* cents */; reason: string }`, newest first.
  - `DELETE /api/own-bills/:no` with body `{version: number, reason?: string}`. It answers 200 `{ticket}` (the same ticket shape as the other ticket routes), 404, 409 Stale with the ticket, or 400.
  - `GET /api/own-bills/deleted`, which answers `{deletions: [...]}`. Money in the JSON is dollars with 2 decimals, as in the existing bill API.
  - Register `/deleted` before `/:no`.

- [ ] **Step 1: Write the failing tests** in `ownbills.spec.ts`:
  - `delete removes the bill and its revisions and puts the ticket back to approved`: approve, then fix once (2 revisions), then DELETE. Expect 200, ticket status `approved`, the same lines and deposits, and version + 1. `GET /api/own-bills/:no` then gives 404, and `by-ticket` gives 404.
  - `a deleted newest number is never issued again`: approve gives 9000010. Delete it. Approve another ticket and expect 9000011. Do this both with the counter as is and after you set the counter's `next_no` back to 9000010 directly in the test DB, so `taken()` alone has to catch it.
  - `delete then approve the same ticket gives a new number`.
  - `a stale version changes nothing`: expect 409, the bill still there and no note.
  - `two deletes`: the second gets 404, and there is exactly 1 row in `own_bill_deletions`. Add a second-`DatabaseSync` case if the existing concurrency tests do that.
  - `the note`: `GET /api/own-bills/deleted` shows the number, deleted_by, total `"163.95"` (or whatever the test bill comes to) and the trimmed reason.
  - `the reason`: 201 characters gives 400, a control character gives 400, and no reason is fine.
  - `refusals`: 404 while off; 401 signed out; 403 for a mechanic; 404 for an InvoMax or typed final's number; 404 for `abc`.
  - `the ticket can be deleted again once its bill is gone`: the I3 guard no longer refuses it.
- [ ] **Step 2: Run the tests and see them fail.** Run `NX_DAEMON=false npx nx test api --testPathPatterns=ownbills`. Expect FAIL with 404 on DELETE.
- [ ] **Step 3: Implement.**
  - Add `own_bill_deletions` to SCHEMA. The columns are `invoice_no TEXT PRIMARY KEY`, ticket_id, deleted_at, deleted_by, total INTEGER and reason TEXT.
  - `taken()` and `highestUsed()` also count its numbers.
  - `remove()` does this in one `this.transaction`: `ours(no)`, the ticket row, the version check, the status set to `approved` through `this.tickets.saveTx`, the DELETE of the revisions and the final, then the INSERT of the note. Take the total from the final row.
  - Add the routes with the same middleware chain as the fix route, plus OpenAPI and the client regeneration.
- [ ] **Step 4: Run the tests and see them pass.** Run the same command, then the full `run-many`.
- [ ] **Step 5: Commit** with the message `feat(api): delete our own bill; its number is skipped and noted`.

### Task 2: Admin UI: Delete bill and the Deleted bills list

**Files:**
- Modify: `apps/admin-app/src/bills/BillDetail.tsx`, `apps/admin-app/src/bills/BillHistory.tsx`, `web/admin.html`.
- Test: `BillDetail.test.tsx`, `BillHistory.test.tsx`, `pages-e2e/src/ownbills.spec.ts`.

**Interfaces:**
- Consumes: Task 1's routes, through the regenerated Orval hooks in the React app and `api()` in admin.html.

- [ ] **Step 1: Write the failing tests.**
  - BillDetail:
    - our bill shows **Delete bill**, and an InvoMax bill doesn't;
    - clicking it opens a confirm box showing `#<no>`, the customer name, the total and a Reason field (maxLength 200);
    - Cancel does nothing;
    - Delete calls the DELETE with the ticket's version and the reason, then goes back to `/bills` with the flash "Bill #<no> deleted. Its ticket is back in Approved."
  - BillHistory: a "Deleted bills" section lists the notes (number, date, who, total, reason). The section is hidden when there are none.
  - e2e (pages-e2e ownbills):
    - At the desk, a billed ticket shows Delete bill next to Reprint and Fix bill. Confirm it with the reason "TEST". The ticket shows in the Approved column with Approve & print. Bill history no longer lists the number, and the Deleted bills list shows it with "TEST".
    - Approve & print it again: the new number is higher.
    - The stale-page case from Review Focus 5: page A shows the billed ticket, and page B deletes the bill. Page A's Reprint, Fix or Delete then gets a 404, shows "This bill was deleted", and redraws the ticket as approved.
    - Delete is not shown with own billing off.
- [ ] **Step 2: Run the tests and see them fail.**
- [ ] **Step 3: Implement.**
  - Use the existing modal and confirm style in admin.html, and the existing dialog pattern in the React app.
  - Clear `S.bills[ticketId]` after a delete.
  - Mechanic pages are unchanged.
- [ ] **Step 4: Run the tests and see them pass.** Run `run-many` and the full `pages-e2e`.
- [ ] **Step 5: Commit** with the message `feat(admin): Delete bill, and the Deleted bills list`.
