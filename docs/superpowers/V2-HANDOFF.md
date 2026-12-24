# Myopic v2: handoff after phase 2 (Postgres with shops and row-level security)

Branch `claude/friendly-johnson-lfr2ev`; v1's December features are merged forward (below). Spec: `specs/2026-12-09-hosted-multi-shop-design.md`; plans: `plans/2026-12-09-v2-phase1-strip-to-cloud-core.md` and `plans/2026-12-10-v2-phase2-postgres-shops-rls.md`. `HANDOFF.md` next to this file is v1's and is unchanged. Next is phase 3 (per-shop settings, catalog, and tax and supplies rules).

## What phase 2 changed, by commit

1. **c9ae689 and a992c3d, the Postgres foundation.** `libs/pg` (`@shop/pg`): `Db` (a `pg` pool; `withShop(id, fn)` runs `fn` in one transaction that first sets the transaction-local `app.shop_id`; `platform(fn)` sets none), the migrations (`libs/pg/src/migrations.ts`, recorded by name in `schema_migrations`) and `migrate(ownerUrl, appRole)`. Every table with `shop_id` has row-level security enabled and forced, with the policy `shop_id = NULLIF(current_setting('app.shop_id', true), '')::int` (no shop set: no rows). `shops` is the platform table. `sessions` has `shop_id` and is walled too (migration 004, after the final review): with no shop set its rows can be read and deleted (a request finds its shop from its token; logout), never written; in a shop only that shop's rows are seen, deleted or written. The app connects as `myopic_app` (owns nothing, not `BYPASSRLS`). `libs/pg-testing` (`@shop/pg-testing`): `prepareTemplate` (the api Jest globalSetup), `freshDb()` (one database per test file, as the app role) and `seedLegacy`. `tools/pg-local.sh` starts a scratch cluster; CI has a `postgres:16` service. A `COMMIT` that Postgres answered with `ROLLBACK` is a failure, not a success.
2. **8ddcf6f, accounts and sessions; one transaction per request.** `shopRoute(role, handler)` (`apps/api/src/http/shop-route.ts`) runs a route's work in one `withShop` transaction for the session's shop and sends the reply only after `COMMIT`. A shop id comes only from the session, or from the sign-in shop in config; never from the URL or body. User ids come from the per-shop `shop_counters.next_user`. The same name may exist in two shops. `admin <name> [--shop <slug>]`.
3. **24d2b7e, 1097d76, debc310, tickets.** `tickets` (`data` jsonb, `status` and `updated` as columns) with per-shop numbers from `shop_counters.next_ticket`, so numbers never repeat and the "newest ticket waits" purge rule is gone. Saves check the version under a row lock. Ticket text with NUL or an unpaired surrogate (jsonb can't hold them) is refused with a 400. The purge runs for every active shop.
4. **7e6d5d2, own bills and v1 links.** `invoice_finals`, `invoice_unlinked`, `own_bill_revisions`, `own_bill_counter` (one row per shop) and `own_bill_deletions`, which migration 002 gives a `seq` so two deletions in one second keep their order.
5. **8680bf8, Bill history, old bills, job mapping, suggestions.** Old bills are `legacy_invoices`, `legacy_lines` and `legacy_imports`; `invomax.db`, `imdb.ts`, the TEMP tables and both phase-1 seed copies are gone. The job index cache is keyed by shop. `job_map` rule ids are per shop, assigned by the app (`max(id) + 1`, a replaced rule keeps its id), as SQLite numbered them.
6. **80957ce, Postgres only, isolation suite, docs.** `src/db.ts`, `test/sqlite.spec.ts` and `config.db` / `config.invomaxDb` are gone; no SQLite code is left. Migration 003 lets the app role read `schema_migrations`, and the server refuses to start while a migration is missing, naming them and saying to run `node shop-web/apps/api/dist/main.js migrate` (which reads `DATABASE_OWNER_URL`). With no row for `MYOPIC_SHOP` the server starts, and the sign-in pages say "This shop isn't set up yet." `apps/api/test/isolation.spec.ts` reads every operation from `openapi.yaml`, calls each as shop A's admin and technician with shop B's ids, numbers, phone, plate and keys, and checks that no reply shows B's made-up marker values and that B's rows (a `withShop(B)` snapshot of every shop table, plus B's sessions) don't change.

7. **The final-review fixes.** Migration 004 walls `sessions` (above); the expired-session prune runs in its own no-shop transaction on each login, not in the login's shop transaction. The job index keys its rules on an `md5` of the shop's `job_map` rows read in the request's transaction (no per-process counter), so every process sees a same-second replace and an uncommitted write is never cached as committed. `ShopCtx.onCommit(fn)` runs `fn` after `COMMIT`, before the reply; the create-token memo uses it. `migrate` runs before the config is read (it needs only `DATABASE_OWNER_URL`). A dropped idle database connection is logged as `error database connection <Class> <code>`. `rls.spec` also pins the app role's exact grants and checks that `public` has no owner-run views and no SECURITY DEFINER functions; the isolation suite also searches B's amounts (dollars and cents) and next invoice number, and fails if either of A's identities was signed out or never answered.

## Merged forward from v1

`953ab82` is a real merge of `origin/main` (`9c24b0d..0e43b64`, 19 commits) into v2, with v1's new server code ported to Postgres in the same commit; later commits on this branch add the cross-shop and race tests below. Plan: `plans/2026-12-24-v2-catch-up-v1-december.md`; specs: `specs/2026-12-21-{estimates,one-page-deposits,tax-report-address}-design.md`. No migration was needed: estimates are tickets, and the address and the estimate note live in ticket JSON and bill snapshots.

**The 19 commits, by feature:**

- **One-page bills, deposits on new tickets and bill fixes, the $135 storage fee:** `834edf8`, `8e3ba62` (handoff).
- **Monthly Tax Gross Income report and the customer's address:** `6ec2292` (spec), `4f7718c`, `3b5f7bd` (e2e), `194eb03` (handoff), `197a84a` (prints the totals only). v2: `apps/api/src/history/taxreport.ts`, `GET /api/reports/tax` in `shopRoute('admin')`, reading `legacy_invoices` (not `im_invoices`), `invoice_finals` and the filled tickets, all scoped by RLS.
- **Estimates:** `6db5a0e`, `cfe7fa6` (spec), `d045111` (plan), `e74ce9b` (API, printout, page, the note on bills), `e655054` (+ Estimate on the desk; Customer approved bills one), `cd560aa` (handoff), `0ed3e08` (the form opens at once; Saved estimates), `a69959f` (handoff). v2: a ticket with status `estimate`, numbered `E-<id>`; Approve & print is the same `OwnBills.approve` (the shop's `own_bill_counter` row locked first, then `FOR UPDATE` on the ticket), so two presses at once make one bill and the other gets 409 with its number; a failure rolls the whole shop transaction back and leaves it an estimate. A deleted estimate is purged after 14 days like an unfinished ticket (`PURGED_FROM`); a live one never is.
- **The desk:** `9cd6f8d` (Oil Change adds its three lines; ticket text boxes type in capitals; Job mapping out of the menu, `/jobs` still served), `0e43b64` (handoff).
- **v1 handoff notes only:** `ffc3858`, `1278955`.

**v1 checks retired because own billing is always on in v2** (the `ownBilling` gate was removed in phase 1):

- `estimates.spec` "own billing off: no estimates at all" was deleted, and its `/api/needs-bill` line dropped (that route was removed in phase 1).
- `contract.spec` lost main's `ownBilling` and `importWait` lines; "Own billing (404 while off)." left the two estimate descriptions in `openapi.yaml`.
- e2e `theme.spec` "desk board at 375px": main expected 2 header rows without Estimate. In v2 Estimate always shows, so the phone header is now **3 rows**: `New ticket`, `Estimate`, `Bill history`, `Monthly Tax Gross Income`, `Menu`. This is the one main expected value changed, and only because of the gate.
- v2's e2e "board shows Bill history and Job mapping links" now checks Estimate, Bill history, the tax button and Saved estimates, and that `#linkJobs` is gone.

**Found by the cross-shop tests:** the report's day check built the date with `new Date(y, m, d)`, which reads years 0-99 as 1900-1999, so `from=0000-01-01` passed and Postgres (no year 0) failed the query with a 500. A date input also sends a half-typed year as it is (`0202-10-15`), which asked for every bill since then. `day()` in `apps/api/src/routes/bills.ts` now uses `setFullYear` and needs year 1000 or later; the Bill history search shares it.

**Per-shop values left as v1 has them, for phase 3 to make shop settings:**

- **The shop name on the tax report:** `GET /api/reports/tax` returns `config.shopInfo.name`, one per server process.
- **The 6% tax rate:** the default of `taxableCents` (`libs/domain/src/bill.ts`) and the `0.06::float8` given to our bills and typed finals in `taxreport.ts` (old bills carry their own `tax_rate`). `billAmounts`' rate and supplies rule are phase 3's anyway.
- **The $135 storage fee:** `STORAGE_NOTICE` in `apps/admin-app/src/print/billText.ts`, printed on every bill.
- **Oil Change's three lines:** `OIL_CHANGE` in `web/admin.html` (OIL CHANGE with its labor blank, OIL FILTER $19.99, 5 x FULLY SYNTHETIC OIL $12.99), the owner's prices.
- **What still names InvoMax:** no page text does (e2e `wording.spec` checks it; the tax report's `*` rows say "Billed in the old system"), but code still does: `BillDetail`'s `InvoMaxBill`, the `invomax` source value and `im` keys, and comments in `admin.html`, `TaxReport.tsx`, `JobMapping.tsx` and `billText.ts`. All kept as `main` has them; the wording pass is phase 3's, with the phase 3 wording list below.
- **The 375px header is now 3 rows** (above). Phase 3's header work should decide whether that stays.

## The single sign-in shop, until phase 4

- **The sign-in pages, `/setup` and the `admin` command serve one shop:** `MYOPIC_SHOP` (a slug, default `shop-1`). A session records its shop, and every request after sign-in takes its shop from the session. One server process therefore signs in to one shop. E2E runs several servers on one database, each with its own `MYOPIC_SHOP`.
- **Sign-in lockouts stay in memory, keyed by name only** (not by shop), as the plan decided. One shop's failed sign-ins can lock the same name at another shop served by the same process, until that process restarts. Phase 4 replaces passwords and PINs with Google sign-in and rate limits in the database.
- **Shops are added by hand** (`INSERT INTO shops` as the owner; `shop-web/README.md` shows it) until the owner console (phase 6). The setup code (`setup_code.txt`) is one file per server, for its sign-in shop.

## What phase 3 must know

- **Settings and the catalog are still files, one per server process, shared by every shop it serves:** `shop-settings.json` (`shop` for the bill header, `technicianNames`), `parts.csv` (the catalog, price suggestions' catalog price, job-map job codes) and `vehicles.json`. Phase 3 moves them into per-shop tables. `Config` still carries `shopInfo`, `technicianNames` and `catalog`; `OwnBills` takes the config for the bill header and `JobIndex` takes `config.catalog`.
- **A new shop table** needs `shop_id` first in its primary and unique keys, `walled(...)` (RLS enabled and forced, grants to the app role) and a place in `SHOP_TABLES`. `apps/api/test/rls.spec.ts` fails until it has a sample row there and its grants are in `PLANNED`, and the isolation suite snapshots every table in `SHOP_TABLES`.
- **A new route** is called by the isolation suite as soon as it is in `openapi.yaml`. A new kind of path parameter fails the suite until `pathValues` in `isolation.spec.ts` gives shop B's values for it; a new query parameter that names a customer or a bill belongs in its `QUERY` list.
- **Migrations are append-only:** add one to `MIGRATIONS`, never edit a shipped one. Run `migrate` (as the owner) before starting a server on the new code.

## What phase 7 (loading shop 1) must know

- **Load shop 1's `tickets.db` and `invomax.db` into Postgres** under shop 1's `shop_id`. Ticket ids stay as they are (they are printed and linked). Then set `shop_counters.next_ticket` past the highest ticket id and `next_user` past the highest user id, and `own_bill_counter.next_no` to tickets.db's next number, so nothing is numbered twice.
- **`job_map.id` is assigned by the app (`max + 1` per shop)** while the column is still `GENERATED BY DEFAULT AS IDENTITY`. A load must set every id explicitly (from tickets.db) and must not rely on the column default: the identity sequence is never advanced by the app, so a default id would collide with the app's numbering.
- **`own_bill_deletions.seq` is `GENERATED ALWAYS`:** insert the deletions in tickets.db's rowid order so `seq` keeps their order.
- **jsonb can't hold NUL or unpaired surrogates**, which SQLite stored. The loader must find such tickets and decide what to do with them (the API now refuses them with a 400).
- **Old bills:** `legacy_invoices.plate_norm` and `phone` are derived columns; fill them as `seedLegacy` does (`@shop/pg-testing`, `libs/pg-testing/src/legacy.ts`), and check the file has v1's `plate_norm` column before trusting it (see phase 1's note below). Sessions are not loaded: everyone signs in again.

## Left open from phase 2's reviews (minor)

- Bill history's count and page are two statements in one READ COMMITTED transaction, so a commit between them can make `total` disagree with the rows for that request.
- The job index cache is unbounded per shop, and two cold requests for one shop both build it.
- The own-password re-sign-in skips the client lockout. A session made that way (`sessionFor`) doesn't prune expired sessions; logins do.
- A test database leaks if `makeServer` throws after `freshDb()`; `prepareTemplate` doesn't update an existing `myopic_app` role.
- An `onCommit` callback that throws leaves the held reply unsent, so the request hangs. Today's only callback can't throw; wrap callbacks in try/catch and log them before phase 3 adds more.
- The expired-session prune in `login` is unguarded, so a lock or connection error there fails the sign-in. Wrap it in try/catch and log it in phase 4. It still covers all shops in one no-shop transaction.
- `isolation.spec`'s bare 4-digit cent markers could flag a 4-digit run in shop A's replies as a leak. Tighten them if that ever happens.
- `rls.spec` checks table grants but not schema-level `CREATE` for the app role or PUBLIC. Add that check when hosting is hardened (phase 5).
- Parallel test runs against one Postgres server drop each other's `myopic_template`; a per-run template name would fix it.
- The ticket create-token, the job index and sign-in lockouts are per process. Revisit all three before running more than one app instance (phase 5).
- `OwnBills.estimates()` reads the open estimates twice (`tickets.list`, then raw jsonb). A row billed in between is just skipped; one query could feed both.
- `day()` refuses years before 1000, while the tax report page allows 1990-2099; the server only blocks absurd years.

## What phase 1 removed, by commit

1. **331d086, Python, PC scripts, parity guard.** All `*.py`, `tests/`, `requirements.txt`, `report_template.docx`, six `.bat` files, `PARITY`, the parity guard, `run-shop.cmd`, `switch-check.mjs`. CI is one Linux job. The config root marker is now `web/admin.html`, and `loadConfig(env, start)` takes an optional start folder. Tests deleted: `interop-accounts.spec.ts` and `interop-store.spec.ts` (they compared against Python). `test/py.ts` became `test/tmp.ts`.
2. **047637e, InvoMax import, backups, nightly, upkeep.** Deleted `invomax/import.ts`, `backup.ts`, `nightly.ts`, `routes/upkeep.ts`, the upkeep routes and schemas in `openapi.yaml`, the admin page's upkeep footer and "Send to billing" path. Own billing is always on (no `ownBilling` setting). The CLI keeps only `admin <name>`. Old `shop-settings.json` keys (`invomaxDir`, `backupTargets`, `ownBilling`) are ignored silently. Tests deleted: `backup.spec`, `nightly.spec`, `upkeep.spec`, `invomax-import.spec`, the upkeep cases in `bills.spec`, `config.spec` and `ownbills.spec`, and e2e `upkeep.spec` (12 tests), all of removed behaviour.
3. **68431f3, InvoMax linking and Needs bill.** Removed `GET /api/needs-bill` and `POST /api/invoices/:key/{link,unlink,none,final}`, the `LinkStore` writers, and the admin app's Needs bill, link and typed-final UI. Existing v1 links (tables `invoice_finals`, `invoice_unlinked`) are kept and still shown on Bill history. `LinkStore` keeps only `invomaxLinked()` and `invomaxMarker()`. Tests deleted: the auto-link, link/unlink/typed-final, version-check and speed cases in `links.spec`, the matching cases in `bills.spec` and `ownbills.spec`, and the admin-app `NeedsBill` tests.
4. **4d74e88, `@shop/invomax` retired.** `libs/invomax` (Btrieve and record decoding) is deleted. `normalPlate`, `phoneDigits` and `GENERIC_CODES` moved to `@shop/domain` (`libs/domain/src/legacy.ts`). `apps/api/src/legacy/imdb.ts` holds the read-only old-bills database code. Tests deleted: the btrieve, records, real-files and `parseVehicle` specs, and the `openImDb` migration test in `links.spec`.

## What phase 1 left for phase 2 and later

Phase 2 settled the items marked *(done)*: they are kept as a record.

- *(done: old bills are in `legacy_*` tables now)* **`invomax.db` is read-only now.** `openImDb(path)` opens it read-only and throws if the file is missing; with no file the server uses `emptyImDb()`, an in-memory, query-only copy of the schema, and `History` makes empty TEMP tables. The server only sees a file that existed at start. v1's schema migrations are gone: shop 1's real file got them on every v1 start, but the phase 7 migration tool must check that the `plate_norm` column exists before trusting it.
- *(done: `@shop/pg-testing`'s `seedLegacy` is the only copy)* **Two copies of the old-bills seed helper** exist: `apps/api/test/legacy-seed.ts` and `apps/pages-e2e/src/legacy-seed.ts`. Lint forbids importing across projects, so nothing keeps them in step. Phase 2 replaces both. The seed stores `plate` as given, while v1's import stored `normalPlate(plate)`.
- **Final-review fixes, done in the last commit.** (1) A new shop's first proposed invoice number is `max(highest + 1, 1000000)`, so it passes the 7-digit check (`OWN_NO`, admin.html's `numYes`) instead of "1". (2) The desk's "Mark filled" button and handler are gone: linking and typed finals are removed and the server refuses filled -> approved, so it left a ticket billless forever. A v1 `approved` ticket still offers "Approve & print", which bills it. The server's move-to-filled route is unchanged; the phase 3 data model decides that. `web/tech.html` and shopwin flows were not touched.
- **Phase 3 wording list** (v1 text still on the pages): "Billed on the shop PC." (`admin.html` ~873), the `OFFLINE` text (`admin.html` ~339), three error texts in `tech.html` (~313, 367, 418), the "Sent to billing" banner, and the "shop PC" text in the technician-edit note. Also "shop PC" in the stale-ticket and prices-changed messages in `admin.html`.
- **Phase 7: WAL files.** A read-only open of the WAL-mode `invomax.db` leaves `-shm` and `-wal` files beside it. That matters on a read-only data volume.
- **Phase 7: a `tickets.db` migrated without its `invomax.db`** shows 'invomax' links with no bill side.
- *(done: `legacy_invoices` and `legacy_lines`)* **`history/bills.ts` uses unqualified `im_` table names** (`im_invoices`, `im_lines`) so either the attached file or the TEMP tables answer. tickets.db has no tables with those names; keep it that way.
- *(done: `Config` has no `db` now)* **`Config` still names the tickets database `db`**, not `ticketsDb`.
- **E2E in this container** needs a temporary, untracked Playwright config with `launchOptions.executablePath` set to the local Chromium (under `/opt/pw-browsers`) and `trace: 'off'`, because the container's Chromium build does not match Playwright's. CI installs its own browser. Delete the config before committing. E2E also needs `TEST_DATABASE_URL`: its global setup makes a fresh database with the run's shops, seeds the main shop's old bills, and starts the built server with `DATABASE_URL`.
- Checks were run on Node 22 here; CI pins Node 26.
- Historical docs (`HANDOFF.md`, older plans and specs) still describe `@shop/invomax`, Python and the shop PC. They are records, not edited.
