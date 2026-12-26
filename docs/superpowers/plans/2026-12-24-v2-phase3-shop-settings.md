# Myopic v2 phase 3: per-shop settings, catalog, tax and supplies rules, shop-aware pages — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything one server process now reads from files and constants for "the shop" becomes a setting of each shop, in Postgres and behind RLS: the bill header and logo, the technician names, the tax and supplies rule, the storage notice, Oil Change's lines, the first invoice number and the parts catalog. Then the pages say which shop they're in, and the last v1 wording goes.

**Architecture:** Migration `005_shop_settings` adds `shop_settings`, `shop_logos` and `parts_catalog` (shop tables: `shop_id` first, `walled`) and `invoice_finals.taxable`. The rule is a pure `TaxRule` in `@shop/domain`, used by `billAmounts` and frozen in every bill snapshot. Stores take `q` first, like every phase 2 store. The owner sets a shop up with a new CLI command, `shop-setup`, which reads files in v1's formats. A shop's admin edits everything except the rule and the first number on a new **Shop settings** page in the React app. `Config` loses `shopInfo`, `technicianNames` and `catalog`; `shop-settings.json`, `parts.csv` and `logo.*` are no longer read by the server.

**Tech Stack:** TypeScript, Express 5, `pg`, Nx, OpenAPI + Orval, React 19, Jest, Vitest, Playwright, Postgres 16.

**Spec:** `docs/superpowers/specs/2026-12-09-hosted-multi-shop-design.md`: §3 (`shop_settings`, the tax and supplies rule, `parts_catalog`), §4 (isolation), §11 step 3, and "Left to the builder" (wording). Read `docs/superpowers/V2-HANDOFF.md`, sections "What phase 3 must know" and "Per-shop values left as v1 has them", first.

## Global Constraints

- Work on `claude/friendly-johnson-lfr2ev` (based on `v2` at `18c7933`). Never touch `main`.
- Migrations are append-only: add `005_shop_settings` to `MIGRATIONS` (`libs/pg/src/migrations.ts`) and never edit 001–004.
- Every new shop table has `shop_id` first in its primary key, `walled(...)`, a place in `SHOP_TABLES`, a sample row and grants in `apps/api/test/rls.spec.ts`, and shop B marker values in `apps/api/test/isolation.spec.ts`.
- The shop id comes from the session only (`shopRoute`'s `ctx.q`), or from `--shop <slug>` in the CLI; never from a URL or a body.
- Money is integer cents in the database and in snapshots. Catalog prices stay dollars in the API (as `/api/catalog` returns them today). Dates are text.
- **Shop 1 keeps exactly today's rule:** `SHOP1_RULE = { taxRateBp: 600, taxLabor: false, taxSupplies: true, suppliesBp: 500, suppliesCapCents: 2000 }`. Every amount `billAmounts` gives today must be unchanged under `SHOP1_RULE`.
- **Snapshots freeze what a bill printed.** A new snapshot carries `rule` and `shop.notice`. A snapshot without them (made before phase 3) means `SHOP1_RULE` and `V1_NOTICE`, so no reprint ever changes. A fix (a new revision) keeps revision 1's header, notice and rule, as it already keeps the header.
- `V1_NOTICE = 'DAILY STORAGE 24HRS AFTER JOB DONE $135.00. BY SIGNING I WILL NOT DISPUTE THE CHARGES.'` (today's `STORAGE_NOTICE`).
- Shop 1's Oil Change lines, for its setup file and the e2e seed: `[{kind:'labor',desc:'OIL CHANGE',qty:1,price:null,labor:null},{kind:'part',desc:'OIL FILTER',qty:1,price:19.99,labor:null},{kind:'part',desc:'FULLY SYNTHETIC OIL',qty:5,price:12.99,labor:null}]`.
- A new shop's defaults are neutral: blank header, no technician names, `billNotice: ''` (no notice printed), `oilChange: []` (no Oil Change button), `firstInvoiceNo: 1000000`, and `SHOP1_RULE` until the owner sets one. A shop with no `shop_settings` row reads as these defaults.
- Only the owner sets the rule and the first invoice number (CLI `shop-setup` now, the console in phase 6). A shop's admin sees them read-only.
- Page wording follows the existing rules: "Technician", capitals as the pages use them, and no "InvoMax" on any page (shop 1's old bills are "Old bills"; the tax report's `*` rows say "Billed in the old system"). Code identifiers and the stored `'invomax'` source value stay.
- No customer data in fixtures, logs or errors. Shop names and addresses in tests are made up.
- Full check before each task's commit, from `shop-web/`:
  - `NX_DAEMON=false npx nx run-many -t lint typecheck test build`.
  - e2e, using the temporary local-Chromium Playwright config that V2-HANDOFF describes, deleted afterwards.
  - `git grep -n "node:sqlite\|@shop/invomax" -- ':!docs/superpowers'` prints nothing.
  - Local Postgres: `bash tools/pg-local.sh`, then eval its `export TEST_DATABASE_URL=…`.
- Commits end with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01T8Yrfh5ccPAh6xuiPmV4uo
  ```

## Review Focus

1. **A shop with no `shop_settings` row** (every shop until the owner runs `shop-setup`). `GET /api/settings` gives the defaults, the desk works, and Approve & print makes a bill under `SHOP1_RULE` with a blank header, never a 500. Task 2 adds the test.
2. **The rule changes after a bill was made.** Reprinting the bill, fixing it (a new revision) and the tax report all keep the rule the bill was made with. Task 2 adds the test.
3. **A bad catalog upload:** a missing column, a non-number or negative price, a short row, 5001 rows, a body over 1 MB, a BOM, CRLF. It gets a 400 naming the first bad row, and the old catalog is untouched (the replace is all-or-nothing). Task 3 adds the test.
4. **Two admins saving Shop settings at once.** The second save gets 409 with the current settings; nothing is lost silently. Task 4 adds the test.
5. **A hostile or oversized logo:** an SVG with script, a wrong type, or over 256 KiB. The SVG never runs (the existing no-script CSP); a wrong type is 400; an oversized one is 413. Shop A's `/shop-logo` never serves shop B's logo. Task 4 adds the tests.

---

### Task 1: The tax and supplies rule in `@shop/domain`

**Files:**
- Modify: `shop-web/libs/domain/src/bill.ts`, `shop-web/libs/domain/src/index.ts`
- Test: `shop-web/libs/domain/src/bill.spec.ts`

**Interfaces:**
- Produces:
  - `type TaxRule = { taxRateBp: number; taxLabor: boolean; taxSupplies: boolean; suppliesBp: number; suppliesCapCents: number | null }`. Rates are in basis points (600 = 6%). `suppliesBp: 0` means no supplies charge. `suppliesCapCents: null` means no cap.
  - `SHOP1_RULE: TaxRule` (the values are in Global Constraints).
  - `billAmounts(t, rule: TaxRule = SHOP1_RULE): BillAmounts`.
  - `taxedCents(a: { parts: number; labor: number; supplies: number }, rule: TaxRule): number`.
  - `checkRule(x: unknown): TaxRule | string`: the rule, or what is wrong with it. Limits: `taxRateBp` and `suppliesBp` are integers from 0 to 2500; `suppliesCapCents` is null or an integer from 0 to 100000; the two flags are booleans; no other keys.
  - `taxableCents` stays as it is (old bills and v1-era rows still use it).

- [ ] **Step 1: Write the failing tests** in `bill.spec.ts`:
  - `'SHOP1_RULE gives every amount billAmounts gave before'`: every existing `billAmounts` case, called again with `SHOP1_RULE`, gives the same object.
  - `'labor taxed'`: rule `{...SHOP1_RULE, taxLabor: true}` on parts 100.00 and labor 50.00 gives supplies 750, tax `round((10000+5000+750)*0.06)` = 945, total 16695.
  - `'supplies untaxed'`: `taxSupplies: false` on parts 100.00 gives tax 600.
  - `'no supplies charge'`: `suppliesBp: 0` gives supplies 0.
  - `'no cap'`: `suppliesCapCents: null` on parts 1000.00 gives supplies 5000.
  - `'half-up at the cent'`: `taxRateBp: 825` on parts 0.06 with supplies 0 gives tax 0, and parts 0.07 gives tax 1.
  - `'rate 0'` gives tax 0.
  - `taxedCents` cases matching the four flag combinations.
  - `checkRule` refuses 2501, -1, 1.5, a string, a missing key and an extra key, each with a message naming the key.
- [ ] **Step 2: Run** `cd shop-web && NX_DAEMON=false npx nx test domain`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Supplies = half-up of `(parts + labor) × suppliesBp / 10000`, capped. Tax = half-up of `taxedCents × taxRateBp / 10000`. Use bigint, as today: `(x × bp + 5000n) / 10000n`. Under `SHOP1_RULE` this is the same arithmetic as today's `(x × 5 + 50) / 100`. Update the doc comment (it says "No tax-free option").
- [ ] **Step 4: Run** `NX_DAEMON=false npx nx test domain`, then `NX_DAEMON=false npx nx run-many -t test typecheck`. Expected: PASS, and nothing that calls `billAmounts` without a rule changes.
- [ ] **Step 5: Commit** `feat(v2): per-shop tax and supplies rule in the domain`.

### Task 2: Shop settings in Postgres, used by bills, technicians and the tax report

**Files:**
- Modify: `shop-web/libs/pg/src/migrations.ts` (add `005_shop_settings`).
- Create: `shop-web/apps/api/src/settings/store.ts`, `shop-web/apps/api/src/settings/check.ts`.
- Modify:
  - `apps/api/src/config.ts`: drop `shopInfo`, `technicianNames` and `settings()`; keep `catalog` for Task 3.
  - `apps/api/src/billing/ownbills.ts`: header, notice, rule, `taxable`, first number.
  - `apps/api/src/routes/tickets.ts`, `routes/ownbills.ts`, `routes/users.ts`: `technicianChoices` reads the settings.
  - `apps/api/src/history/taxreport.ts`, `routes/bills.ts`: shop name and `taxable`.
  - `apps/api/src/routes/app.ts`: `/shop-logo` reads `shop_logos`.
  - `apps/api/src/server.ts`, `apps/api/src/cli.ts`: `shop-setup`.
  - `apps/pages-e2e/src/global-setup.ts`: seed settings through `shop-setup`, not `shop-settings.json`.
- Test: `apps/api/test/settings.spec.ts` (new), plus updates to `rls.spec.ts`, `isolation.spec.ts`, `ownbills.spec.ts`, `taxreport.spec.ts` and `config.spec.ts`.

**Interfaces:**
- Consumes: Task 1's `TaxRule`, `SHOP1_RULE`, `billAmounts(t, rule)`, `taxedCents`, `checkRule`.
- Produces:
  - Migration 005:
    - `shop_settings(shop_id PK REFERENCES shops, name, address text[], phone, hours, technician_names text[], bill_notice text, oil_change jsonb, first_invoice_no int CHECK (first_invoice_no BETWEEN 1000000 AND 9999999), tax_rate_bp, tax_labor, tax_supplies, supplies_bp, supplies_cap int NULL, version int, updated text)`. Defaults as in Global Constraints. Each rule column has a `CHECK` with `checkRule`'s limits.
    - `shop_logos(shop_id PK, type text CHECK (type IN ('image/png','image/jpeg','image/svg+xml')), bytes bytea CHECK (octet_length(bytes) <= 262144), updated text)`.
    - `parts_catalog(shop_id, code text, description text, aliases text, sided boolean, part_price int, labor_price int, PRIMARY KEY (shop_id, code))`. Task 3 fills it; it is created here so 005 is one migration.
    - `ALTER TABLE invoice_finals ADD COLUMN taxable integer`.
    - All three new tables are added to `SHOP_TABLES` and walled.
  - `settings/store.ts`:
    - `type ShopHeader = { name: string; address: string[]; phone: string; hours: string }`.
    - `type OilLine = { kind: 'labor' | 'part'; desc: string; qty: number; price: number | null; labor: number | null }` (dollars).
    - `type ShopSettings = ShopHeader & { technicianNames: string[]; billNotice: string; oilChange: OilLine[]; firstInvoiceNo: number; rule: TaxRule; version: number }`.
    - `DEFAULT_SETTINGS: ShopSettings`.
    - `type SettingsEdit = Omit<ShopSettings, 'firstInvoiceNo' | 'rule' | 'version'> & { version: number }`.
    - `class SettingsStore`:
      - `get(q): Promise<ShopSettings>`: the defaults when the shop has no row.
      - `put(q, e: SettingsEdit, at: string): Promise<ShopSettings>`: an upsert. It throws `Conflict` (409) when `e.version` isn't the stored version; a missing row counts as version 0.
      - `setOwnerFields(q, f: Partial<{ rule: TaxRule; firstInvoiceNo: number }> & Partial<Omit<SettingsEdit, 'version'>>, at): Promise<ShopSettings>`: CLI only.
      - `logo(q): Promise<{ type: string; bytes: Buffer } | null>`.
      - `setLogo(q, l: { type: string; bytes: Buffer } | null, at): Promise<void>`.
  - `settings/check.ts`: `checkEdit(x: unknown): SettingsEdit`, which throws `BadInput` naming the field. Limits:
    - Header strings: as `config.ts` has them today (80 characters, one line, up to 5 address lines).
    - `technicianNames`: up to 50 names, each 1–40 characters, case-insensitive duplicates dropped (first spelling wins), as `config.ts` does today.
    - `billNotice`: up to 300 characters, one line.
    - `oilChange`: up to 10 lines. Each has `desc` of 1–60 characters, `qty` an integer from 1 to 999, and `price` and `labor` null or 0–99999.99 with at most 2 decimals.
  - `BillSnapshot` gains `rule?: TaxRule`, and `shop` becomes `ShopHeader & { notice?: string }`. `Config['shopInfo']` is gone.
  - On approve and on a fix:
    - `invoice_finals.taxable = taxedCents(amounts, rule)`.
    - Approve uses the shop's current rule and freezes it in revision 1.
    - A fix uses revision 1's `rule`, or `SHOP1_RULE` when it has none.
  - The first number proposed is `max(highest + 1, settings.firstInvoiceNo)`, replacing the constant 1000000.
  - The tax report:
    - Returns `shop: settings.name`.
    - For our bills with `taxable` set, uses it as-is.
    - For rows without it (v1-era bills and typed finals), uses `taxableCents(r, 0.06)` as today.
  - CLI: `node shop-web/apps/api/dist/main.js shop-setup --shop <slug> <folder>`. It reads, from `<folder>`:
    - `shop-settings.json`: v1's keys `shop` and `technicianNames`, plus the new optional keys:
      - `billNotice` (text);
      - `oilChange` (lines);
      - `firstInvoiceNo` (number);
      - `taxRule`: `{ "taxRatePercent": 6, "taxLabor": false, "taxSupplies": true, "suppliesPercent": 5, "suppliesCapDollars": 20 }`, where `suppliesCapDollars: null` means no cap. It is converted to a `TaxRule` and checked with `checkRule`.
    - `logo.png`, `logo.jpg`, `logo.jpeg` or `logo.svg`: the first one found.

    A key that is missing leaves that setting unchanged. Any bad key fails the whole run with a message naming it, and nothing is written. It prints each setting it changed. Task 3 adds `parts.csv`.

- [ ] **Step 1: Write the failing tests** in `settings.spec.ts`:
  - `'a shop with no settings row gets the defaults and can bill'` (Review Focus 1). Approve & print as shop A with no row gives 201. The snapshot has a blank header, `rule` deep-equal to `SHOP1_RULE`, and `notice: ''`.
  - `'the rule a bill was made with is kept'` (Review Focus 2):
    1. Approve under rule R1 (`taxRateBp: 700`).
    2. `setOwnerFields` changes the rule to R2 (`taxRateBp: 500, taxLabor: true`).
    3. A fix of the bill recomputes under R1: its tax is labor-free at 7%.
    4. A reprint (GET the bill) shows R1's amounts.
    5. The tax report's taxable for the bill is `taxedCents` under R1.
  - `'a snapshot from before phase 3 reprints as before'`: insert a revision JSON without `rule` or `notice`. GET shows it unchanged, and a fix computes under `SHOP1_RULE`.
  - `'shop-setup loads v1 files'`: a temp folder with a made-up `shop-settings.json` (including `taxRule`) and `logo.png`. After the run, `get(q)` returns the header, the technicians, the rule converted (`taxRateBp: 600`, `suppliesCapCents: 2000`) and the logo bytes.
  - `'shop-setup changes nothing on a bad key'`: for `taxRatePercent: 30`, it exits non-zero naming `taxRule`, and the settings stay as before.
  - `'the first number proposed follows firstInvoiceNo'`: with `firstInvoiceNo: 2000000` and no bills, the first-number dialog's proposal is 2000000.
  - `technicianChoices` lists the settings' names after the accounts.
  - `/shop-logo` serves shop A's logo to A's admin, and 404s when A has none.
  - `rls.spec`: sample rows and grants for the three tables.
  - `isolation.spec`: B's markers for `shop_settings.name`, `bill_notice`, a technician name, an Oil Change `desc`, and B's logo bytes. They must never appear in A's replies, including A's `/shop-logo`.
- [ ] **Step 2: Run** `cd shop-web && npx jest -c apps/api/jest.config.cts apps/api/test/settings.spec.ts apps/api/test/rls.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** migration 005, the store, the check, and the consumers listed under Files.
  - `OwnBills` takes a `SettingsStore`, not the config; read the settings once per approve in the same transaction.
  - `config.spec` tests for `shop-settings.json` move to the CLI's `shop-setup` tests, with the same rules and the same messages.
  - The server no longer reads `shop-settings.json` or `logo.*`.
  - The e2e global setup runs `shop-setup` for its main shop with v1's header fixture, `technicianNames: ['TEST TECH ONE', ' al fixit ']` (as today), `billNotice: V1_NOTICE` and shop 1's Oil Change lines, so e2e expectations stay `main`'s.
- [ ] **Step 4: Run** the specs from Step 2 plus `ownbills.spec`, `taxreport.spec`, `isolation.spec` and `estimates.spec`. Expected: PASS. Then run the full check (Global Constraints).
- [ ] **Step 5: Commit** `feat(v2): shop settings in Postgres; bills freeze their rule and notice`.

### Task 3: The parts catalog per shop

**Files:**
- Create: `shop-web/apps/api/src/catalog/store.ts`, `shop-web/apps/api/src/catalog/csv.ts`.
- Modify:
  - `apps/api/src/routes/catalog.ts`: `hints` takes parts, not a path; add the CSV routes; `loadParts` and `csvRows` move to `catalog/csv.ts`.
  - `apps/api/src/routes/suggest.ts` and `routes/jobmap.ts`: read the shop's catalog.
  - `apps/api/src/jobs/index.ts`: the proposals key is the catalog's md5, not the file's `statSync`.
  - `apps/api/src/config.ts`: drop `catalog`.
  - `apps/api/src/cli.ts`: `shop-setup` also loads `parts.csv`.
  - `apps/api/openapi.yaml`, then regenerate the Orval client.
  - `apps/pages-e2e/src/global-setup.ts`: today's `parts.csv` is loaded through `shop-setup`.
- Test: `apps/api/test/catalog.spec.ts` (update and extend), `suggest.spec.ts`, `jobs*.spec.ts`, `isolation.spec.ts`, `rls.spec.ts`.

**Interfaces:**
- Consumes: Task 2's `parts_catalog` table and `shop-setup`.
- Produces:
  - `catalog/csv.ts`:
    - `parseParts(text: string): Part[]`: v1's rules (columns `code, description, aliases, sided, part_price, labor_price`, a BOM is dropped, CRLF/LF/CR are accepted, a later row with the same code replaces the earlier one).
    - New limits: at most 5000 rows; prices from 0 to 99999.99; `sided` is `yes` or `no`.
    - It throws `BadInput('row <n>: <what>')` on the first bad row, counting the header as row 1, or `BadInput('no <column> column')`.
    - `toCsv(parts: Part[]): string`: the same header, prices with 2 decimals, CRLF endings.
  - `type Part = Hint & { aliases: string[]; sided: boolean }`. Its prices are dollars.
  - `catalog/store.ts`, `class CatalogStore`:
    - `all(q): Promise<Part[]>`, in code order.
    - `replace(q, parts: Part[]): Promise<number>`: delete and insert in the request's transaction, so all-or-nothing.
    - `key(q): Promise<string>`: the md5 of the rows, as `JobMap`'s key is made.
  - Prices are stored as cents (via `dec`), and read back as dollars.
  - Routes:
    - `GET /api/catalog?q=` (unchanged reply).
    - `GET /api/catalog/csv`, admin: `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="parts.csv"`.
    - `PUT /api/catalog/csv`, admin: a `text/csv` body of at most 1 MiB, giving 200 `{ count }`, 400 for a bad file or wrong content type, and 413 when too big.
- [ ] **Step 1: Write the failing tests**:
  - `'a bad upload is refused and the catalog is unchanged'` (Review Focus 3). Cover each of:
    - a missing `labor_price` column → 400 `no labor_price column`;
    - row 3 with price `abc` → 400 `row 3: …`;
    - a negative price;
    - a short row;
    - 5001 rows;
    - 1 MiB + 1 byte → 413.

    After each, `GET /api/catalog/csv` equals the CSV uploaded before.
  - `'a BOM and CRLF upload round-trips'`: upload, then `GET /api/catalog/csv` gives the same parts.
  - `'hints, suggestions and job-map codes use the shop's own catalog'`: shop A's and shop B's catalogs differ, and each shop's hints, catalog price suggestion and accepted job codes come from its own.
  - `'the job proposals follow a catalog upload'`: proposals change on the next request after a replace.
  - `'a technician can't upload'` → 403, and can still `GET /api/catalog?q=`.
  - `shop-setup` with `parts.csv` loads it, and a bad file fails the run with nothing written.
  - `isolation.spec`: B's catalog code and description markers; `pathValues`/`QUERY` updated if the suite needs it.
- [ ] **Step 2: Run** `cd shop-web && npx jest -c apps/api/jest.config.cts apps/api/test/catalog.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** No route reads `parts.csv` any more. Regenerate the Orval client the way the repo does (see `shop-web/README.md` or `libs/api-client`'s project targets).
- [ ] **Step 4: Run** the specs from Step 1, then the full check. Expected: PASS. The e2e hint and suggestion tests are unchanged.
- [ ] **Step 5: Commit** `feat(v2): parts catalog per shop, with CSV upload and download`.

### Task 4: The Shop settings page, and pages that use the settings

**Files:**
- Create:
  - `shop-web/apps/api/src/routes/settings.ts`.
  - `shop-web/apps/admin-app/src/settings/ShopSettings.tsx` and `ShopSettings.test.tsx`.
- Modify:
  - `apps/api/openapi.yaml` and the Orval client.
  - `apps/api/src/app.ts`.
  - `apps/admin-app/src/App.tsx` and `AppHeader.tsx` (Menu link).
  - `apps/api/src/routes/app.ts`: add `/settings` to `APP_PAGES`.
  - `apps/admin-app/src/print/BillPrint.tsx` and `print/billText.ts`: print the snapshot's notice.
  - `web/admin.html`: Oil Change lines and the menu link.
- Test: `apps/api/test/settings.spec.ts` (extend), `ShopSettings.test.tsx`, `BillPrint.test.tsx`, e2e `apps/pages-e2e/src/settings.spec.ts` (new).

**Interfaces:**
- Consumes: Task 2's `SettingsStore`, `checkEdit` and `ShopSettings`; Task 3's CSV routes.
- Produces:
  - `GET /api/settings`, admin: `ShopSettings & { hasLogo: boolean }`.
  - `PUT /api/settings`, admin: body `SettingsEdit`, with `additionalProperties: false`, so `rule` and `firstInvoiceNo` are refused with 400. It returns 200 with the new settings, 409 `{ error, current }` on a stale version, and 400 naming the field.
  - `PUT /api/settings/logo`, admin: body `image/png`, `image/jpeg` or `image/svg+xml`, at most 256 KiB. It returns 204, 400 for another type, and 413 when too big.
  - `DELETE /api/settings/logo`, admin: 204.
  - `GET /api/oil-change`, admin, returns `{ lines: OilLine[] }`. `admin.html` loads it once after `/api/me`; an empty list hides the Oil Change button.
  - `billText.ts`:
    - `STORAGE_NOTICE` is renamed `V1_NOTICE`, with the same text.
    - `BillPrint` prints `bill.shop.notice` when present (nothing when it is `''`), and `V1_NOTICE` when the snapshot has none.
    - The estimate print follows the same rule.
  - The Shop settings page (`/settings`, Menu → "Shop settings") has these sections:
    1. **Bill header:** name, up to 5 address lines, phone, hours.
    2. **Logo:** upload, remove, and a preview through `/shop-logo`.
    3. **Technician names:** one per line.
    4. **Storage notice.**
    5. **Oil Change lines.**
    6. **Parts list:** download `parts.csv`, upload a CSV, and see the count, or the error naming the row.
    7. **Tax and supplies**, read-only, worded for example "Tax 6% on parts and supplies; labor not taxed. Supplies 5% of parts and labor, at most $20.00." It is followed by "Set by Myopic support." and the first invoice number.

    The page also follows these rules:
    - On 409 it shows "Someone else saved these settings. Showing theirs now; make your changes again." and loads `current`.
    - Text inputs follow the desk's capitals rule only where the desk's ticket boxes do. Header fields keep the case typed.
- [ ] **Step 1: Write the failing tests**:
  - `'two admins saving at once'` (Review Focus 4): two PUTs with version 1 give one 200 and one 409 whose `current` has the winner's values.
  - `'an admin can't set the rule or the first number'`: a PUT with `rule` gives 400, and so does one with `firstInvoiceNo`.
  - `'a logo is checked'` (Review Focus 5):
    - `text/plain` → 400;
    - 256 KiB + 1 → 413;
    - an SVG holding `<script>` is served with the existing no-script CSP header;
    - shop A's `/shop-logo` after shop B uploads one is 404 (A has none).
  - `'a technician gets 403 on every settings route'`.
  - `BillPrint.test`:
    - a snapshot with `notice: 'ZZ NOTICE'` prints it;
    - one with `notice: ''` prints no notice;
    - one without `notice` prints `V1_NOTICE` (main's existing expectation, now under that name).
  - `ShopSettings.test`: the page loads, saves, shows the 409 message and reloads, shows the CSV error with its row, and shows the rule read-only in the wording above.
  - e2e `settings.spec`:
    1. Change the bill header name.
    2. Approve & print a new bill.
    3. The print shows the new name.
    4. An older bill's reprint keeps its old name.

    Also: an empty Oil Change list hides the desk's Oil Change button.
- [ ] **Step 2: Run** the API spec and `NX_DAEMON=false npx nx test admin-app`. Expected: FAIL.
- [ ] **Step 3: Implement** the routes, the page and the print change. `admin.html`'s `OIL_CHANGE` constant becomes the loaded list; `addOilChange` is otherwise unchanged.
- [ ] **Step 4: Run** the tests from Step 1, then the full check. Expected: PASS. The e2e oil-change tests pass on the seeded shop 1 lines.
- [ ] **Step 5: Commit** `feat(v2): Shop settings page; bills print the shop's notice; Oil Change from settings`.

### Task 5: Pages that say which shop they're in; the wording pass; docs

**Files:**
- Modify:
  - `apps/api/src/routes/auth.ts`: `/api/me` adds `shop`.
  - `apps/api/openapi.yaml` and the Orval client.
  - `web/admin.html` and `web/tech.html`.
  - `apps/admin-app/src/AppHeader.tsx` and `lib/useDocumentTitle.ts`.
  - `docs/superpowers/V2-HANDOFF.md`.
- Test: `apps/api/test/auth.spec.ts` (or the spec holding `/api/me`), `AppHeader` tests, e2e `wording.spec.ts` and `theme.spec.ts`.

**Interfaces:**
- Consumes: Task 2's `SettingsStore.get`.
- Produces:
  - `/api/me` returns `{ role, name, id, shop: { slug: string; name: string } }`. `shop.name` is `settings.name`, or `shops.name` when that is blank.
  - The desk header and the technician's phone header show `shop.name`.
  - The React app header shows it, and document titles end in ` · <shop name>`.
  - These strings change:

    | Where | Was | Now |
    |---|---|---|
    | `admin.html` `OFFLINE` | "Couldn't reach the shop PC — check the connection and try again." | "Couldn't reach the server — check the connection and try again." |
    | `admin.html` prices-changed | "Prices changed on another device — make sure the bill on the shop PC has the same prices." | "Prices changed on another device — check the lines before you bill." |
    | `admin.html` technician-edit note | "… Check the lines; Save when they're right. If it's already billed on the shop PC, fix it there too." | "… Check the lines; Save when they're right." |
    | `admin.html` filled | "Billed on the shop PC." | "Billed in the old system." |
    | `admin.html` approved banner | "Sent to billing" | "Ready to bill" |
    | `tech.html` approved tag | "Sent to billing · $x" | "Ready to bill · $x" |
    | `tech.html` ~313 | "The shop PC had a problem (N)." | "The server had a problem (N)." |
    | `tech.html` ~367, ~418 | "Unexpected reply from the shop PC." | "Unexpected reply from the server." |

  - The 375 px desk header stays 3 rows. That is `main`'s own design with own billing on (catch-up Ruling 2). The shop name goes on its own line above the buttons only from 600 px up, and is hidden below that, so `theme.spec`'s row count stays 3.
- [ ] **Step 1: Write the failing tests**:
  - `/api/me` gives the shop's slug and name for an admin and a technician, and falls back to `shops.name` when the settings name is blank.
  - e2e `wording.spec`: no page text contains "shop PC" or "Sent to billing"; the existing InvoMax check stays.
  - e2e: the desk at 1280 px, the phone at 375 px and `/bills` show the seeded shop name.
  - e2e `theme.spec`: the 375 px header is still 3 rows.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement**, then update `V2-HANDOFF.md`:
  - A "What phase 3 changed" section, by commit.
  - The settings and catalog are no longer files; `shop-setup` and its file format, with a made-up example.
  - Shop 1's own values for its setup file: `V1_NOTICE`, the Oil Change lines and `SHOP1_RULE`, all from Global Constraints.
  - Mark the "Per-shop values left as v1 has them" items done.
  - What phase 4 and phase 6 must know: the console edits the rule and first number through `setOwnerFields`, and the logo and settings routes are admin-only.
- [ ] **Step 4: Run** the full check. Expected: PASS, with the grep printing nothing.
- [ ] **Step 5: Commit** `feat(v2): pages name their shop; last v1 wording; phase 3 handoff`.
