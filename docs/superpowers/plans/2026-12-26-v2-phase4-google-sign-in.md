# Myopic v2 phase 4: Google sign-in, invites, passkeys, audit log — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace v1's names, passwords, PINs and setup codes with "Continue with Google" at one address for every shop. Add:

- invite-only memberships, with a shop picker for a person in more than one shop;
- admin passkeys that confirm sensitive actions;
- an append-only audit log;
- sign-in rate limits held in Postgres;
- the installable app with Myopic's name and logo.

**Architecture:**

- **New tables:** shared `people` (Google `sub`), walled `memberships`, `invites` and `passkeys`, and an `audit_log` the app can only insert into and read. Two platform tables, `signins` (pending OpenID Connect flows) and `rate_limits`.
- **Looking up a person's shops:** finding someone's memberships and invites before any shop is chosen uses the same pattern as `sessions` in migration 004. With no shop set, a row is visible only when it matches the transaction-local `app.person_id` or `app.email` that `Db.withPerson` sets.
- **Libraries:**
  - Sign-in uses `openid-client` (v6): authorization code flow with PKCE, `state` and `nonce`.
  - Passkeys use `@simplewebauthn/server` (v13) on the server and `@simplewebauthn/browser` bundled into the React app.
  - Tests run against a fake Google, a small OpenID Connect issuer in a new `@shop/oidc-testing` library, and a software passkey in the same library. The real token and passkey checks run in every test.

**Tech Stack:** TypeScript, Express 5, `pg`, `openid-client`, `@simplewebauthn/server` and `/browser`, `jose` (test issuer), Nx, OpenAPI + Orval, React 19, Jest, Vitest, Playwright, Postgres 16.

**Spec:** `docs/superpowers/specs/2026-12-09-hosted-multi-shop-design.md`: §5 (all of it), §4 (isolation and the audit log's role), §11 step 4, "Left to the builder" (libraries, wording). Read `docs/superpowers/V2-HANDOFF.md` first, especially "The single sign-in shop, until phase 4" and the parked items it names for phase 4.

## Global Constraints

- **Branch:** work on `claude/friendly-johnson-lfr2ev`, based on `v2` at `879f92f`. Never touch `main`.
- **Migrations are append-only:**
  - Add `007_sign_in` (Task 1) and `008_passwords_gone` (Task 2).
  - Never edit 001–006.
  - Every new shop table has `shop_id` first in its primary key, `walled` (or the documented variant), a place in `SHOP_TABLES`, an `rls.spec` sample row and grants, and shop B markers in `isolation.spec`.
- **Where the shop id comes from:**
  - The session, set when the person chose the shop;
  - or the CLI's `--shop <slug>`.

  Never from the URL, the body, or the Google token.
- **Who a person is:** Google's `sub`. The email must have `email_verified: true`. Scopes are exactly `openid email profile`.
- **Joining is by invite only.** A Google sign-in with no membership and no live invite gets exactly "You don't have access. Ask your shop admin to invite you." and nothing is created.
  - Invites last 7 days and can be withdrawn.
  - The first sign-in whose email (compared case-insensitively, trimmed) matches a live invite accepts it, links the `sub` and makes the membership.
- **v2.0 is admins only.** `MYOPIC_TECH_SIGNIN` defaults to `off`. While it is off:
  - inviting a Technician is refused with 400;
  - a technician membership can't sign in;
  - `/tech` and the technician-only API routes return 404.

  With `on`, technicians sign in with Google exactly as admins do and are never asked for a passkey. The tests run the technician flows with it `on`, so that code stays tested.
- **Sessions:**
  - The token is random and stored only as a hash.
  - The cookie is `HttpOnly; SameSite=Lax; Path=/`, named `__Host-myopic` with `Secure` when `APP_ORIGIN` is `https://…`, and `myopic` without `Secure` otherwise (local runs and e2e on `http://127.0.0.1`).
  - Admin sessions end 12 hours after sign-in or after 2 hours idle; technician sessions last 30 days, sliding.
  - Removing a person, changing their role, or suspending their shop ends their sessions at once.
- **Passkeys:** an admin with no passkey can reach only the enrol page and its API, `/api/me` and sign-out. A sensitive action needs a passkey confirmation within the last 15 minutes. These are:
  - people: invite, withdraw, remove, role change, passkey reset;
  - `PUT /api/settings`, logo PUT/DELETE, `PUT /api/catalog/csv`;
  - delete or fix a bill;
  - reading the audit log.

  Without a recent confirmation they answer 401 `{ "error": "confirm" }`.
- **Rate limits:** `GET /auth/google/start` and `GET /auth/google/callback` allow 20 requests per 5 minutes per client address, counted in Postgres. The 21st gets 429 and the page "Too many sign-in attempts. Wait a few minutes and try again."
- **The audit log is append-only:**
  - The app role has `SELECT, INSERT` only.
  - An entry holds `shop_id` (NULL for a refused sign-in with no shop), `at`, `actor`, `action`, `target`, `ip` and `detail`.
  - `detail` holds ids, numbers and field names only, never customer names, phones, plates, VINs, emails of customers, or ticket text.
  - Admins read their own shop's entries.
- **Environment:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_ORIGIN` (for example `https://app.example.com`), `OIDC_ISSUER` (default `https://accounts.google.com`; the tests point it at the fake) and `MYOPIC_TECH_SIGNIN`.
  - Without the Google values, the server still starts and the sign-in screen says "Sign-in isn't set up yet."
  - No real client id, secret, email or domain goes into the repo.
- **Removed:** `MYOPIC_SHOP` and the single sign-in shop, password and PIN hashing, setup codes and `setup_code.txt`, the lockouts, `/login/admin`, `/login/tech`, `/setup`, and the `admin` CLI command (replaced by `invite`).
- **Unchanged web security:** the headers, Origin and `Sec-Fetch-Site` checks, size limits and escaping in `http/security.ts`.
  - The CSP allows Google's sign-in address only as a redirect target (`form-action` / navigation), never a script.
  - No third-party script loads on any page.
- **Data:** no customer data, real emails or real Google ids in fixtures, logs or errors. Test people are made up (`ada@example.test` and so on).
- **Full check before each task's commit** (from `shop-web/`):
  - `NX_DAEMON=false npx nx run-many -t lint typecheck test build`;
  - e2e with the temporary local-Chromium config (see V2-HANDOFF), deleted afterwards;
  - `git grep -n "node:sqlite\|@shop/invomax" -- ':!docs/superpowers'` prints nothing.

  For local Postgres, run `bash tools/pg-local.sh` and eval its export.
- **Commits end with:**
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01T8Yrfh5ccPAh6xuiPmV4uo
  ```

## Review Focus

1. **A forged or replayed Google return:** a wrong or reused `state`, a wrong `nonce`, an expired token, a token for another audience or issuer, a bad signature, or `email_verified: false`. Each gets the sign-in page with "Sign-in didn't work. Try again.", no session, and an audit entry `signin.refused`. A `state` is used once and lasts 10 minutes. Task 2 adds the tests.
2. **An invite race and an invite after its time:**
   - Two first sign-ins with the same invited email at once make exactly one membership.
   - An invite past 7 days, or withdrawn, gives the "You don't have access" page.
   - An invite for `ADA@Example.test ` matches a sign-in as `ada@example.test`.

   Task 1 tests the store, Task 2 the flow.
3. **Removing a person while they're signed in:** their next request answers 401 with no shop data. A removed person signing in again gets "You don't have access…". The admin can't remove themselves if they are the shop's last active admin (400 "A shop needs at least one admin."). Task 4 adds the tests.
4. **A sensitive action with an old or missing confirmation, and a stolen passkey assertion:**
   - Each sensitive route answers 401 `confirm` after 15 minutes.
   - An assertion for another shop's credential, a replayed assertion (counter not increased), or a challenge older than 5 minutes is refused.
   - An admin can't skip enrolment by calling the API directly.

   Task 3 adds the tests.
5. **Shop isolation through the new lookups:** with `app.person_id` set and no shop, a person sees only their own memberships and their own invites, never another person's. `audit_log` rows of shop B are never readable as shop A. The isolation suite signs in as A's admin and calls the people and audit routes with B's ids. Tasks 1 and 4 add the tests.

---

### Task 1: The sign-in schema and its stores

**Files:**
- Modify:
  - `shop-web/libs/pg/src/migrations.ts`: add `007_sign_in`.
  - `shop-web/libs/pg/src/db.ts`: add `withPerson`.
- Create: under `shop-web/apps/api/src/people/`: `people.ts`, `memberships.ts`, `invites.ts`, `passkeys.ts`, `audit.ts`, `ratelimit.ts`.
- Test: `apps/api/test/people.spec.ts` (new), `rls.spec.ts`, `isolation.spec.ts`, `pg.spec.ts`.

**Interfaces:**
- **Produces, migration 007:**
  - **`people`** (platform table): `id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY`, `sub text UNIQUE NOT NULL`, `email text NOT NULL`, `name text NOT NULL`, `created text NOT NULL`. The app role may `SELECT, INSERT, UPDATE`.
  - **`memberships`**:
    - Columns: `shop_id`, `id int` (from `shop_counters.next_user`), `person_id int NOT NULL REFERENCES people`, `role text CHECK (role IN ('admin','mechanic'))`, `active boolean NOT NULL DEFAULT true`, `created text`.
    - Keys: `PRIMARY KEY (shop_id, id)`, `UNIQUE (shop_id, person_id)`.
    - RLS: walled, plus a `SELECT` policy for when no shop is set and `person_id = NULLIF(current_setting('app.person_id', true), '')::int`.
  - **`invites`**:
    - Columns: `shop_id`, `id int GENERATED ALWAYS AS IDENTITY`, `email_norm text NOT NULL`, `role text CHECK (role IN ('admin','mechanic'))`, `invited_by int` (membership id; NULL when the CLI made it), `created text`, `expires text`, `used_at text`, `used_by int`, `withdrawn_at text`.
    - Keys: `PRIMARY KEY (shop_id, id)`.
    - RLS: walled, plus `SELECT` and `UPDATE` policies for when no shop is set and `email_norm = NULLIF(current_setting('app.email', true), '')`.
  - **`passkeys`**: `shop_id`, `membership_id int NOT NULL`, `credential_id text NOT NULL`, `public_key bytea NOT NULL`, `counter bigint NOT NULL`, `transports text[] NOT NULL DEFAULT '{}'`, `label text NOT NULL`, `created text`, `last_used text`, with `PRIMARY KEY (shop_id, credential_id)`. Walled.
  - **`audit_log`**:
    - Columns: `id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY`, `shop_id int NULL REFERENCES shops`, `at text`, `actor text`, `action text`, `target text NOT NULL DEFAULT ''`, `ip text NOT NULL DEFAULT ''`, `detail jsonb NOT NULL DEFAULT '{}'`.
    - Grants: `GRANT SELECT, INSERT` only; there is no UPDATE or DELETE policy.
    - RLS, `SELECT`: `shop_id = app.shop_id`.
    - RLS, `INSERT`: `shop_id = app.shop_id`, or `shop_id IS NULL AND app.shop_id IS NULL`.
    - It goes in a new `APPEND_ONLY` list that `rls.spec` checks: no UPDATE or DELETE grant, and that a NULL-shop row is invisible in a shop.
  - **`signins`** (platform table): `state_hash text PRIMARY KEY`, `verifier text`, `nonce text`, `expires double precision`, `person_id int NULL`, `step text CHECK (step IN ('google','choose'))`. The app role has full grants.
  - **`rate_limits`** (platform table): `key text`, `bucket text`, `count int`, `PRIMARY KEY (key, bucket)`. The app role has full grants.
  - **`sessions`** gains `person_id int`, `confirmed_at double precision`, `last_seen double precision`, all nullable here. `users` stays until Task 2.
- **Produces, `Db.withPerson(personId: number | null, email: string | null, fn)`:** one transaction that sets `app.person_id` and `app.email` and no shop.
- **Produces, stores** (all take `q` first):
  - **`People`:** `upsertBySub(q, { sub, email, name }): Promise<Person>` (updates email and name on each sign-in) and `get(q, id)`.
  - **`Memberships`:** `forPerson(q): Promise<{ shopId; id; role; active; shopName }[]>` (inside `withPerson`, active shops only); `list(q)`; `create(q, personId, role)`; `setRole(q, id, role)`; `remove(q, id)` (sets `active = false`).
  - **`Invites`:**
    - `create(q, email, role, by)` normalises the email (trim, lower-case) and refuses an unusable address with `BadInput`, or one already a member or already invited.
    - `live(q)` lists them; `withdraw(q, id)`.
    - `accept(q, personId): Promise<{ shopId; membershipId } | null>` runs inside `withPerson` and locks the invite row `FOR UPDATE`. It takes the oldest live invite per shop and makes the membership in that shop's transaction. A second concurrent accept finds it used.
  - **`Passkeys`:** `list(q, membershipId)`, `add(q, …)`, `get(q, credentialId)`, `bump(q, credentialId, counter)`, `removeAll(q, membershipId)`.
  - **`Audit`:** `write(q, e: { actor: string; action: AuditAction; target?: string; ip?: string; detail?: Record<string, string | number | boolean> })`, and `list(q, { before?: number; limit: number })`, newest first. `AuditAction` is a string union starting with `'signin.ok' | 'signin.refused' | 'signout'`; later tasks extend it.
  - **`RateLimit`:** `hit(q, key, limit, windowSec): Promise<boolean>` is one `INSERT … ON CONFLICT DO UPDATE … RETURNING count` keyed by the current window bucket. It deletes buckets older than one hour on the same call, at most once a minute per process.
- [ ] **Step 1: Write the failing tests** in `people.spec.ts`:
  - **`'an invite is accepted once'`** (Review Focus 2): two `accept` calls at once give one membership and one `null`. A 7-day-old invite isn't accepted; a withdrawn one isn't either; `ADA@Example.test ` matches `ada@example.test`.
  - **`'a person sees only their own memberships and invites'`** (Review Focus 5): with `withPerson(P1)`, `forPerson` lists P1's shops only, and P2's invite rows are invisible.
  - **`'the audit log is append-only'`:** as the app role, `UPDATE audit_log` and `DELETE FROM audit_log` both fail. Shop A can't read B's entries. A NULL-shop entry is insertable with no shop and invisible in a shop.
  - **`'rate limit'`:** 20 hits pass, the 21st is refused, and the next window passes again.
  - `rls.spec` and `isolation.spec` are updated for the new tables.
  - `pg.spec` runs 007 on a database that has rows.
- [ ] **Step 2: Run** `cd shop-web && npx jest -c apps/api/jest.config.cts apps/api/test/people.spec.ts apps/api/test/rls.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the migration, `withPerson` and the stores. Nothing uses them yet apart from the tests.
- [ ] **Step 4: Run** the specs, then the full check. Expected: PASS.
- [ ] **Step 5: Commit** `feat(v2): sign-in schema: people, memberships, invites, passkeys, audit log, rate limits`.

### Task 2: Continue with Google: sign-in replaces passwords, PINs and setup codes

**Files:**
- Create:
  - `shop-web/libs/oidc-testing/`, the `@shop/oidc-testing` library:
    - `fake-google.ts`;
    - `soft-passkey.ts`, a stub in this task that Task 3 fills.
  - `shop-web/apps/api/src/signin/google.ts`, `signin/routes.ts`, `signin/sessions.ts`.
- Modify:
  - `apps/api/src/accounts.ts`: delete it, or reduce it to what sessions still need.
  - `http/security.ts`: cookie name and CSP.
  - `http/shop-route.ts`: sessions by membership, durations, idle.
  - `http/pages.ts`: the sign-in screen, "no access", "choose a shop".
  - `routes/auth.ts`, `routes/users.ts` (to memberships), `routes/tickets.ts` and `routes/ownbills.ts` (`technicianChoices` reads memberships), `config.ts`, `cli.ts` (`invite`).
  - `apps/pages-e2e/src/global-setup.ts`, `shop.ts` (`signIn`).
  - `apps/api/test/helpers.ts`.
  - `openapi.yaml`, then regenerate the client.
  - `libs/pg/src/migrations.ts`: add `008_passwords_gone`.
- Test: `apps/api/test/signin.spec.ts` (new), every spec that signed in with a password (through the helpers), e2e.

**Interfaces:**
- **Consumes:** Task 1's stores and `withPerson`.
- **Produces, `@shop/oidc-testing`:**
  - `startFakeGoogle(): Promise<FakeGoogle>`. `FakeGoogle` has:
    - `issuer: string`;
    - `addAccount({ sub, email, name, emailVerified = true })`;
    - `nextLogin(sub)`: which account the next authorize request signs in, with no consent screen; it redirects straight back;
    - `tamper(next: 'nonce' | 'audience' | 'issuer' | 'expired' | 'signature')`;
    - `stop()`.

    It serves discovery, JWKS, `/authorize` and `/token` (PKCE checked), and signs RS256 with `jose`.
- **Produces, routes:**
  - **The sign-in screen:** `GET /` when signed out; `GET /signin` keeps working as a redirect to `/`. It shows Myopic's logo and a "Continue with Google" link to `/auth/google/start`.
  - **`GET /auth/google/start`:** rate-limited. It stores the `signins` row (state hash, verifier, nonce, 10 minutes) and redirects 302 to the issuer.
  - **`GET /auth/google/callback`:**
    - Rate-limited. It checks `state` (one use) and the code exchange through openid-client (issuer, audience, expiry, signature, nonce), then `email_verified`.
    - It calls `People.upsertBySub`, then `Invites.accept`, then `Memberships.forPerson`.
    - **No shop:** the "You don't have access. Ask your shop admin to invite you." page, plus `signin.refused`.
    - **One shop:** a session, then a redirect to the role's home (`/admin`; `/tech` when tech sign-in is on).
    - **Several shops:** a `signins` row at step `choose`, then the "Choose a shop" page (shop names, one button each).
  - **`POST /signin/choose`:** body `shop=<id>` and the pending state cookie. It checks the membership again inside `withPerson`, then makes the session.
  - **`POST /logout`:** ends the session and writes `signout`.
  - **Every sign-in** writes `signin.ok` or `signin.refused`, with the reason as one of `state`, `token`, `unverified`, `no-access`, `rate`.
- **Produces, sessions** (`signin/sessions.ts`):
  - `Sessions.create(q, membership, person): Promise<string>`, the token.
  - `Sessions.find(token)`: shop, membership, person, role, `confirmedAt`. It applies admin 12 h absolute and 2 h idle (`last_seen` updated at most once a minute), and technician 30 days sliding.
  - `Sessions.endFor(q, membershipId)`.
  - `shopRoute` uses `Sessions.find`. A suspended or closed shop's sessions are refused.
- **Produces, migration `008_passwords_gone`:**
  - Drops `users`.
  - Makes `sessions.person_id` and `last_seen` `NOT NULL` (deleting every session made before it, so everyone signs in again).
  - Removes `users` from `SHOP_TABLES`.
  - The `memberships` ids continue `shop_counters.next_user`, so old ticket user ids never collide.
- **Produces, CLI:** `invite --shop <slug> <email> [--role admin]` writes an invite and its audit entry (`invite.create`, actor `cli`). It prints "Invited <email> to <shop> as Admin; it lasts 7 days." It is how the owner invites a shop's first admin until the console (phase 6).
- **Produces, test helpers:**
  - API tests: `signInAs(server, shopSlug, role, label): Promise<Agent>` makes a person, a membership and a session through the stores. A passkey is enrolled and confirmed through the soft passkey once Task 3 exists.
  - e2e: `signIn(request, role, name)` keeps its signature and runs the full fake-Google flow, so the specs that call it don't change.
  - `signin.spec` runs the full flow through HTTP against the fake issuer.
- [ ] **Step 1: Write the failing tests** in `signin.spec.ts`:
  - **`'continue with Google signs an invited admin in'`:** invite, start, callback, a session for the right shop, then `/api/me`.
  - **`'a forged or replayed return is refused'`** (Review Focus 1): each tamper kind, a reused state, an expired state (10 minutes and 1 second) and `emailVerified: false`. Each gives the sign-in page text "Sign-in didn't work. Try again.", no `Set-Cookie` session, and one `signin.refused` entry with the reason.
  - **`'no invite, no access'`:** the exact page text, and no `people`… row besides the upsert: no membership, no session.
  - **`'two first sign-ins race'`** (Review Focus 2, through HTTP): one membership.
  - **`'a person in two shops chooses'`:** the choose page lists both names. Choosing B gives B's data only. A forged `shop` for a shop they aren't in gives 403 and no session.
  - **`'sessions end'`:** an admin at 12 h, or after 2 h idle, gets 401. A technician at 29 days idle still works with `MYOPIC_TECH_SIGNIN=on`.
  - **`'tech sign-in is off by default'`:** `/tech` gives 404; a technician membership's sign-in gets the "You don't have access" page; inviting a Technician gives 400 "Technicians don't sign in yet.".
  - **`'rate limit'`:** the 21st start within 5 minutes from one address gives 429 with the page text.
  - **`'old routes are gone'`:** `/login/admin`, `/login/tech` and `/setup` give 404, and the `admin` CLI command exits 2 with "Use: invite --shop <slug> <email>".
  - **`'the cookie'`:** `__Host-myopic; Secure` with an https `APP_ORIGIN`, `myopic` without `Secure` on http; both `HttpOnly; SameSite=Lax; Path=/`.
- [ ] **Step 2: Run** `cd shop-web && npx jest -c apps/api/jest.config.cts apps/api/test/signin.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Delete the password, PIN, setup-code and lockout code, and their tests.
  - Rewrite the helpers so every other spec signs in through `signInAs`, unchanged otherwise.
  - The e2e global setup:
    1. starts the fake Google;
    2. runs every server with `OIDC_ISSUER`, `APP_ORIGIN` and `MYOPIC_TECH_SIGNIN=on`;
    3. invites the test people through the CLI;
    4. signs them in through the browser flow.
- [ ] **Step 4: Run** `signin.spec` and every api spec, then the full check including e2e. Expected: PASS. The e2e count changes only by the deleted password and setup tests, listed in the report.
- [ ] **Step 5: Commit** `feat(v2): Continue with Google; invite-only memberships; passwords, PINs and setup codes gone`.

### Task 3: Admin passkeys: enrol at first sign-in, confirm sensitive actions

**Files:**
- Create:
  - `apps/api/src/signin/passkeys.ts` and its routes.
  - `apps/admin-app/src/signin/EnrolPasskey.tsx`, `ConfirmPasskey.tsx` (a dialog) and `lib/confirm.ts` (a fetch wrapper).
  - `libs/oidc-testing/src/soft-passkey.ts`.
- Modify: `http/shop-route.ts` (a `sensitive` option), the sensitive routes, the admin-app's fetcher, `web/admin.html` (redirect to `/passkey` when told to enrol), `openapi.yaml`, then regenerate the client.
- Test: `apps/api/test/passkeys.spec.ts` (new), admin-app tests, e2e `passkey.spec.ts` (new).

**Interfaces:**
- **Consumes:** Task 1's `Passkeys` and `Audit`; Task 2's sessions and `signInAs`.
- **Produces, routes:**
  - Enrolment: `POST /api/passkeys/register/options` and `POST /api/passkeys/register` (label up to 40 characters, default "This device").
  - Confirmation: `POST /api/passkeys/confirm/options` and `POST /api/passkeys/confirm`.
  - `GET /api/passkeys` (this admin's own).
  - The relying party ID is `APP_ORIGIN`'s host; the origin is `APP_ORIGIN`. User verification is required. A challenge is stored on the session and lasts 5 minutes, one use.
- **Produces, `shopRoute(role, handler, { sensitive: true })`:** it answers 401 `{ error: 'confirm' }` unless the session's `confirmed_at` is within 15 minutes. Every route in Global Constraints' sensitive list uses it.
- **Produces, enrolment gate:** an admin session with no passkey gets 403 `{ error: 'enrol' }` on every API route except the passkey routes, `/api/me` and logout. Its pages redirect to `/passkey`.
- **Produces, the admin app's fetcher:** on a 401 `confirm` it opens `ConfirmPasskey`, then retries the request once; on a 403 `enrol` it goes to `/passkey`.
- **Produces, `admin.html`:** its fetch helper does the same through a small bundled module served from `/app/assets/` (no third-party script).
- **Produces, audit entries:** `passkey.add`, `passkey.confirm`, and `passkey.refused` with its reason.
- **Produces, `softPasskey(origin, rpId)`:** a P-256 software authenticator for tests. It has `register(options)` and `assert(options, { counter? })`, makes `none` attestation, and is real enough for `@simplewebauthn/server`'s verification.
- [ ] **Step 1: Write the failing tests** in `passkeys.spec.ts`:
  - **`'an admin enrols before anything else'`:**
    - Before enrolling, `GET /api/tickets` gives 403 `enrol`, and so does `PUT /api/settings` sent directly.
    - After enrolling, both work: tickets gives 200, and settings gives 401 `confirm` until confirmed.
  - **`'a sensitive action needs a confirmation in the last 15 minutes'`** (Review Focus 4): each route in the sensitive list gives 401 `confirm` at 15 minutes and 1 second, and 200/204 after a confirm.
  - **`'a bad assertion is refused'`:** shop B's credential used in shop A, a replayed assertion with the counter not raised, a challenge 5 minutes and 1 second old, and a reused challenge. Each gives 400 "That passkey didn't work. Try again.", an audit entry, and `confirmed_at` unchanged.
  - **`'technicians are never asked'`** (with `MYOPIC_TECH_SIGNIN=on`): a technician reaches their routes without a passkey.
  - Admin-app tests: the dialog opens on 401 `confirm` and retries once; cancelling leaves the page as it was.
  - e2e `passkey.spec`, using Chromium's CDP virtual authenticator:
    1. first sign-in;
    2. enrol;
    3. change a setting;
    4. the confirm dialog;
    5. the save goes through.
- [ ] **Step 2: Run** `npx jest -c apps/api/jest.config.cts apps/api/test/passkeys.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Update `signInAs` and the e2e `signIn` so test admins are enrolled and confirmed by default, with an option to stay unenrolled. Existing specs then pass unchanged.
- [ ] **Step 4: Run** the specs, then the full check. Expected: PASS.
- [ ] **Step 5: Commit** `feat(v2): admin passkeys; sensitive actions need a recent confirmation`.

### Task 4: People, the audit log page, and audit entries for every change

**Files:**
- Create:
  - `apps/api/src/routes/people.ts` and `routes/audit.ts`.
  - `apps/admin-app/src/people/People.tsx`, `apps/admin-app/src/audit/AuditLog.tsx` and their tests.
- Modify:
  - `routes/tickets.ts`, `routes/ownbills.ts`, `routes/settings.ts`, `routes/catalog.ts`: audit writes.
  - `routes/app.ts`: `/people` and `/audit` in `APP_PAGES`.
  - `AppHeader.tsx`: Menu links "People" and "Audit log".
  - `openapi.yaml`, then regenerate the client.
- Test: `apps/api/test/people-routes.spec.ts` (new), `audit.spec.ts` (new), `isolation.spec.ts`, e2e `people.spec.ts` (new).

**Interfaces:**
- **Consumes:** Tasks 1–3.
- **Produces, people routes** (`shopRoute('admin', …, { sensitive: true })` for every write):
  - `GET /api/people` returns `{ members: { id; name; email; role; active; passkeys: number }[]; invites: { id; email; role; expires }[] }`. Emails here are staff emails, which the shop admin is allowed to see.
  - `POST /api/people/invites` with `{ email, role }`, and `DELETE /api/people/invites/:id`.
  - `PUT /api/people/:id/role`, `DELETE /api/people/:id` (remove; ends their sessions), and `DELETE /api/people/:id/passkeys` (reset; ends their sessions; they enrol again).
  - The last active admin can't be removed or demoted: 400 "A shop needs at least one admin."
- **Produces, `GET /api/audit?before=<id>&limit=<1..200>`** (sensitive): `{ entries: { id; at; actor: string /* name of the membership, or 'cli' */; action; target; ip; detail }[] }`.
- **Produces, audit entries**, by action:

  | Action | What it records |
  |---|---|
  | `invite.create`, `invite.withdraw` | Invites |
  | `member.remove`, `member.role` | People |
  | `passkey.reset` | A passkey reset |
  | `ticket.create`, `ticket.change`, `ticket.delete`, `ticket.restore` | Tickets; the target is the ticket id; detail is the field names changed, never their values |
  | `deposit.add`, `deposit.change` | Deposits |
  | `bill.approve`, `bill.fix`, `bill.delete` | Bills; the target is the invoice number |
  | `settings.change` | Settings; detail is the keys changed |
  | `logo.change`, `catalog.upload` | Logo and parts list; detail is the count |

  Each is written in the same transaction as the change.
- **Produces, the People page:** invite (email, role; Technician is disabled with "Technicians don't sign in yet." while tech sign-in is off), the members and their passkey count, withdraw, remove, change role, reset passkey. Each asks "Are you sure?" with the person's name.
- **Produces, the Audit log page:** newest first, 50 a page, "Older", the time in the shop's local time, and the action in words (for example "Approved bill 1000123").
- [ ] **Step 1: Write the failing tests:**
  - **`'a removed person is out at once'`** (Review Focus 3):
    - Their next request gives 401.
    - Signing in again gives "You don't have access…".
    - A role change ends their sessions too.
    - The last admin can't be removed or demoted.
  - **`'every listed change writes one entry, with no customer data'`:** for each action in the table, do the change, read `/api/audit`, find exactly one matching entry, and check that its JSON contains none of the ticket's made-up name, phone, plate, VIN or request text.
  - **`'a failed change writes no entry'`:** a 409 ticket save leaves no `ticket.change` entry, because the transaction rolled back.
  - `isolation.spec`: A's admin calls the people and audit routes with B's ids and sees nothing of B's; B's rows don't change.
  - e2e `people.spec`:
    1. invite;
    2. the invited person signs in through the fake Google;
    3. the admin removes them;
    4. their open page's next action sends them to the sign-in screen.
- [ ] **Step 2: Run** the new specs. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them, then the full check. Expected: PASS.
- [ ] **Step 5: Commit** `feat(v2): People and Audit log pages; every change is audited`.

### Task 5: The installable app, the public pages, and the owner's Google setup

**Files:**
- Create:
  - `web/brand/` (a placeholder Myopic logo as SVG, with PNG icons at 192 and 512 px made from it, and `manifest.webmanifest`).
  - `web/home.html` and `web/privacy.html`.
  - `docs/runbooks/google-sign-in.md`.
- Modify: `http/pages.ts` (the sign-in screen uses the logo; `<link rel="manifest">` and icons on every app page), `routes/app.ts` (serve `/brand/*`, `/manifest.webmanifest`, `/privacy`), `http/security.ts` (cache headers for brand files), and `docs/superpowers/V2-HANDOFF.md`.
- Test: `apps/api/test/pages.spec.ts` (new or extended), e2e `install.spec.ts` (new), `wording.spec.ts`.

**Interfaces:**
- **Produces, the manifest:** `{ name: "Myopic", short_name: "Myopic", start_url: "/", display: "standalone", background_color, theme_color, icons: [192, 512, maskable 512] }`.
  - The logo is a placeholder, clearly marked as such in `web/brand/README.md`, until the owner provides Myopic's logo.
  - Swapping it means replacing the files only; no code change.
- **Produces, the public pages:**
  - `GET /` when signed out: the sign-in screen. It shows the logo, "Myopic", "Shop tickets and bills, for auto repair shops.", the "Continue with Google" button, and links to Privacy.
  - `GET /privacy`: a plain-language draft privacy policy. It covers what is collected (staff Google name, email and `sub`; the shop's customers' details that shops enter), why, where it is kept (the host, encrypted), how long, who can see it, and how to ask for deletion. It is headed "Draft — to be checked by a lawyer." Both pages are public and use no script.
- **Produces, `docs/runbooks/google-sign-in.md`:** the owner's steps in the Google Cloud project `project-3f85b98c-f4ef-42f2-9a6`:
  1. Set up the OAuth consent screen: External; app name Myopic; logo; homepage `https://app.<domain>/`; privacy `https://app.<domain>/privacy`; scopes `openid email profile` only.
  2. Make the production and staging web clients, with redirect URIs `https://app.<domain>/auth/google/callback` and `https://app.staging.<domain>/auth/google/callback`.
  3. Put the client id and secret in the host's secrets.
  4. Submit brand verification, which takes days, and add test users for staging.
  5. Run the first admin's invite (`invite --shop <slug> <email>`).

  It also covers what to do when a Google account is lost.
- **Produces, `V2-HANDOFF.md`:** a "What phase 4 changed" section by commit, what phase 5 and phase 6 must know, and the phase 4 deliberate changes from v1:
  - passwords, PINs and setup codes are gone;
  - technicians don't sign in in v2.0;
  - `MYOPIC_SHOP` is gone.

  Also mark done the phase-2 parked items phase 4 resolves (the in-memory lockouts; the unguarded session prune).
- [ ] **Step 1: Write the failing tests:**
  - The manifest is valid JSON with the fields above and its icons are served as `image/png`.
  - `/privacy` and the signed-out `/` give 200 with no `<script>`.
  - The CSP on every page still has `script-src 'self'` and no Google script host.
  - e2e `install.spec`: Chromium reports the page as installable (a manifest with the icons). `wording.spec` scans `home.html` and `privacy.html`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement**, then write the runbook and the handoff.
- [ ] **Step 4: Run** the full check. Expected: PASS.
- [ ] **Step 5: Commit** `feat(v2): installable Myopic app, sign-in screen, privacy page; Google setup runbook`.
