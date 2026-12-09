# Hosted multi-shop service (v2) — design

**Date:** 2026-12-09. **Status:** draft, for the owner's review.
**Release:** v2, a separate release. v1 (today's `main`, running on the shop PC) keeps serving the shop, untouched, until the owner decides to switch.

## Why

1. **Data safety.** Every ticket, bill, deposit and customer now lives on one PC in the shop. Its backups are on the same disk, apart from a manual USB copy. A dead disk, a theft, a fire or ransomware could take the shop's records with it. That includes the 53,470 old InvoMax bills, which can't be rebuilt now that the shop has left InvoMax.
2. **Selling it to other shops.** The owner wants other shop locations to use the service, with each shop's data kept apart.
3. **Enterprise standards.** Shops buying it, and anyone checking on their behalf, should find what they expect from business software: strong sign-in, audit trails, encrypted off-site backups with tested restores, monitoring, a controlled release process, and written security and recovery documents.

## Decisions already made by the owner (2026-12-09)

- **One hosted service in the cloud** that every shop signs in to (not an install on each shop's PC).
- **Build: option 1.** One shared Postgres database, every shop-owned row tagged with its shop and walled off by Postgres row-level security, on a managed host.
- **No InvoMax.** Nothing in v2 reads, writes or imports InvoMax. The Ollama photo reading and the InvoMax data entry are no longer used.
- **The original shop's InvoMax records stay searchable** in that shop's Bill history, as read-only history. The owner has no other way to see them now.
- **The owner sets up each new shop by hand.** No self-signup and no in-app payments in this release; shops are billed outside the app.
- **A separate release.** v2 must not interrupt the shop's daily work while it's built.

## Goals

- A hosted service where the original shop (shop 1) and new shops each work in their own walled-off space: tickets, technicians, deposits, our own bills and printing, bill history, price suggestions, and the phone pages for technicians.
- **No data loss:** point-in-time recovery, encrypted off-site copies on a second provider, and a restore that has actually been tested.
- **Stronger sign-in:**
  - Admins need a second factor: a passkey, or an authenticator-app code.
  - Technicians keep quick PINs, but only on phones an admin has approved.
  - Every sign-in and every change is in an audit log.
- **An owner console** where the owner creates a shop, sets its details and invites its first admin.
- **Shop 1 moves over with all its data,** InvoMax history included, after a rehearsal. The v1 PC stays as a fallback.
- **Run by one person:** managed services, automatic restarts, alerts to the owner's phone, and no servers to patch by hand.

## Non-goals (this release)

- Self-signup, card payments, plans or usage limits.
- Single sign-on (SAML/OIDC) for shops' own identity systems.
- An actual SOC 2 or similar audit. v2 is built so one could pass later; the audit itself is a business decision.
- Rewriting the pages. `web/admin.html`, `web/tech.html` and the React admin app stay; they only become aware of which shop they're in.
- The inspection report. It keeps running on the shop PC from the v1 checkout (`phone.py`, `inspect.` hostname). A cloud version needs a cloud text-recognition service; that's a later decision.
- Native phone apps.
- Contracts, terms of service and a privacy policy. The owner needs a lawyer for those. v2 supplies the technical facts they depend on: where data lives, how long it's kept and how it's deleted.

## Anti-goals (would make v2 a failure even if it works)

- **Interrupting the shop:**
  - v2 work stops or breaks v1.
  - The cutover loses a working day.
  - Technicians are locked out mid-job.
- **One shop ever seeing another shop's data,** through the app, an API call, a log, an export or a support action.
- **Losing or altering shop 1's history,** our bills or the InvoMax records. Totals must match to the cent after migration.
- **A system the owner can't run alone:**
  - It needs constant attention, manual server upkeep, or knowledge only the builder has.
  - Its monthly cost grows faster than the shops paying for it.

## Constraints

- One person (the owner) runs it. The owner can follow written steps but isn't a full-time operator.
- Start-up cost of about $50–150 a month for the first few shops.
- Customer data (names, phones, plates, VINs) must never go into logs, error reports, test fixtures or anywhere outside production and its backups.
- Existing stack: TypeScript, Express 5, Nx monorepo, OpenAPI with Orval, React 19, Jest, Vitest, Playwright and GitHub Actions. Build on it.
- Phones on shop floors: sign-in must work on a shared or greasy phone in seconds.

## Approaches considered

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| 1 | One shared Postgres, `shop_id` on every row, row-level security; managed host | Biggest rewrite (SQLite to Postgres); standard and defensible; one database to back up and change | **Chosen by the owner** |
| 2 | One SQLite file per shop on a hosted SQLite service | Least code change, strong isolation; backups, migrations and monitoring happen N times; fewer providers; harder to defend in a review | Not chosen |
| 3 | Full AWS (load balancer, RDS, Cognito, Terraform) | Most "by the book"; several times the cost and work for one person | Later, if there are dozens of shops; option 1 moves there smoothly |

**Sign-in, decided with the approach (the builder's call, accepted by the owner):**
- Keep our own sign-in, scoped to each shop. Hosted identity services (Auth0, Clerk) handle shared-phone PINs poorly and charge per user.

## Design

### 1. Two release lines

- **v1 = `main`.** It stays what the shop PC runs. Only urgent fixes go there, and each is merged forward into v2.
- **v2 = a long-lived branch `v2`**, cut from `main` today. All v2 work goes there through reviewed pull requests. v2 never deploys to the shop PC.
- **v2 deploys to its own cloud environments** (staging, then production). It uses its own domain and never `shop.japaneseautoservice1.com`, until the cutover (section 9).
- **v1's CI stays as it is.** v2 gets its own CI (section 7).

### 2. What v2 removes

- **Python:**
  - Removed: `app.py`, `invomax.py`, `recipes.py`, `probe.py`, `read.py`, `ocr.py`, `draft.py`, `prices.py`, `shopwin.py`, `shop.py`, `tickets.py`, `accounts.py`, `vehicles.py`, and their `.bat` files and tests.
  - The inspection files (`inspection.py`, `phone.py`, `pinweb.py`, `report.py`, `report_template.docx`) leave the v2 tree too. They keep running from the v1 checkout on the PC.
- **InvoMax and PC-only code:**
  - `libs/invomax` (Btrieve decoding), `apps/api/src/invomax/`, the import and its nightly run.
  - `upkeep` import and copy-backups, `backup.ts`, `restore`, and `copy-backups`.
  - The parity guard and `PARITY`.
  - `start-shop.bat`, `tools/run-shop.cmd` and the Cloudflare tunnel setup.
- **Helpers that came from `@shop/invomax`** and are still needed (`normalPlate`, `phoneDigits`, `GENERIC_CODES`) move into `@shop/domain`.
- **Links to InvoMax bills:**
  - v2 can't create new `invomax` links.
  - Existing links for shop 1 are kept, so its history still pairs tickets with their old bills.

### 3. Data model

- **Database:** managed Postgres (version 16+), one database.
- **The `shop_id` column:**
  - Every shop-owned table has `shop_id NOT NULL` referencing `shops`.
  - It's the first column of every primary key and unique key. For example, ticket numbers and invoice numbers are unique per shop, not globally.
- **New tables:**
  - **`shops`:** id, short slug, display name, status (active, suspended or closed), created.
  - **`shop_settings`:** one row per shop:
    - Bill header: name, address lines, phone, hours and logo (stored as bytes, size-limited).
    - First invoice number and names-only technicians.
    - **Tax and supplies rule.** Today `bill.ts` hard-codes it: tax is 6% of parts plus supplies, labor is untaxed, and supplies are 5% of parts plus labor, capped at $20. In v2 it becomes a per-shop rule (the builder's call, so shops in other states fit):
      - The tax rate.
      - Whether labor is taxed, and whether supplies are taxed.
      - The supplies percent and cap, or no supplies charge at all.
      - Shop 1 keeps exactly today's rule.
      - Each bill's snapshot freezes the rule it was made with, so reprints never change.
  - **`parts_catalog`:** each shop's parts list, replacing `parts.csv`. Shop 1 gets today's `parts.csv`. An admin can upload a CSV.
  - **`devices`:** technician phones an admin approved (section 4).
  - **`audit_log`:** append-only (section 4).
- **Tables carried over from SQLite, each with `shop_id` added:**
  - `tickets`: `data` becomes `jsonb`; `status` and the update time become real indexed columns.
  - `users` and `sessions`.
  - `invoice_finals`, `invoice_unlinked`, `own_bill_revisions`, `own_bill_counter` and `own_bill_deletions`.
  - `job_map`.
  - Ticket JSON is kept as-is for this release. Splitting it into proper columns is left for later.
- **Old InvoMax bills:**
  - `im_invoices` and `im_lines` become `legacy_invoices` and `legacy_lines`, with `shop_id` and a `source` (`'invomax'`). Only shop 1 has rows. They're read-only: no route writes them.
  - Bill history, price suggestions and job mapping read them for whichever shop has them. A new shop simply has none.
- **`vehicles.json`** (year, make and model lists from NHTSA) stays a shared file in the build: it's public data, not shop data.

### 4. Isolation: one shop never sees another's data

- **Two database roles:**
  - The app connects as a role that doesn't own the tables and can't bypass row-level security.
  - Migrations run as a separate owner role.
- **Every shop-owned table has row-level security** with a policy of `shop_id = current_setting('app.shop_id')::int`, for both reading and writing.
- **Each request runs in one transaction.**
  - It starts with `SET LOCAL app.shop_id = <the signed-in user's shop>`.
  - A request with no shop sets nothing, and the policy then returns no rows.
  - The shop always comes from the session, never from the URL or the request body.
- **Owner-console work** (creating shops, listing them) runs as a separate role that can touch `shops`, `shop_settings`, invites and the audit log. It may also list a shop's admin accounts (names and status only) and reset an admin's second factor. It never sees tickets, bills or customers.
- **Support access** (the owner looking at a shop's data to help them) isn't built in this release. If it's added later, it's opt-in by that shop's admin, time-limited and audited.
- **Tests:**
  - A suite runs every API route as a user of shop A against data of shop B and expects nothing back. It runs in CI.
  - A database test checks that every table with a `shop_id` column has row-level security turned on and forced.

### 5. Sign-in and accounts

- **One product domain** (to be named by the owner). Each shop gets a subdomain, `<slug>.<domain>`, and the owner console is `console.<domain>`. Cookies are host-only (`__Host-` prefix), so a session for one shop is never sent to another shop's address. The builder's call; a shop code on a single sign-in page would also work, but subdomains give isolation at the browser level for free.
- **Shop admins:**
  - Username and password: at least 12 characters, checked against a bundled list of common and breached passwords.
  - **A second factor is required:** a passkey (WebAuthn: Face ID, Touch ID, Windows Hello or a security key), or a 6-digit authenticator-app code (TOTP).
  - Ten one-time recovery codes are shown once at enrolment.
  - Another admin of the same shop, or the owner through the console, can reset a lost factor. Either way it's audited, and the admin re-enrols at next sign-in.
- **Technicians:**
  - **Approving a phone:**
    - A phone must first be approved: an admin clicks "Add a phone" and gets a one-time code (8 characters, valid 10 minutes). The technician types it on their phone.
    - The phone then holds a long-lived device token: hashed in `devices`, in a host-only cookie, and revocable from the admin screen.
  - **Signing in:**
    - On an approved phone, the technician picks their name and types their PIN, as today.
    - Without an approved phone, a PIN sign-in is refused.
- **Passwords and PINs are hashed with Argon2id.** Migrated PBKDF2 hashes from v1 are accepted once and re-hashed with Argon2id at that sign-in. A migrated admin whose password doesn't meet v2's rules (v1 allowed 10 characters) chooses a new one at that first sign-in, in the same step as enrolling the second factor. Technician PINs carry over unchanged. (The builder's call.)
- **Sessions:**
  - The current model stays: a random token, stored only as a hash, in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie.
  - Admin sessions end after 12 hours or 2 hours idle; technician sessions after 14 days on an approved phone.
  - Changing users, factors, devices or shop settings, and deleting bills, asks for the second factor again if it's older than 15 minutes.
- **Lockouts:** the current rules (per name, per connection, per day) stay, but live in Postgres, so they hold across server instances and restarts.
- **The owner console** has one or more platform-owner accounts. They always need a passkey, and nothing in the console works without one.
- **The audit log** is append-only. The app role can insert but never update or delete. Each entry records shop, who, what, when, the IP address and the affected record id, never customer data.
  - **What's recorded:** sign-ins (good and failed); changes to users, factors and devices; ticket create, change, delete and restore; deposits; bill approve, fix and delete; settings changes; data exports; and every owner-console action.
  - Shop admins can read their own shop's log. It's kept 2 years.
- **Unchanged web security:** the current security headers, Origin and `Sec-Fetch-Site` checks, request-size limits and HTML escaping in `http/security.ts` stay. The CSP stays strict. No third-party scripts load on the pages; the passkey code is bundled.

### 6. Hosting and data safety

- **Provider (the builder's call, the owner may override):** Render for the app (containers, 2 instances, zero-downtime deploys, US region) and Render's managed Postgres with point-in-time recovery. Any host with the same features works. Requirements:
  - Managed Postgres with point-in-time recovery for at least 7 days.
  - Encryption at rest.
  - A private network between app and database.
  - Secret storage.
  - A SOC 2 report available.
- **Environments:** staging and production, the same setup, separate databases and secrets. Staging uses real subdomains (`<slug>.staging.<domain>`), so cookies, subdomains and passkeys are tested the way production uses them.
  - Staging never holds real customer data.
  - Seed and test data are made up, as the repo already requires.
- **Off-site backups:**
  - A nightly encrypted `pg_dump` goes to object storage at a **different provider** (for example Backblaze B2 or AWS S3) with object lock: copies can't be deleted or changed for 35 days, even with stolen credentials.
  - Monthly copies are kept for 12 months.
  - This protects against losing the hosting account itself.
- **Restore drill:**
  - A written runbook covers restoring to a point in time and restoring from the off-site dump.
  - The builder performs both once before cutover, and the owner once with the runbook.
  - After that, quarterly, logged in the repo.
- **Restoring one shop:** point-in-time recovery rolls back every shop at once, so it's only for whole-service problems. To repair one shop (mistaken deletes, bad data), a tool loads the chosen backup into a scratch database and replaces only that shop's rows, in one transaction, audited. It's in the runbook and the restore drill. (The builder's call.)
- **Targets:** at most 5 minutes of data lost (point-in-time recovery), and the service back within 4 hours in the worst case (from the off-site dump).
- **Monitoring and alerts:**
  - An uptime check on each environment.
  - Error tracking (for example Sentry) with customer data scrubbed before sending.
  - Alerts to the owner by email and phone push for: down, error spike, backup failed, or disk or connections near their limits.
- **Logs** stay one line per request with no customer data, as `http/log.ts` does today, now in JSON with request id and shop id.
- **Secrets** live only in the host's secret store. None are in the repo; CI secret scanning is on.
- **Exporting and deleting a shop's data:**
  - A shop admin can download a full export of their shop (JSON plus CSV) at any time; it's audited.
  - When a shop leaves, the owner closes it in the console. Its data is deleted after a 30-day grace period, and its backups age out on their normal schedule (documented).

### 7. Building and shipping v2

- **Migrations:** versioned SQL files, forward-only, run automatically on deploy before the new code takes traffic. The tool is the builder's call.
- **CI for v2** (GitHub Actions, Linux):
  - Lint, typecheck, unit and API tests against a real Postgres service container, the isolation suite, Playwright page tests and the container build.
  - Dependency updates (Dependabot), `npm audit` at high severity and CodeQL.
  - A failing check blocks merge into `v2`.
- **Deploys:**
  - Merging to `v2` deploys to staging.
  - Production deploys are a manual promotion of the same image.
  - The previous image stays available for a one-click rollback.
- **Branch protection on `v2` and `main`:** pull requests only, checks required, no force-push.

### 8. Owner console

- At `console.<domain>`, passkey required.
- **Lists shops:** status, admins, last activity, database size (no customer data).
- **Creates a shop:** slug, name, bill header, tax rate and supplies rule, and first invoice number.
  - It then sends the first admin a one-time invite link (24 hours; it replaces v1's `setup_code.txt`). The admin sets their password and second factor there.
  - The owner sends that link by email or text by hand. The app doesn't send email in this release.
- **Suspends, reactivates or closes a shop.** Suspended: nobody in it can sign in, and data is kept. Closed: see section 6.
- **Resets a shop admin's second factor** (audited, see section 5).

### 9. Moving shop 1 (cutover)

1. **Migration tool:** a command that reads a copy of v1's `tickets.db` and `invomax.db` and loads them into Postgres as shop 1.
   - Users, password hashes and sessions are carried over. Sessions are dropped at cutover, so everyone signs in once.
   - It also loads tickets, our bills and their revisions, links, deletions, the job map, `parts.csv`, `shop-settings.json` and the InvoMax history.
2. **The tool checks its own work** and prints a report:
   - Row counts per table.
   - The sum of every bill's total, tax and deposits.
   - The highest invoice number, and spot-checks of 20 random bills and 20 random InvoMax bills field by field.
   - Any difference fails the run.
3. **Rehearsal:** with the owner's OK, run the tool against a fresh copy into the **production** database before go-live. Staging never gets real data. Then the owner checks Bill history, a few tickets and a reprint, and the rehearsal data is wiped.
4. **Cutover:**
   - **Timing:** an evening the owner picks, after closing.
   - **Freeze:** stop v1's shop server with the inspection report left running, and take a final v1 backup.
   - **Import and check:** run the tool, check the report and set up the admin's second factor.
   - **Phones:** approve each technician's phone (a few minutes each, done by the admin).
   - **Switch:** point `shop.japaneseautoservice1.com` at the cloud service (DNS in Cloudflare), or hand out the new address.
5. **Fallback:**
   - For 30 days the v1 PC and its last `tickets.db` stay as they are.
   - If v2 fails badly in the first days, the owner can restart v1 with `start-shop.bat`. Any tickets made in v2 meanwhile would need re-typing, so the runbook names the cut-off.
   - After 30 days, the PC runs only the inspection report (`phone.bat`), and the `shop.` tunnel route is removed.
6. **Before the cutover:** the owner copies the PC's `backups` folder to a USB drive kept off-site, now and until the cutover. This needs no code.

### 10. Documents v2 ships with (in `docs/`)

- **Security overview:** what's stored, where, how it's encrypted, who can reach it, sign-in, isolation, logging and backups. Written for a shop owner or their IT person.
- **Runbooks:** deploy and roll back, restore (both kinds), rotate a secret, add a shop, close a shop, and handle a lost admin factor.
- **An incident response checklist:** what to do in the first hour if a breach is suspected, including who to tell.
- **A data inventory:** each table, what personal data it holds, and how long it's kept.

### 11. Order of work

Each phase gets its own plan and review, and ships to staging when done.

1. **Cut the `v2` branch.** Remove the code in section 2. CI on Linux is green.
2. **Move to Postgres with `shop_id` and row-level security.** The full current test suite passes against Postgres, plus the isolation suite.
3. **Per-shop settings, catalog, and tax and supplies rules.** Shop-aware pages and subdomains.
4. **Sign-in:** Argon2id, admin second factor, approved phones, re-check for sensitive actions, lockouts in the database, and the audit log.
5. **Hosting:** staging and production, off-site backups, monitoring and alerts, the deploy pipeline, and the restore drill.
6. **The owner console and the shop export.**
7. **The migration tool and shop 1 rehearsal.** The documents in section 10.
8. **Cutover of shop 1,** on the owner's go.
9. **First new shop.**

## Left to the builder

- **Libraries:** the migration tool, the Postgres client and query layer, the WebAuthn library, the TOTP library and the Argon2 implementation (Node's built-in one if it's available in the Node version used, else a maintained package).
- **Database details:** exact table and column names, indexes, and how ticket JSON is indexed for search.
- **Wording:** the console screens and the sign-in pages, following the existing pages' style and wording rules ("Technician", capitals, no "InvoMax" on pages except for shop 1's old bills, which are labelled "Old bills").
- **Alerts:** the error-tracking and uptime services, as long as customer data is scrubbed.
- **Request handling:** how the request-scoped transaction is wired into Express.

## Open for the owner

- **The product's name and domain** (needed before section 5 can go live; staging can use the host's default address).
