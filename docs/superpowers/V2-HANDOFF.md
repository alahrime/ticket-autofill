# Myopic v2: handoff after phase 4 (Google sign-in, invites, passkeys, audit log, the installable app)

Branch `claude/friendly-johnson-lfr2ev`; v1's December features are merged forward (below). Spec: `specs/2026-12-09-hosted-multi-shop-design.md`; plans: `plans/2026-12-09-v2-phase1-strip-to-cloud-core.md`, `plans/2026-12-10-v2-phase2-postgres-shops-rls.md`, `plans/2026-12-24-v2-phase3-shop-settings.md` and `plans/2026-12-26-v2-phase4-google-sign-in.md`. `HANDOFF.md` next to this file is v1's and is unchanged. Next is phase 5 (hosting). The owner's Google setup is `../runbooks/google-sign-in.md`.

## What phase 4 changed, by commit

1. **3c247ef, df3530d and 5692350, the sign-in schema.** Migration `007_sign_in`: `people` (one row per Google `sub`, shared by every shop), `memberships`, `invites` and `passkeys` (walled), `audit_log` (the app role may only insert and read), `signins` (pending sign-ins) and `rate_limits`; `sessions` gains `person_id`, `confirmed_at`, `last_seen` and the passkey challenge. `Db.withPerson(personId, email, fn)` lets a person's own memberships and invites be read before a shop is chosen (read only). The stores are in `apps/api/src/people/`.
2. **c1ee741 and e67b035, Continue with Google.** `apps/api/src/signin/` (`openid-client`: code flow with PKCE, `state` and `nonce`, the ID token's signature checked). Joining is by invite only (7 days); the person is then known by `sub`. Someone in several shops picks one. `invite --shop <slug> <email> [--role admin|technician]` replaces `admin`. Migration `008_passwords_gone` drops `users` and empties `sessions`. Sign-in start and return are limited to 20 per 5 minutes per client address, counted in Postgres. The fake Google and a software passkey are in `@shop/oidc-testing`.
3. **019c966, admin passkeys** (`@simplewebauthn`). An admin with no passkey reaches only `/passkey`, `/api/me` and sign-out (403 `enrol`). People changes, shop settings and logo, the parts list, bill fix and delete, and reading the audit log need a confirmation in the last 15 minutes (401 `confirm`; the pages ask and send the request again). A second passkey needs a confirmation too.
4. **68e0250, People and the Audit log.** `/people` (invite, withdraw, role, remove, passkey reset; the last three end that person's sessions; a shop keeps one active admin) and `/audit`. Every change writes its entry in its own transaction, with ids, numbers and field names only.
5. **The next commit, the installable app and the public pages.** `web/brand/` (a **placeholder** logo, its icons and the manifest; see its README), `web/home.html` (the sign-in screen), `web/privacy.html` (a draft for a lawyer, with `<company name>`, `<domain>`, `<hosting provider>` and `<privacy contact email>` for the owner to fill in) and the runbook. `/privacy`, `/brand/*` and `/manifest.webmanifest` are public; the last two are cached for an hour. A server's `SHOP_ROOT/web` must now hold `home.html`, `privacy.html` and `brand/`.
6. **The final-review fixes (the last commit).**
   - A Google sign-in with no invite and no membership keeps nothing: the callback looks the person up by `sub` first, and someone unknown with no live invite (`Invites.anyLive`, through `withPerson(null, email)`) is refused (`signin.refused`, actor `unknown`) with no `people` row. Someone already a person (removed, say) is refused as before, by `person#<id>`.
   - Removing a member deletes their passkeys too (`member.remove`'s detail is `{ passkeys: <count> }`), so someone invited back enrols again.
   - The privacy draft says a refused sign-in is noted with its internet address and no shop, and that nothing else is kept about someone no shop has invited. `/privacy` without `web/privacy.html` is a placeholder page, not a 500.
   - `OwnBills.confirmFirst` takes a per-shop advisory lock first, so of two confirms at once the second is always `Refused` (409), never `BadInput` (the `ownbills.spec` flake).
   - `package-lock.json` has its `libc` entries back, and records `@simplewebauthn/server` under `apps/api` (written with npm 11).

**Deliberate changes from v1 in phase 4:**

- Passwords, PINs, setup codes, `setup_code.txt`, the lockouts, `/login/admin`, `/login/tech`, `/setup` and the `admin` command are gone. Sign-in is Google's, by invite only.
- Technicians don't sign in in v2.0 (`MYOPIC_TECH_SIGNIN` is `off` by default: `/tech` and the technician-only routes answer 404). They are names on tickets. With it `on` they sign in with Google and are never asked for a passkey.
- `MYOPIC_SHOP` is gone: one server serves every shop, and a session's shop comes from the person's membership.
- Admin sessions end after 12 hours or 2 hours unused; technicians' after 30 days unused.

## What phase 5 (hosting) and phase 6 (owner console) must know

- **Client address:** the sign-in limit and the audit log take `CF-Connecting-IP` only from a loopback peer (v1's cloudflared rule), IPv6 counted by /64. Phase 5 must set this for its host's proxy (`clientIp`, `apps/api/src/http/security.ts`), or every visitor shares the proxy's one limit and the log records the proxy.
- **`APP_ORIGIN` must be a host name** (browsers refuse passkeys on an IP address). The server does not check this at start yet. Locally use `http://localhost:<port>`.
- **Audit times are shown as stored,** in the server's local time: a host in UTC shows UTC. Phase 5 adds a per-shop time zone.
- **The audit actor is stored as `person#<id>`** (the CLI's is `cli`) and shown by the person's current name. A refused sign-in has no shop, so no app query can read it; the owner console's role will need to.
- **Node 26 or later** (`engines`): `openid-client` and `jose` are ES modules only, loaded through `require(esm)`.
- **The privacy draft promises things phases 5 and 6 must make true** (or the draft changes): encryption at rest and in transit, backups at a second provider that age out within 12 months, deletion of a closed shop's records after 30 days, and access by Myopic's staff only when needed. It says audit entries are kept at least 2 years; nothing deletes older ones yet (the app role can't). There is no tool to erase a person's row on request.
- **The only admin who loses their passkey** can't be reset by anyone until the owner console: the runbook's way is to invite a second admin with the CLI, who resets it. The console's own sign-in (platform-owner list, a passkey every time) is phase 6.
- **The privacy page's real values** (`<company name>`, `<domain>`, `<hosting provider>`, `<privacy contact email>`) must not be committed: the repo holds no real domain or email. How `web/` is deployed with the real values (a copy filled in at deploy, or a file kept with the host's secrets) is phase 5's hosting decision; the runbook says the values go in the deployed copy.
- **Before `MYOPIC_TECH_SIGNIN=on` (the technician step):** `mine()` (`apps/api/src/view.ts`) matches a technician's tickets by name (`t.mechanic === s.name`), and a signed-in person's name now comes from Google and is updated at each sign-in. A technician who renames their Google account would lose their tickets. Key tickets by membership id first.
- **Data exports** (spec §5: audited, and sensitive) don't exist yet; phase 6 adds both with the export.

## Left open from phase 4's reviews (minor)

- `Invites.accept` is not one transaction across shops, and a unique violation in `join` would be a 500. `withPerson` trusts its caller to pass a normalised email. `passkeys.membership_id`, `invites.used_by` and `invited_by` have no foreign keys.
- `OIDC_ISSUER` is checked by pattern only, and an `http` issuer allows insecure requests. `openapi.yaml`'s security scheme still names the cookie `sid`.
- A Google account with no name is listed by its email (also as a technician's name). A Technician invite made while technicians' sign-in is off would still be accepted (the CLI and the API refuse to make one).
- Registration refusals (expired or reused challenge, wrong origin, user not verified) have no tests. A second tab's ceremony replaces the first's challenge.
- The confirm-passkey and "Are you sure?" dialogs have no focus trap. Removing yourself has no special wording. A logo saved with the same bytes is still audited. `validRequest` is used unevenly on the people routes.
- Confirming the first invoice number and job-map rules are not audited.
- The runbook's Google console menu names (**Google Auth Platform**, **Audience**, **Branding**, **Data Access**, **Clients**) were written from Google's documentation and not checked against the live console.

## What phase 3 changed, by commit

1. **c0a2a41, the rule in the domain.** `@shop/domain` has `TaxRule` (`taxRateBp`, `taxLabor`, `taxSupplies`, `suppliesBp`, `suppliesCapCents`, cap `null` for none), `checkRule`, `taxedCents`, `SHOP1_RULE = { taxRateBp: 600, taxLabor: false, taxSupplies: true, suppliesBp: 500, suppliesCapCents: 2000 }` and `V1_NOTICE`. `billAmounts(t, rule = SHOP1_RULE)` gives the same amounts as before under `SHOP1_RULE`.
2. **18965c1 and da4a82d, settings in Postgres.** Migration `005_shop_settings` adds `shop_settings` and `shop_logos` (one row each per shop), `parts_catalog` and `invoice_finals.taxable`. `SettingsStore` (`apps/api/src/settings/store.ts`): `get(q)` (no row: `DEFAULT_SETTINGS`), `put(q, edit, at)` (the admin's fields, checked against `version`; a stale one is a `Conflict`) and `setOwnerFields(q, fields, at)` (the rule, the first number and any admin field). New bill snapshots carry `rule` and `shop.notice`; a snapshot without them means `SHOP1_RULE` and `V1_NOTICE`, and a fix keeps revision 1's header, notice and rule. The tax report reads a bill's frozen `taxable`. The `shop-setup` command (below). `Config` lost `shopInfo` and `technicianNames`; `/shop-logo` serves the shop's logo.
3. **4726f5c and 044de1a, the parts catalog per shop.** `apps/api/src/catalog/`: `parts_catalog` replaces the server's `parts.csv` for hints, catalog-price suggestions and job-map codes. `GET` / `PUT /api/catalog/csv` download and upload it (admin; at most 5000 rows and 1 MiB; a bad file is a 400 naming its first bad row and the old catalog stays). Migration `006` adds a `position` column, so hints keep the file's order. `Config` lost `catalog`.
4. **88237a6, the Shop settings page.** `GET` / `PUT /api/settings`, `PUT` / `DELETE /api/settings/logo` (PNG, JPEG or SVG up to 256 KiB, its bytes checked against its type) and `GET /api/oil-change`, all admin-only. The React app's `/settings` page edits the header, the technician names, the notice, the Oil Change lines, the logo and the parts list; the rule and the first number are shown read-only. A second save from an older version gets 409 with the current settings. Bills print `shop.notice` (else `V1_NOTICE`). The desk loads its Oil Change lines from `/api/oil-change` (none: no button).
5. **d32b467 and 0f9a4fe, pages that name their shop.** `/api/me` adds `shop: { slug, name }`; `name` is the settings name, or `shops.name` while that is blank. The desk (on its own line from 600 px up, hidden below so the phone header stays 3 rows), the technician's phone and the React app's header show it, and the React app's tab titles end in ` · <shop name>`. The last v1 wording went (list below); `wording.spec` also scans the server's own sign-in and setup pages (`apps/api/src/http/pages.ts`). The desk retries a failed Oil Change load from its poll; the Logo section follows settings reloaded after a 409. 0f9a4fe gives `/api/me` and the tax report one shop name (`SettingsStore.shop(q)`), and the React header follows a rename.
6. **The final-review fixes (the last commit).**
   - A server whose `SHOP_ROOT` still holds `shop-settings.json`, `parts.csv` or `logo.*` warns once at start, naming them: "… are no longer read; load them into the shop with shop-setup." It still starts. The repo root has `parts.csv`, so a dev server started there prints this warning.
   - `shop-setup` refuses a logo whose bytes aren't the image its name says. It shares the upload's check (`apps/api/src/settings/logo.ts`).
   - A catalog row's `description` may be at most 200 characters and its `aliases` field at most 500, else `row <n>: description too long` / `aliases too long`.
   - `/api/oil-change` also gives the shop's `rule`. The desk words what a bill adds from it: "shop supplies and tax", "tax", "shop supplies" or nothing.
   - The Shop settings page's rule text leaves supplies out of the taxed and untaxed lists when the shop has none.

**Settings and the catalog are no longer files.** The server reads no `shop-settings.json`, `parts.csv` or `logo.*` (only `vehicles.json` is still a file, the same for every shop). The owner sets a shop up with `node shop-web/apps/api/dist/main.js shop-setup --shop <slug> <folder>` (as the app role, `DATABASE_URL`, one transaction). The folder holds a `shop-settings.json` in v1's format plus the new keys, the first of `logo.png`, `logo.jpg`, `logo.jpeg` or `logo.svg`, and a `parts.csv` in v1's format, which replaces the whole catalog. A missing key or file leaves its setting as it is, and any bad key or file fails the whole run, naming it, with nothing written. v1's `invomaxDir`, `backupTargets` and `ownBilling` are ignored; another unknown key is warned about. A made-up example:

```json
{
  "shop": { "name": "MADE-UP MOTORS", "address": ["1 TEST RD", "NOWHERE, ST 00000"], "phone": "(555)010-0042", "hours": "MON-FRI 8-5" },
  "technicianNames": ["TEST TECH ONE"],
  "billNotice": "MADE-UP NOTICE PRINTED ON EVERY BILL.",
  "oilChange": [{ "kind": "labor", "desc": "OIL CHANGE", "qty": 1, "price": null, "labor": null }],
  "firstInvoiceNo": 2000000,
  "taxRule": { "taxRatePercent": 6, "taxLabor": false, "taxSupplies": true, "suppliesPercent": 5, "suppliesCapDollars": 20 }
}
```

**Shop 1's own values, for its setup file in phase 7:** `billNotice` is `V1_NOTICE` (`DAILY STORAGE 24HRS AFTER JOB DONE $135.00. BY SIGNING I WILL NOT DISPUTE THE CHARGES.`). `oilChange` is `[{kind:'labor',desc:'OIL CHANGE',qty:1,price:null,labor:null},{kind:'part',desc:'OIL FILTER',qty:1,price:19.99,labor:null},{kind:'part',desc:'FULLY SYNTHETIC OIL',qty:5,price:12.99,labor:null}]`. `taxRule` is `SHOP1_RULE`, which is `{taxRatePercent: 6, taxLabor: false, taxSupplies: true, suppliesPercent: 5, suppliesCapDollars: 20}` in the file. The header, the technician names, the logo and `parts.csv` come from shop 1's v1 files.

**A shop with no settings** (every shop until the owner runs `shop-setup`) has a blank header, no technician names, no notice, no Oil Change button, first number 1000000 and `SHOP1_RULE`. It can bill.

**Deliberate changes from `main` in phase 3:**

- The job-map error says "job must be a catalog code or ignore" (was "a parts.csv code"): the catalog is no longer a file (Ruling 10).
- The admin app's `STORAGE_NOTICE` is now `@shop/domain`'s `V1_NOTICE`, printed only for a bill whose snapshot has no notice (made before phase 3). New bills print the shop's own notice, or none when it is blank.
- Estimates print no storage notice, as in v1 (Ruling 11).
- `shop-setup` fails the whole run on any bad key, including one bad technician name, where v1 loaded the file with a warning (Ruling 5).
- v1's `1e2` and `1_000` price forms in `parts.csv` are refused: plain decimals only (Ruling 8).
- Hints keep the uploaded file's order, and a repeated code keeps its first position (migration 006).
- The tax report's taxable amount for our bills is now `taxedCents` under the bill's frozen rule, where `main` worked it back from the tax. So a tiny `SHOP1_RULE` bill whose tax rounds to $0 shows a few cents taxable where `main` showed 0. A 0% shop shows taxable amounts with no tax.
- A confirmed first invoice number may be below `firstInvoiceNo`: only the proposal honours the setting. Phase 6 should decide whether confirming checks it too.
- Wording: "Couldn't reach the server", "Prices changed on another device — check the lines before you bill.", "Billed in the old system.", "Ready to bill" (desk banner and technician tag), "The server had a problem (N).", "Unexpected reply from the server."; the technician-edit note lost "If it's already billed on the shop PC, fix it there too."; the job picker says "Could not look up the parts list."; the first-run setup page says "Type the setup code from setup_code.txt on the server." e2e `wording.spec` checks that no page says "shop PC" or "Sent to billing".

## What phase 6 must know (from phase 3)

- **Only the owner sets the rule and the first invoice number.** Today that is `shop-setup`; the owner console (phase 6) should call `SettingsStore.setOwnerFields(q, fields, at)` in the shop's transaction. It takes any subset of `rule`, `firstInvoiceNo` and the admin's fields, and throws `Conflict` if the row changed in between. `PUT /api/settings` refuses `rule`, `firstInvoiceNo` and unknown keys with a 400.
- **The settings, logo, catalog CSV and Oil Change routes are admin-only.** A technician gets 403. A technician still reads hints (`GET /api/catalog`) and `/api/me`.
- **`/api/me`'s `shop.slug` and `shop.name`** come from the session's shop. One process serves every shop (phase 4), and the pages take the shop's name from `/api/me`.
- **One shop name everywhere:** `SettingsStore.shop(q)` gives `{ slug, name }`, with the settings name trimmed, else `shops.name`. `/api/me` and the tax report's `shop` both use it. The React app refetches `/api/me` after Shop settings saves or reloads after a 409, so its header and tab title follow a rename.

## Left open from phase 3's reviews (minor)

- The CSV download (`GET /api/catalog/csv`) has no spreadsheet-formula guard: a code or description starting with `=`, `+`, `-` or `@` goes out as typed.
- `DELETE /api/settings/logo` and `GET /api/oil-change` skip `validRequest` (they take no parameters or body).
- The logo upload's SVG sniff is a sanity check, not a security boundary; the no-script CSP and `nosniff` on `/shop-logo` are what keep an SVG from running.
- `shop-setup` rewrites the catalog even when `parts.csv` is unchanged (it reports "nothing changed", but writes).
- `catalog.key()` hashes the catalog with `md5` on every job-groups request.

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

**Per-shop values left as v1 has them, for phase 3 to make shop settings** (all done in phase 3; kept as a record):

- *(done: the settings name)* **The shop name on the tax report:** `GET /api/reports/tax` returned `config.shopInfo.name`, one per server process.
- *(done: each bill freezes its shop's rule and its `taxable`)* **The 6% tax rate:** the default of `taxableCents` (`libs/domain/src/bill.ts`) and the `0.06::float8` given to our bills and typed finals in `taxreport.ts` (old bills carry their own `tax_rate`). `billAmounts`' rate and supplies rule are phase 3's anyway.
- *(done: the shop's `billNotice`; the old text is `V1_NOTICE` in `@shop/domain`)* **The $135 storage fee:** was `STORAGE_NOTICE` in `apps/admin-app/src/print/billText.ts`, printed on every bill.
- *(done: the shop's `oilChange`, from `/api/oil-change`)* **Oil Change's three lines:** were `OIL_CHANGE` in `web/admin.html` (OIL CHANGE with its labor blank, OIL FILTER $19.99, 5 x FULLY SYNTHETIC OIL $12.99), the owner's prices.
- *(done: phase 3's wording pass; the code names stay)* **What still names InvoMax:** no page text does (e2e `wording.spec` checks it; the tax report's `*` rows say "Billed in the old system"), but code still does: `BillDetail`'s `InvoMaxBill`, the `invomax` source value and `im` keys, and comments in `admin.html`, `TaxReport.tsx`, `JobMapping.tsx` and `billText.ts`. All kept as `main` has them; the wording pass is phase 3's, with the phase 3 wording list below.
- *(done: it stays 3 rows; the shop name is hidden below 600 px)* **The 375px header is now 3 rows** (above). Phase 3's header work should decide whether that stays.

## The single sign-in shop, until phase 4

*(All three done or replaced in phase 4, above, except that shops are still added by hand: kept as a record.)*

- **The sign-in pages, `/setup` and the `admin` command serve one shop:** `MYOPIC_SHOP` (a slug, default `shop-1`). A session records its shop, and every request after sign-in takes its shop from the session. One server process therefore signs in to one shop. E2E runs several servers on one database, each with its own `MYOPIC_SHOP`.
- **Sign-in lockouts stay in memory, keyed by name only** (not by shop), as the plan decided. One shop's failed sign-ins can lock the same name at another shop served by the same process, until that process restarts. Phase 4 replaces passwords and PINs with Google sign-in and rate limits in the database.
- **Shops are added by hand** (`INSERT INTO shops` as the owner; `shop-web/README.md` shows it) until the owner console (phase 6). The setup code (`setup_code.txt`) is one file per server, for its sign-in shop.

## Adding tables, routes and migrations (written for phase 3, true for every phase)

- *(done in phase 3)* **Settings and the catalog were files, one per server process:** `shop-settings.json`, `parts.csv` and `vehicles.json`. Phase 3 moved the first two into per-shop tables; `vehicles.json` is still one file for every shop.
- **A new shop table** needs `shop_id` first in its primary and unique keys, `walled(...)` (RLS enabled and forced, grants to the app role) and a place in `SHOP_TABLES`. `apps/api/test/rls.spec.ts` fails until it has a sample row there and its grants are in `PLANNED`, and the isolation suite snapshots every table in `SHOP_TABLES`.
- **A sensitive route** takes `sensitive()` as its first guard and `SENSITIVE` on its `shopRoute`; every change writes its entry with `ctx.audit` in the same transaction.
- **A new route** is called by the isolation suite as soon as it is in `openapi.yaml`. A new kind of path parameter fails the suite until `pathValues` in `isolation.spec.ts` gives shop B's values for it; a new query parameter that names a customer or a bill belongs in its `QUERY` list.
- **Migrations are append-only:** add one to `MIGRATIONS`, never edit a shipped one. Run `migrate` (as the owner) before starting a server on the new code.

## What phase 7 (loading shop 1) must know

- **Load shop 1's `tickets.db` and `invomax.db` into Postgres** under shop 1's `shop_id`. Ticket ids stay as they are (they are printed and linked). Then set `shop_counters.next_ticket` past the highest ticket id, and `own_bill_counter.next_no` to tickets.db's next number, so nothing is numbered twice. There is no `users` table now: each v1 account with a Google email becomes an invite (`Invites.create`), and `shop_counters.next_user` numbers the memberships.
- **`job_map.id` is assigned by the app (`max + 1` per shop)** while the column is still `GENERATED BY DEFAULT AS IDENTITY`. A load must set every id explicitly (from tickets.db) and must not rely on the column default: the identity sequence is never advanced by the app, so a default id would collide with the app's numbering.
- **`own_bill_deletions.seq` is `GENERATED ALWAYS`:** insert the deletions in tickets.db's rowid order so `seq` keeps their order.
- **jsonb can't hold NUL or unpaired surrogates**, which SQLite stored. The loader must find such tickets and decide what to do with them (the API now refuses them with a 400).
- **Old bills:** `legacy_invoices.plate_norm` and `phone` are derived columns; fill them as `seedLegacy` does (`@shop/pg-testing`, `libs/pg-testing/src/legacy.ts`), and check the file has v1's `plate_norm` column before trusting it (see phase 1's note below). Sessions are not loaded: everyone signs in again.

## Left open from phase 2's reviews (minor)

- Bill history's count and page are two statements in one READ COMMITTED transaction, so a commit between them can make `total` disagree with the rows for that request.
- The job index cache is unbounded per shop, and two cold requests for one shop both build it.
- *(done in phase 4: passwords, the lockout and `sessionFor` are gone; every sign-in prunes)* The own-password re-sign-in skips the client lockout. A session made that way (`sessionFor`) doesn't prune expired sessions; logins do.
- A test database leaks if `makeServer` throws after `freshDb()`; `prepareTemplate` doesn't update an existing `myopic_app` role.
- An `onCommit` callback that throws leaves the held reply unsent, so the request hangs. Today's only callback can't throw; wrap callbacks in try/catch and log them before phase 3 adds more.
- *(done in phase 4: `signInTo` in `signin/routes.ts` catches and logs it; it still covers all shops in one no-shop transaction)* The expired-session prune in `login` is unguarded, so a lock or connection error there fails the sign-in. Wrap it in try/catch and log it in phase 4. It still covers all shops in one no-shop transaction.
- `isolation.spec`'s bare 4-digit cent markers could flag a 4-digit run in shop A's replies as a leak. Tighten them if that ever happens.
- `rls.spec` checks table grants but not schema-level `CREATE` for the app role or PUBLIC. Add that check when hosting is hardened (phase 5).
- Parallel test runs against one Postgres server drop each other's `myopic_template`; a per-run template name would fix it.
- The ticket create-token, the job index and sign-in lockouts are per process. Revisit all three before running more than one app instance (phase 5). *(Phase 4: the lockouts are gone and the sign-in limit is counted in Postgres. The create-token and the job index are still per process.)*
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
- *(done in phase 3)* **Phase 3 wording list** (v1 text still on the pages): "Billed on the shop PC." (`admin.html` ~873), the `OFFLINE` text (`admin.html` ~339), three error texts in `tech.html` (~313, 367, 418), the "Sent to billing" banner, and the "shop PC" text in the technician-edit note. Also "shop PC" in the stale-ticket and prices-changed messages in `admin.html`.
- **Phase 7: WAL files.** A read-only open of the WAL-mode `invomax.db` leaves `-shm` and `-wal` files beside it. That matters on a read-only data volume.
- **Phase 7: a `tickets.db` migrated without its `invomax.db`** shows 'invomax' links with no bill side.
- *(done: `legacy_invoices` and `legacy_lines`)* **`history/bills.ts` uses unqualified `im_` table names** (`im_invoices`, `im_lines`) so either the attached file or the TEMP tables answer. tickets.db has no tables with those names; keep it that way.
- *(done: `Config` has no `db` now)* **`Config` still names the tickets database `db`**, not `ticketsDb`.
- **E2E in this container** needs a temporary, untracked Playwright config with `launchOptions.executablePath` set to the local Chromium (under `/opt/pw-browsers`) and `trace: 'off'`, because the container's Chromium build does not match Playwright's. CI installs its own browser. Delete the config before committing. E2E also needs `TEST_DATABASE_URL`: its global setup makes a fresh database with the run's shops, seeds the main shop's old bills, and starts the built server with `DATABASE_URL`.
- Checks were run on Node 22 here; CI pins Node 26.
- Historical docs (`HANDOFF.md`, older plans and specs) still describe `@shop/invomax`, Python and the shop PC. They are records, not edited.
