# Myopic v2, phase 1: strip to the cloud core — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A v2 tree with no Python, no InvoMax import or linking, no shop-PC tooling (backups to USB, nightly run, restart scripts, parity guard), and the `@shop/invomax` library gone. The shop app (tickets, own bills, Bill history with the old bills, job mapping, price suggestions) still works on SQLite. It's green on Linux CI.

**Architecture:** This is removal only; no new features. The server stays Express 5 on `node:sqlite`. Postgres arrives in phase 2. The old InvoMax bills stay readable from `invomax.db` (read-only); nothing writes it any more. Own billing becomes the only way to bill (no `ownBilling` switch).

**Tech Stack:** Node 26, TypeScript, Express 5, Nx 24, Jest, Vitest, Playwright, Orval, GitHub Actions (ubuntu-latest).

**Spec:** `docs/superpowers/specs/2026-12-09-hosted-multi-shop-design.md` (sections 1, 2 and 11, phase 1).

## Before you start (owner, on GitHub)

- Tag `v1.0` on `main` at `9c24b0d` (Releases, then "Draft a new release", then "Choose a tag").
- Create branch `v2` from `main` at `9c24b0d`.

The build sessions can't push tags or other branches. Until `v2` exists, work on the session's branch (`claude/friendly-johnson-lfr2ev`). It's merged into `v2` by pull request when this plan is done.

## Global Constraints

- **Never commit to or push `main`.** v1 on the shop PC must not change. Every commit here is v2-only.
- Node 26 (`.github/workflows/ci.yml` already pins `node-version: 26`).
- Test data is made up: no real names, phones, plates or VINs in fixtures, ever.
- **Wording on pages:**
  - "Technician", never "mechanic".
  - No visible "InvoMax"; the old bills are "Old bills". The existing `apps/pages-e2e/src/wording.spec.ts` enforces this.
- The old InvoMax bills and the existing `invoice_finals` links must stay readable and shown exactly as today: shop 1's history depends on them.
- From `shop-web/`, the full check is `npx nx run-many -t lint typecheck test build` and `NX_DAEMON=false npx nx e2e pages-e2e`. Both must pass at the end of every task.
- **After any `apps/api/openapi.yaml` change:**
  - Regenerate the client with `npx orval --config orval.config.ts`.
  - Commit `libs/api-client/src/gen/` with it.
- **Commit messages:**
  - Conventional style (`refactor(v2): ...`, `chore(v2): ...`).
  - End with the session's attribution lines.

## Review Focus

1. **Shop 1's existing `shop-settings.json`:** it still holds `invomaxDir`, `backupTargets` and `ownBilling` (true or false). It must load without a warning, keep `shop` and `technicianNames`, and own billing is on regardless. (Test in Task 2.)
2. **Existing `invoice_finals` rows** with `source` `'invomax'`, `'typed'` or `'none'` (made in v1) must still show in Bill history exactly as before (paired bill, typed number, "no bill"), even though nothing can create them now. (Test in Task 3.)
3. **`invomax.db` missing,** as for every new shop. Bill history, price suggestions, job mapping and the first-invoice-number proposal must answer normally with no old bills, not 500. (Test in Task 4.)
4. **The admin page loads with no `/api/upkeep`.** The ticket view must show "Approve & print" straight away: never a flash of the v1 "Send to billing" button, and no console error. (Test in Task 2.)
5. **A v1 ticket in status `approved`** (sent to the PC's list in v1) must still open and offer "Approve & print". If it doesn't today with own billing on, stop and report: don't invent a flow. (Test in Task 2.)

---

### Task 1: Remove Python, the PC scripts and the parity guard; CI on Linux

**Files:**
- **Delete (repo root):**
  - Python: every `*.py`, `tests/`, `requirements.txt`, `report_template.docx`.
  - Windows scripts: `run.bat`, `phone.bat`, `shop.bat`, `probe.bat`, `trial.bat`, `start-shop.bat`.
- **Delete (`shop-web/`):** `PARITY`, `tools/parity-guard.mjs`, `tools/run-shop.cmd`, `tools/switch-check.mjs`, `apps/api/test/interop-accounts.spec.ts`, `apps/api/test/interop-store.spec.ts`, `apps/api/test/py.ts`.
- **Modify:**
  - `shop-web/apps/api/src/config.ts`: the root walk-up marker.
  - `shop-web/apps/api/test/config.spec.ts`.
  - `shop-web/apps/pages-e2e/src/bundle.spec.ts`.
  - `.github/workflows/ci.yml`.
- **Keep:** `web/`, `parts.csv`, `vehicles.json` (the server reads them), `.gitattributes`, `.gitignore`.

**Interfaces:**
- Produces: `loadConfig` finds the repo root by walking up to the nearest folder that contains `web/admin.html`, instead of `shop.py`. `SHOP_ROOT` still wins when set.

- [ ] **Step 1: Write the failing tests**

In `config.spec.ts`, replace the `shop.py` walk-up test:

```ts
test('the root is the nearest folder holding web/admin.html', () => {
  // tmp/a/web/admin.html exists; start in tmp/a/shop-web/apps/api/dist
  expect(loadConfig({}, start).root).toBe(join(tmp, 'a'));
});
test('a shop.py alone no longer marks the root', () => {
  // tmp/b/shop.py only; start below it -> the walk-up error loadConfig throws today
});
```

In `bundle.spec.ts`, the throwaway tree gets `web/admin.html` instead of an empty `shop.py`, and the test is renamed `the bundle walks up to the nearest web/admin.html`.

- [ ] **Step 2: Run them and see them fail**

Run: `cd shop-web && npx nx test api -- config.spec`
Expected: FAIL. The root isn't found from `web/admin.html`.

- [ ] **Step 3: Change the marker in `config.ts`**

Change the marker to `web/admin.html`. Update its error message to name `web/admin.html`.

- [ ] **Step 4: Delete the files listed above**

Then run `git grep -nE "shop\.py|parity|python|\.bat\b|run-shop|switch-check" -- shop-web .github`.

For each hit:
- **A comment that only cites `shop.py` as where behaviour came from:** leave it.
- **Anything that runs, spawns or reads one of those files:** remove it.

- [ ] **Step 5: Rewrite `.github/workflows/ci.yml` as one Linux job**

```yaml
name: CI
on: { push: { branches: [v2, 'claude/**'] }, pull_request: { branches: [v2] } }
permissions: { contents: read }
jobs:
  shop-web:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: shop-web } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 26, cache: npm, cache-dependency-path: shop-web/package-lock.json }
      - run: npm ci
      - run: npx nx run-many -t lint typecheck test build
      - run: npx playwright install --with-deps chromium
      - run: NX_DAEMON=false npx nx e2e pages-e2e
```

(`main` keeps its own copy of `ci.yml`, so v1's CI is unchanged.)

- [ ] **Step 6: Run the full check**

Run: `cd shop-web && npx nx run-many -t lint typecheck test build && NX_DAEMON=false npx nx e2e pages-e2e`
Expected: all pass. If an e2e spec relied on Python (for example comparing against `shop.py`), delete only that test, and list each one in the commit message.

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "chore(v2): remove Python, PC scripts and the parity guard; CI on Linux"
```

---

### Task 2: Remove the InvoMax import, backups, nightly run and upkeep; own billing always on

**Files:**
- **Delete (`shop-web/apps/api/`):**
  - `src/invomax/import.ts`, `src/backup.ts`, `src/nightly.ts`, `src/routes/upkeep.ts`.
  - `test/invomax-import.spec.ts`, `test/nightly.spec.ts`, `test/backup.spec.ts`, `test/upkeep.spec.ts`.
- **Delete:** `shop-web/apps/pages-e2e/src/upkeep.spec.ts`.
- **Modify:**
  - `apps/api/src/config.ts`: drop `invomaxDir`, `importInvomax`, `backups`, `backupTargets`, `ownBilling` and the `INVOMAX_DIR` env.
  - `src/cli.ts` and `src/main.ts`: drop the `import-invomax`, `copy-backups` and `restore` commands. Keep `admin <username>`; phase 4 replaces it.
  - `src/server.ts`: no nightly start or stop.
  - `src/http/deps.ts`: no `nightly`.
  - `src/routes/ownbills.ts`: drop `imported()`, `importWait` and the `ownBilling` route guard.
  - `src/app.ts`: no `upkeepRoutes`.
  - `apps/api/openapi.yaml`: drop `/api/upkeep/*`.
  - `web/admin.html`.
  - `libs/api-client/src/gen/`: regenerated.

**Interfaces:**
- Consumes: Task 1's `loadConfig`.
- **Produces:**
  - `Config` keeps `root`, the db paths (`ticketsDb`, `invomaxDb`), `host`, `port`, `shopInfo` and `technicianNames`.
  - `Deps` is `{ store, accounts, config, links, history, jobs, ownBills }`.
  - The purge timer stays as it is in `server.ts`.

- [ ] **Step 1: Write the failing tests**
  - **`config.spec.ts`:**
    - `test('a v1 shop-settings.json loads without a warning')`: settings `{"invomaxDir": null, "backupTargets": ["E:"], "ownBilling": false, "shop": {...}, "technicianNames": ["A TECH"]}`. Expect no warning logged, `shopInfo` and `technicianNames` kept, and no `ownBilling` key on `Config`.
    - Unknown keys stay ignored, as today.
  - **`ownbills.spec.ts`:**
    - `test('own-bill routes answer with no ownBilling setting')`: `GET /api/own-bills/first-number` as admin returns 200 with an empty settings file.
  - **`contract.spec.ts`:**
    - `test('upkeep routes are gone')`: `GET /api/upkeep/status`, `POST /api/upkeep/import` and `POST /api/upkeep/copy-backups` as admin each return 404.
  - **A new e2e test in `apps/pages-e2e/src/ownbills.spec.ts`:**
    - `test('a ticket shows Approve & print at once, never Send to billing')`. Before the page loads, record every request and console error. Open a waiting ticket. Expect `#btnApprovePrint` visible, no `Send to billing` button ever attached (use `page.waitForSelector(..., {state: 'attached', timeout: 1000})` expecting a timeout), no request to `/api/upkeep`, and no console errors.
    - `test('a v1 approved ticket still offers Approve & print')`: seed a ticket with `status: 'approved'` through the store helper used in `global-setup.ts`. Open it, and expect `#btnApprovePrint`.
    - `test('the board shows Bill history and Job mapping links and no upkeep footer')`: `#linkBills` and `#linkJobs` visible, `#upkeep` absent.

- [ ] **Step 2: Run them and see them fail**

Run: `npx nx test api -- config.spec ownbills.spec contract.spec` then `NX_DAEMON=false npx nx e2e pages-e2e -- --grep "Approve & print|upkeep footer"`
Expected: FAIL.

- [ ] **Step 3: Delete the server files and trim `config`, `cli`, `main`, `server`, `deps`, `ownbills` and `app` as listed**

Let `npx nx typecheck api` point at each leftover use.

- [ ] **Step 4: Remove the upkeep paths from `openapi.yaml` and regenerate the client**

Run: `npx orval --config orval.config.ts`
Then fix any `admin-app` import of the removed hooks: drop that use.

- [ ] **Step 5: Change `web/admin.html`**
  - Delete the `#upkeep` footer, its CSS, `loadUpkeep`, `renderUpkeep`, `upkeepPost`, `S.upkeep*`, the timer that calls `loadUpkeep`, and `IMPORT_MS`.
  - Remove `S.ownBilling`: keep each `S.ownBilling ? A : B` as `A`, and each `if (S.ownBilling)` body unconditionally.
  - Remove the "Send to billing" `approve()` path and its button.
  - Show `#linkBills` and `#linkJobs` whenever the view is the board.
  - Remove the "slow check" waiting state around the first number (`waiting()`) if it existed only for the import.

- [ ] **Step 6: Run the full check**

Run: `npx nx run-many -t lint typecheck test build && NX_DAEMON=false npx nx e2e pages-e2e`
Expected: all pass. Fix or delete only tests of removed behaviour, and list the deleted ones in the commit message.

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "refactor(v2): remove InvoMax import, backups, nightly and upkeep; own billing always on"
```

---

### Task 3: Remove InvoMax linking and Needs bill, keep existing links visible

**Files:**
- **Modify:**
  - `shop-web/apps/api/src/routes/bills.ts`: drop `GET /api/needs-bill` and `POST /api/invoices/:key/{link,unlink,none,final}`.
  - `apps/api/src/history/links.ts`: drop `autoLink`, `needsBillCount`, the needs-bill listing, and the link, unlink, none and typed-final writers. Keep what `billing/ownbills.ts` and `history/bills.ts` read or write for `source = 'ours'`.
  - `apps/api/openapi.yaml`.
  - `libs/api-client/src/gen/`: regenerated.
  - `apps/admin-app/src/bills/BillHistory.tsx`: no `<NeedsBill>`.
  - `apps/admin-app/src/bills/useBillChanges.ts`, `BillDetail.tsx`, `App.test.tsx` and `test-utils.tsx`: drop link and unlink actions and mocks.
- **Delete:** `apps/admin-app/src/bills/NeedsBill.tsx`, `NeedsBill.test.tsx`.
- **Tests:** `apps/api/test/links.spec.ts` (trim to what remains), `apps/api/test/bills.spec.ts`, `contract.spec.ts`, `BillDetail.test.tsx` and `BillHistory.test.tsx`.

**Interfaces:**
- Consumes: Task 2's `Deps`.
- Produces: `LinkStore` keeps only the methods `OwnBills` and `BillHistory` call. Typecheck decides which.
- `invoice_finals` and `invoice_unlinked` keep their schema; phase 2 migrates them.

- [ ] **Step 1: Write the failing tests**
  - **`contract.spec.ts`:**
    - `test('linking routes are gone')`: as admin, `GET /api/needs-bill` and `POST /api/invoices/T1/link|unlink|none|final` each return 404.
  - **`bills.spec.ts`:**
    - `test('v1 links still show')`: seed `invoice_finals` rows by direct `INSERT` (`source` `'invomax'` with an old bill in `invomax.db`, `'typed'` with a number, and `'none'`). `GET /api/invoices` and `GET /api/invoices/:key` show each exactly as before this task. Copy the expected JSON from a run on the pre-task commit and paste it into the test as the expected value.
  - **`BillDetail.test.tsx`:**
    - `test('no link or unlink buttons')`: render a bill linked to an old bill, and expect no button named /link/i.

- [ ] **Step 2: Run them and see them fail**

Run: `npx nx test api -- contract.spec bills.spec && npx nx test admin-app`
Expected: FAIL on the linking-routes test and the button test. `v1 links still show` passes already: it guards the change.

- [ ] **Step 3: Remove the routes, the `LinkStore` writers, the `openapi.yaml` paths and the `NeedsBill` UI; regenerate the client**

- [ ] **Step 4: Run the full check**

Run: `npx nx run-many -t lint typecheck test build && NX_DAEMON=false npx nx e2e pages-e2e`
Expected: all pass, including `v1 links still show` unchanged.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "refactor(v2): remove InvoMax linking and Needs bill; v1 links still shown"
```

---

### Task 4: Retire `@shop/invomax`; old bills read-only from `legacy/`

**Files:**
- **Create:**
  - `shop-web/libs/domain/src/legacy.ts`: `normalPlate`, `phoneDigits` and `GENERIC_CODES`, moved unchanged, with their tests moved from `libs/invomax/src/vehicle.spec.ts` and `records.spec.ts` into `libs/domain/src/legacy.spec.ts`.
  - `shop-web/apps/api/test/legacy-seed.ts`.
- **Move:** `apps/api/src/invomax/imdb.ts` to `apps/api/src/legacy/imdb.ts`. Update its imports in `server.ts` and `history/bills.ts`.
- **Modify:**
  - `libs/domain/src/index.ts`: export the three.
  - `jobs/index.ts`, `jobs/propose.ts`, `jobs/jobmap.ts`, `history/bills.ts`, `history/links.ts`: import from `@shop/domain`.
  - `tsconfig.base.json`, `jest.config.ts`, `nx.json`: drop `@shop/invomax` and `@shop/invomax/testing`.
  - `apps/pages-e2e/src/global-setup.ts` and `ownbills.spec.ts`: use the seed helper.
  - `apps/api/test/bills.spec.ts`, `jobmap.spec.ts`, `links.spec.ts`, `suggest.spec.ts`: use the seed helper.
- **Delete:** `shop-web/libs/invomax/`.

**Interfaces:**
- Consumes: Task 2 (no import code left), Task 3.
- **Produces:**
  - **`seedLegacy`:**

    ```ts
    // apps/api/test/legacy-seed.ts
    export type SeedInvoice = { no: string; date: string | null; name: string; phone: string; plate: string;
      vehicle: string; total: number /* cents */; lines: { code: string; desc: string; qty: number; unit: number /* cents */ }[] };
    export function seedLegacy(dbPath: string, invoices: SeedInvoice[]): void;
    ```

  - It opens or creates `dbPath` with `openImDb`'s schema and inserts `im_invoices`, `im_lines` and one `im_imports` row. It fills every derived column the readers use (`plate_norm`, `phone`, year, make and model through the same rules the deleted import used) and copies those rules from `import.ts` at the commit before Task 2.
  - `pages-e2e` imports it through a relative path, or the e2e project's own copy if its tsconfig can't reach `apps/api/test`: decide by what compiles.
  - **`@shop/domain`** exports `normalPlate(s: string): string`, `phoneDigits(s: string): string` and `GENERIC_CODES: readonly string[]`, with the same behaviour as before.

- [ ] **Step 1: Write the failing tests**
  - **`legacy.spec.ts`:** the moved vehicle and records cases for the three exports. They fail until `legacy.ts` exists.
  - **`bills.spec.ts`:**
    - `test('no invomax.db: history, suggestions, job map and first number answer with no old bills')`: delete the seeded `invomax.db`, start the app, then as admin:
      - `GET /api/invoices`: 200, only our bills.
      - `GET /api/price-suggestions?...`: 200, no old samples.
      - `GET /api/job-map`: 200, empty groups.
      - `GET /api/own-bills/first-number`: 200, the proposal without an old-bills maximum.
  - Switch the existing old-bill tests to `seedLegacy`, with the same expected values as before.

- [ ] **Step 2: Run them and see them fail**

Run: `npx nx test domain && npx nx test api -- bills.spec`
Expected: FAIL. `legacy.ts` doesn't exist yet. The no-`invomax.db` test fails wherever a reader assumes the file exists; if it already passes, keep it as a guard.

- [ ] **Step 3: Create `legacy.ts` and `legacy-seed.ts`, move `imdb.ts`, switch the imports, delete `libs/invomax`, and drop its paths and config**
  - **If `openImDb` fails or creates a file when `invomax.db` is missing:** make the readers treat a missing file as no old bills, and never create it. `server.ts` opens it only if `existsSync(config.invomaxDb)`.
  - **Any page or reader that writes to it:** there must be none. Open it read-only.

- [ ] **Step 4: Run the full check, then the leftover grep**

Run: `npx nx run-many -t lint typecheck test build && NX_DAEMON=false npx nx e2e pages-e2e && git grep -n "@shop/invomax"`
Expected: all pass, and the grep prints nothing.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "refactor(v2): retire @shop/invomax; old bills read-only via legacy/"
```

---

### Task 5: v2 README and handoff, final check

**Files:**
- **Modify:**
  - `README.md` (repo root): rewrite as Myopic v2.
  - `shop-web/README.md`: drop "On the shop PC", "Import InvoMax", "Backups" and "Parity guard"; keep the dev commands.
- **Create:** `docs/superpowers/V2-HANDOFF.md`.
- **Keep unchanged:** `docs/superpowers/HANDOFF.md`, which stays v1's.

- [ ] **Step 1: Write the README**

What Myopic is (one paragraph, from the spec's "Why"), that v1 lives on `main` and tag `v1.0`, how to run v2 locally (`cd shop-web`, `npm ci`, the nx commands), where the design and plans are, and that phase 2 (Postgres) is next. No shop-PC instructions, and no customer data.

- [ ] **Step 2: Write `V2-HANDOFF.md`**

What phase 1 removed, task by task with its commit, any tests deleted and why, and anything found that phase 2 must know (for example how `openImDb` behaves now).

- [ ] **Step 3: Run the final verification**

From `shop-web/`, run `npm ci && npx nx run-many -t lint typecheck test build && NX_DAEMON=false npx nx e2e pages-e2e`. From the repo root, run `git ls-files '*.py' '*.bat' 'shop-web/libs/invomax/**'`.
Expected: everything passes, and `git ls-files` prints nothing.

- [ ] **Step 4: Commit and push the session branch**

```bash
git add -A && git commit -m "docs(v2): README and handoff for the cloud core"
git push -u origin claude/friendly-johnson-lfr2ev
```
