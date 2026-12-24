# v2 catch-up: v1's December features on Postgres — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge every commit on `main` since `v2` was cut (`9c24b0d..0e43b64`, 19 commits) into v2, with the new server code running on Postgres per shop, so phase 3 starts from a v2 that does everything v1 does.

**Architecture:**
- One merge of `origin/main` into the session branch.
- Conflicts keep v2's structure: Postgres, `shopRoute`, stateless stores on `q`, no InvoMax code. They also keep v1's new behaviour and wording.
- New server code written on `main` for SQLite is ported in the same task:
  - estimates (a ticket status);
  - the Monthly Tax Gross Income report;
  - customer address;
  - deposits on new tickets and fixes;
  - the estimate note on bills.
- A second task adds the cross-shop and concurrency tests v1 never needed, and the docs.

**Tech Stack:** TypeScript, Express 5, Nx, Postgres 16 (`pg`), React 19 admin app, Jest, Vitest, Playwright, Orval.

**Spec:** `docs/superpowers/specs/2026-12-09-hosted-multi-shop-design.md` (§1: "Only urgent fixes go [to `main`], and each is merged forward into v2"). The feature specs live on `main` and arrive with the merge:
- `docs/superpowers/specs/2026-12-21-estimates-design.md`
- `docs/superpowers/specs/2026-12-21-one-page-deposits-design.md`
- `docs/superpowers/specs/2026-12-21-tax-report-address-design.md`

## Global Constraints

- **Branches:**
  - Work on the session branch, which merges into `v2` by pull request.
  - Never commit to or push `main`; the shop PC runs it.
  - Bring `main` in with a real merge (`git merge origin/main`), not a rebase or cherry-picks, so later `main` fixes merge forward cleanly.
- **Isolation (from phase 2, unchanged):**
  - Every shop-owned table has `shop_id NOT NULL` first in every primary and unique key, with RLS enabled and forced.
  - The app role `myopic_app` is not the owner and not BYPASSRLS.
  - Every route runs through `shopRoute`, and the shop id comes only from the session.
  - New tables need migrations appended to `libs/pg/src/migrations.ts`; never edit an existing migration. This merge should need none: estimates are tickets, and address and the estimate note live in ticket JSON and bill snapshots.
- **v1 behaviour is the requirement:**
  - The three feature specs above, and `main`'s tests, define what the merged features do.
  - `main`'s expected values carry over unchanged; only their setup changes, from SQLite to `freshDb()`/`seedLegacy`.
  - API shapes and page wording are `main`'s.
- **v2 removals stay removed:** no Python, no `@shop/invomax`, no import, no new `invomax` links, no Mark filled.
  - Helpers come from `@shop/domain` (`normalPlate`, `phoneDigits`, `GENERIC_CODES`).
  - Where `main`'s new code reads InvoMax's live tables (`im.im_invoices`), v2 reads `legacy_invoices`/`legacy_lines` for the current shop.
- **Wording left for phase 3:** pages still naming "InvoMax" (including the tax report's marked rows) keep `main`'s wording here. The wording pass is phase 3's, per `V2-HANDOFF.md`.
- **Per-shop values left for phase 3:**
  - The shop name in the tax report (`config.shopInfo.name`), the tax rate inside `taxableCents`, the $135 storage fee, and Oil Change's three lines stay as `main` has them.
  - Phase 3 turns them into shop settings. List each in `V2-HANDOFF.md`.
- **Data rules:** ISO dates stay `text`; money stays integer cents. No customer data in fixtures, logs or errors; test data is made up.
- **Checks:**
  - From `shop-web/`: `npx nx run-many -t lint typecheck test build` and `NX_DAEMON=false npx nx e2e pages-e2e`, with `TEST_DATABASE_URL` set (`tools/pg-local.sh`).
  - From the repo root, `git grep -n "node:sqlite\|@shop/invomax" -- ':!docs/superpowers'` prints nothing.
  - All of it must pass at the end of every task.
- **Commits:** conventional style, ending with the session's attribution lines.

## Review Focus

1. **Approve & print on one estimate twice at once:** exactly one bill and one invoice number. The other request gets today's AlreadyBilled answer, and a failure leaves it an estimate (estimates spec, Rules).
2. **Shop B's tax report:**
   - It never contains shop A's old bills, own bills or typed finals.
   - A possible-duplicate flag pairs bills of the same shop only.
3. **A technician never sees an estimate:** not in any ticket list, not by `GET /api/tickets/:id`, not on the board, not in suggestions. An admin of another shop can't open it by id either.
4. **Estimates in the purge:** a deleted estimate is purged after 14 days, like an unfinished ticket. An estimate left alone is never purged. A purge in shop A never touches shop B's estimates.
5. **Tax report dates:**
   - From after To, a half-typed year, or a non-date is a 400 and returns no rows.
   - A range across two months counts each bill once.
   - Bills dated on the From and To days are included.

---

### Task 1: Merge `main` and port its new server code to Postgres

**Files:**
- **Merge:** `origin/main` into the session branch. Resolve these conflicts as the trial merge on 2026-12-24 listed them:
  - `apps/api/src/billing/ownbills.ts`, `src/history/bills.ts`, `src/routes/bills.ts`, `src/routes/tickets.ts`, `src/store.ts`
  - `test/bills.spec.ts`, `test/contract.spec.ts`, `test/ownbills.spec.ts`
  - `apps/pages-e2e/src/lines.spec.ts`
  - `libs/api-client/src/gen/model/index.ts`, `libs/api-client/src/gen/shop.ts`: regenerate these with the repo's Orval command from the merged `openapi.yaml`; don't hand-merge them.
  - `web/admin.html`
- **Port to Postgres (they merge without conflict but are written for SQLite):**
  - `apps/api/src/history/taxreport.ts`, plus its route in `src/routes/bills.ts` (`GET /api/reports/tax`)
  - the estimates routes (`GET /api/estimates`, `GET /api/estimates/:id`) and `OwnBills.estimates()`/`estimate(id)`
  - `test/estimates.spec.ts`, `test/taxreport.spec.ts`
  - `apps/pages-e2e/src/taxreport.spec.ts` and the e2e seed they use
- **Unchanged by this task beyond the merge:** `apps/admin-app/**`, `libs/domain/**`, `web/admin.html` (apart from its conflicts). They have no storage.

**Interfaces:**
- Consumes (phase 2):
  - `shopRoute(role, handler)` with `ShopCtx = { q, shopId, user, onCommit }`
  - `TicketStore` methods take `q` first
  - `OwnBills`, `History`, `LinkStore` are async on `q`
  - `seedLegacy(db, shopId, invoices, opts?)`, `freshDb()`
- Produces:
  - `TicketStore.create(q, fields, status: 'waiting' | typeof ESTIMATE = 'waiting')`
  - `TicketStore.list(q, statuses?)`: with no statuses, it excludes `deleted` and `estimate`, as on `main`
  - `OwnBills.estimates(q)`, `OwnBills.estimate(q, id)`
  - `History.taxReport(q, from: string, to: string): Promise<TaxReport>` (`TaxReport`/`TaxBill` exactly as `main`'s `taxreport.ts` exports them; `taxReport` lives on `History` or as a function in `taxreport.ts` taking `q`, matching where `main` calls it)

- [ ] **Step 1: Merge**

  Run `git fetch origin main && git merge origin/main`, then resolve each conflict.
  - **Rule:** take v2's side for structure (async on `q`, `shopRoute`, no `ownBilling` gate, since own billing is always on) and `main`'s side for behaviour (statuses, fields, snapshot keys, wording).
  - If `main` changed a function that v2 ported, port `main`'s new lines into v2's version.

- [ ] **Step 2: Port `main`'s new SQLite code and tests**

  - **`taxreport.ts`:**
    - It reads `legacy_invoices` (with `gone_at = ''`), `invoice_finals` and tickets through `q`.
    - `normalPlate` comes from `@shop/domain`.
    - The InvoMax/typed exclusion is `NOT EXISTS (SELECT 1 FROM legacy_invoices i WHERE i.invoice_no = f.invoice_no AND i.gone_at = '')`, which RLS keeps within the shop.
  - **Estimate code:** `store.ts`, `ownbills.ts` and `routes/tickets.ts` take `q`. "Approve & print" on an estimate takes the per-shop counter lock and `FOR UPDATE` on the ticket row, as phase 2's approve does.
  - **Specs:** port `estimates.spec.ts` and `taxreport.spec.ts` to `makeServer`/`freshDb`/`seedLegacy`, keeping every expected value.

- [ ] **Step 3: Run the merged specs and see them pass**

  Run: `npx nx test api -- estimates.spec taxreport.spec bills.spec ownbills.spec tickets.spec contract.spec`
  Expected: PASS. Before Step 2 they fail to compile, because `node:sqlite` and `@shop/invomax` are gone.

- [ ] **Step 4: Full check, the grep, and e2e**

  Expected: all green, and the grep prints nothing. The isolation suite (`isolation.spec.ts`) reads `openapi.yaml`, so the new operations join it automatically.
  - If it throws on an unknown path parameter, add B's value for it in the suite's table. Don't skip the route.
  - Add B's customer address as a marker (a made-up street) and one B estimate to its setup.

- [ ] **Step 5: Commit**

  It is the merge commit, plus a follow-up commit if the port is cleaner separate:
  - `merge(v2): bring v1's December features from main`
  - `refactor(v2): estimates and the tax report on Postgres`

### Task 2: Cross-shop and concurrency tests for the merged features, and docs

**Files:**
- **Tests:**
  - `apps/api/test/estimates.spec.ts`
  - `test/taxreport.spec.ts`
  - `test/delete.spec.ts` (purge)
  - `test/isolation.spec.ts` (only if Task 1 left a gap)
- **Docs:**
  - `docs/superpowers/V2-HANDOFF.md`: a section "Merged forward from v1", listing the 19 commits by feature and the phase-3 per-shop items named in Global Constraints.
  - `shop-web/README.md`: only if the merge changed how to run anything.

**Interfaces:**
- Consumes: Task 1's interfaces.
- Produces: nothing new.

- [ ] **Step 1: Write the Review Focus tests**

  - `test('approving one estimate twice at once makes one bill and one invoice number')`: two `withShop` approves race. Expect one bill, the other `AlreadyBilled`, and the counter moved by one.
  - `test('an estimate approve that fails leaves it an estimate and uses no number')`: make the approve throw after the bill insert (as phase 2's ownbills tests do), then check the status is `estimate` and the counter is unchanged.
  - `test("shop B's tax report has none of shop A's bills and flags duplicates within the shop only")`:
    - Shop A has one old bill, one own bill and one typed final in range.
    - Shop B has an own bill whose plate equals A's old bill's plate, dated within 7 days.
    - B's report lists only B's bill, with `maybe_same` empty.
  - `test('a technician and another shop never see an estimate')`:
    - `GET /api/tickets`, `GET /api/tickets/:id` as A's technician, and `GET /api/estimates/:id` as B's admin, all with A's estimate id.
    - The list excludes it, and the others answer 404 or 403.
  - `test('a deleted estimate is purged after 14 days; a live one never; per shop')`: use the purge clock as `delete.spec` does.
  - `test('tax report dates: from after to, half years and non-dates are 400; edge days are included; two months count each bill once')`.

- [ ] **Step 2: Run them**

  Expected:
  - Each passes, or fails in a way that shows a real gap. Fix the code for a real gap, never the test's expected value.
  - Note any test that passed on its first run in the report. That's fine: these pin behaviour.

- [ ] **Step 3: Write the docs.**

- [ ] **Step 4: Full check, the grep, and e2e**

  Expected: all green.

- [ ] **Step 5: Commit**

  `test(v2): estimates and tax report across shops and under races; docs`
