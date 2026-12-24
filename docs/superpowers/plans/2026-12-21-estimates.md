# Estimates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Printable estimates that count for nothing until the customer agrees, then become one of our bills.

**Architecture:** An estimate is a ticket with status `estimate`; only `OwnBills.approve` (or delete) takes it out of that status. The list and the print page are React pages in the admin app; the form is the desk's ticket form (`web/admin.html`).

**Tech Stack:** TypeScript, Express, node:sqlite, React 19, orval client, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-estimates-design.md`

## Global Constraints
- The number is `E-<ticket id>`; an estimate never takes an invoice number.
- The printed estimate says `This is an estimate`; it has no storage fee, acceptance of charges, deposit or balance due.
- A bill made from one prints `Previously estimate E-<id>, MM/DD/YY` (the day the estimate was made).
- Technicians never see one. Bills already issued print exactly as before. Made-up data only in tests.
- Work only in this worktree; going live needs the owner's yes.

## Review Focus
- Approve & print pressed twice, or on two devices: one bill (the second gets AlreadyBilled).
- Billing fails (first number not confirmed): still an estimate, and its typed changes are kept.
- A deposit typed under Customer approved, then Cancel: nothing is stored.
- A bill from an estimate is fixed, or deleted and billed again: the note is still there.
- An estimate whose stored lines are damaged: the list still loads (total null).

### Task 1: Domain and API
**Files:** `libs/domain/src/{ticket,delete}.ts`, `apps/api/src/{store,billing/ownbills,history/bills,view}.ts`, `routes/{tickets,ownbills,app}.ts`, `openapi.yaml`, `libs/api-client/src/gen` (generated). Test: `apps/api/test/estimates.spec.ts`.

**Produces:**
- `Ticket.estimated?: string` (YYYY-MM-DD, set when an estimate is billed); `estimateNo(id: number): string`.
- `POST /api/tickets {estimate: true}` (admin) -> status `estimate`. `TicketStore.create(fields, status = 'waiting')`.
- `GET /api/estimates` -> `{estimates: {id, no, date, name, phone, vehicle, plate, total: number | null}[]}`, newest first.
- `GET /api/estimates/:id` -> `{bill: BillSnapshot, ticket_id}`, `bill.invoice_no` = `E-<id>`; 404 unless it is an open estimate. Both are 404 with own billing off.
- `BillSnapshot.estimate?: {no, date}`; `Bill.own.estimate: {no, date} | null`.

- [ ] Write failing tests: create; default list, board statuses, a technician, `/api/invoices` and `/api/reports/tax` leave it out; every move refused; GET list and one with supplies and tax; technician optional; approve gives a normal bill with the note, in search and the report; billed twice -> 409; unconfirmed number -> 428 and still an estimate; fix, and delete then bill again, keep the note; delete, restore, purge after 14 days; damaged lines -> total null.
- [ ] Run `npx jest -c apps/api/jest.config.cts estimates`: FAIL. Implement, regenerate the client (`npx nx run api-client:generate`), run: PASS. Commit.

### Task 2: Printed estimate, and the note on bills
**Files:** `apps/admin-app/src/print/{BillPrint.tsx,billText.ts,print.css}`, create `print/EstimatePrint.tsx`, `bills/BillDetail.tsx`, `App.tsx`. Tests beside them.

**Produces:** `EstimatePrint({id})` at `/estimates/<id>/print`; `PrintPage` shared with `BillPrint`.

- [ ] Failing tests: two copies; `ESTIMATE : E-42`, `This is an estimate`, a signature line; no storage, deposit or balance text; a bill with `estimate` prints the note, one without is unchanged; Bill history's detail shows the note.
- [ ] Implement; `npx nx test admin-app`: PASS. Commit.

### Task 3: The estimates page and "+ Estimate"
**Files:** create `apps/admin-app/src/estimates/{Estimates.tsx,Estimates.test.tsx}`; `AppHeader.tsx`, `App.tsx`, `styles.css`, `web/admin.html` (header link).

- [ ] Failing tests: rows newest first; the box filters by name, phone, plate and number; empty and error states; links `/admin#new-estimate`, `/admin#estimate=<id>`, `/estimates/<id>/print`.
- [ ] Implement; PASS. Commit.

### Task 4: The desk form
**Files:** `web/admin.html`. Test: `apps/pages-e2e/src/estimates.spec.ts` (its own shop, own billing on).

- [ ] Failing browser tests: make and print; reopen and change; Customer approved, Cancel stores nothing; Customer approved with an added line, technician and deposit -> bill, note on paper, in Bill history and the tax report, gone from Estimates; delete and restore; axe finds nothing.
- [ ] Implement `S.approving` beside `S.fix`; deposits are staged while approving; PASS. Commit.

### Task 5: Whole check
- [ ] `nx run-many -t test lint typecheck`, both builds, all of `pages-e2e`; look at the printed sheet and the form on screen; update HANDOFF.md. Commit.
