# Myopic v2, phase 2: Postgres with shops and row-level security — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The server keeps all its data in one Postgres database. Every shop-owned row is tagged with `shop_id` and walled off by forced row-level security. The whole current test suite passes against Postgres, plus a suite proving one shop never sees another's data.

**Architecture:**
- `node:sqlite` is replaced by `pg` behind a small `Db` class. Each piece of shop work runs in one transaction that starts with `set_config('app.shop_id', …, true)`.
- Stores become async and take a query executor (`Q`) per call. Routes run their work through `shopRoute(...)`, which opens that transaction for the signed-in user's shop.
- Sign-in is still today's name + password/PIN (Google comes in phase 4). Until then the sign-in pages serve one shop, chosen by config (`MYOPIC_SHOP`, a slug). Sessions carry their shop, and every request after sign-in takes its shop from the session.

**Tech Stack:** Node 26, TypeScript, Express 5, `pg` 8 (node-postgres), Postgres 16, Jest, Playwright, GitHub Actions with a `postgres:16` service.

**Spec:** `docs/superpowers/specs/2026-12-09-hosted-multi-shop-design.md`: sections 3 (data model, only the tables this phase carries over), 4 (isolation) and 11 (phase 2).

## Global Constraints

- **Branches:**
  - Work on the session branch, which merges into `v2` by pull request.
  - Never commit to or push `main`; v1 on the shop PC must not change.
- **Database:**
  - Postgres 16+, one database.
  - Every shop-owned table has `shop_id NOT NULL` referencing `shops`, as the first column of every primary key and unique key.
  - Row-level security is enabled **and forced** on every table with a `shop_id` column. Every policy (read and write) is `shop_id = current_setting('app.shop_id', true)::int`.
  - With no `app.shop_id` set, the policy matches nothing. The setting is always transaction-local (`set_config(..., true)`).
- **Roles:**
  - The app connects as a role that doesn't own the tables and isn't `BYPASSRLS`: `myopic_app`, password from env.
  - Migrations run as the owner role.
  - A shop id always comes from the session, or from the single sign-in shop in config; never from the URL or the request body.
- **Not changed in this phase:**
  - Ticket JSON stays one `jsonb` column (`data`). `status` and `updated` are real indexed columns too.
  - ISO date and time values stay `text`, exactly as today, so every JSON reply is byte-for-byte the same. Money stays integer cents.
  - The API, pages and wording don't change. Existing tests keep their expected values; only their setup changes, from SQLite files to Postgres.
- **No customer data** in fixtures, logs or errors. Test data is made up.
- **Checks:** from `shop-web/`, `npx nx run-many -t lint typecheck test build` and `NX_DAEMON=false npx nx e2e pages-e2e` must pass at the end of every task, with `TEST_DATABASE_URL` set (Task 1 says how).
- **Commits:** conventional style (`feat(v2): …`, `refactor(v2): …`), ending with the session's attribution lines.

## Decisions this plan makes (builder's calls, from the spec's "left to the builder")

- **Driver:** `pg` with plain SQL, no ORM. Today's code is plain SQL, and porting it keeps reviews readable.
- **Migrations:** an ordered TypeScript array of `{ name, sql }` in `apps/api/src/pg/migrations.ts`, applied by a small runner that records names in `schema_migrations`. It's forward-only, and nothing needs copying at build time.
- **Per-shop numbers:**
  - Ticket numbers come from a per-shop counter row (`shop_counters.next_ticket`). They never repeat, so the "newest ticket waits" purge rule goes away.
  - `own_bill_counter` becomes one row per shop.
- **Sessions are a platform table, without row-level security.** They hold only a token hash, user id, role, shop id and expiry, never customer data. That's what lets a request find its shop before any shop is set.
- **Sign-in lockouts stay in memory** for this phase. Phase 4 removes passwords and PINs.
- **Old bills** move from `invomax.db` (SQLite, read-only) into `legacy_invoices` and `legacy_lines` (plus `legacy_imports`, which keeps today's `im_imports` meaning), with `shop_id`. Seeding them for tests goes through one shared helper, `@shop/pg-testing`, which replaces the two copies from phase 1. Loading shop 1's real file is phase 7.
- **The in-memory job index** stays per process. Its key now includes the shop id.

## Review Focus

1. **Two shops making tickets and bills at the same moment:** each shop's ticket numbers and invoice numbers stay gapless and never collide, and one shop's lock never blocks the other. (Test in Task 3.)
2. **An optimistic-version save racing another save on the same ticket:** exactly one wins, and the other gets today's 409 with the stored ticket. A plain `UPDATE … WHERE version = $n` with no row lock must not let both through. (Test in Task 3.)
3. **An error halfway through a route's work** (for example the second statement of an approve throws): nothing from that request is kept, because the whole request is one transaction. (Test in Task 2.)
4. **Names differing only in case** ("al fixit" and "Al Fixit") in one shop clash as today. The same name in two different shops is allowed. (Test in Task 2.)
5. **`jsonb` doesn't keep key order or duplicate keys.** Every ticket reply keeps today's field order, because `complete()` builds it in code and not from storage, and unknown keys stored in old tickets still come back. (Test in Task 3.)

---

### Task 1: Postgres foundation — `Db`, migrations, roles, test databases, CI

**Files:**
- Create:
  - `shop-web/apps/api/src/pg/db.ts`, `shop-web/apps/api/src/pg/migrate.ts`, `shop-web/apps/api/src/pg/migrations.ts`.
  - `shop-web/libs/pg-testing/` (an Nx lib, `@shop/pg-testing`): `src/index.ts`, `src/test-db.ts`, `src/legacy.ts`.
  - `shop-web/tools/pg-local.sh`.
  - Tests: `shop-web/apps/api/test/pg.spec.ts`, `shop-web/apps/api/test/rls.spec.ts`, `shop-web/apps/api/test/pg-setup.ts` (Jest globalSetup).
- Modify: `shop-web/package.json` (`pg`, `@types/pg`), `tsconfig.base.json` (path `@shop/pg-testing`), `apps/api/jest.config.cts` (globalSetup), `.github/workflows/ci.yml`.

**Interfaces:**
- **Produces:**

  ```ts
  // pg/db.ts
  export type Row = Record<string, unknown>;
  export interface Q {
    rows<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
    one<T = Row>(sql: string, params?: unknown[]): Promise<T | undefined>;
    run(sql: string, params?: unknown[]): Promise<number>; // rowCount
  }
  export class Db {
    static open(url: string, opts?: { max?: number }): Db;          // a pg.Pool
    withShop<T>(shopId: number, fn: (q: Q) => Promise<T>): Promise<T>;
    platform<T>(fn: (q: Q) => Promise<T>): Promise<T>;
    close(): Promise<void>;
  }
  // pg/migrate.ts
  export async function migrate(ownerUrl: string, appRole?: string /* 'myopic_app' */): Promise<string[]>;
  // @shop/pg-testing
  export async function freshDb(): Promise<{ url: string; ownerUrl: string; db: Db; shop(slug?: string): Promise<number>; drop(): Promise<void> }>;
  export type SeedInvoice = /* exactly phase 1's SeedInvoice, from apps/api/test/legacy-seed.ts */;
  export async function seedLegacy(db: Db, shopId: number, invoices: SeedInvoice[]): Promise<void>;
  ```

  - **`withShop`:** `BEGIN`, then `SELECT set_config('app.shop_id', $1, true)`, then `fn`, then `COMMIT`. Any throw rolls back and rethrows.
  - **`platform`:** the same, without setting a shop.
  - **`freshDb`:** creates a uniquely named database from the template that globalSetup migrated (`CREATE DATABASE … TEMPLATE myopic_template`). Its `db` connects as `myopic_app`. `shop(slug)` inserts a shop as owner and returns its id; `drop()` closes and drops.

- [ ] **Step 1: Write `migrations.ts` (`001_init`)**

  **Platform tables:**
  - `shops (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, slug text UNIQUE NOT NULL CHECK (slug ~ '^[a-z0-9-]{2,40}$'), name text NOT NULL, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')), created text NOT NULL)`
  - `sessions (token_hash text PRIMARY KEY, shop_id int NOT NULL REFERENCES shops, user_id int NOT NULL, role text NOT NULL, expires double precision NOT NULL, created double precision NOT NULL)`, indexed on `(shop_id, user_id)`.
  - `schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`

  **Shop-owned tables (row-level security forced):** port each SQLite `CREATE TABLE` from the files named below, column for column, with `shop_id int NOT NULL REFERENCES shops` first and added to the front of every primary and unique key.
  - `users`, from `src/accounts.ts`: `(shop_id, id)` as the primary key, `id` from a per-shop sequence through `shop_counters`, and a unique index on `(shop_id, lower(name))` in place of `COLLATE NOCASE`.
  - `tickets`, from `src/db.ts`: `data jsonb NOT NULL`, plus `updated text NOT NULL`. Index `(shop_id, status)` and `(shop_id, updated)`.
  - `shop_counters (shop_id PRIMARY KEY, next_ticket int NOT NULL DEFAULT 1, next_user int NOT NULL DEFAULT 1)`
  - `invoice_finals` and `invoice_unlinked`, from `src/history/links.ts`.
  - `own_bill_revisions`, `own_bill_counter` and `own_bill_deletions`, from `src/billing/ownbills.ts`. The counter's primary key is `shop_id`, replacing `CHECK (id = 1)`.
  - `job_map`, from `src/jobs/jobmap.ts`.
  - `legacy_invoices`, `legacy_lines` and `legacy_imports`, from `src/legacy/imdb.ts`'s `im_*` tables. `legacy_invoices` gets `source text NOT NULL DEFAULT 'invomax'`.
  - Keep every index those files create, with `shop_id` leading.
  - Use `integer` for SQLite `INTEGER`, `double precision` for `REAL`, and `text` for `TEXT`.

  **For every shop-owned table:**
  - `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`.
  - One policy `FOR ALL USING (shop_id = current_setting('app.shop_id', true)::int) WITH CHECK (same)`.
  - `GRANT SELECT, INSERT, UPDATE, DELETE` to the app role.

  **Grants on platform tables:**
  - The app role gets `SELECT` on `shops`, and `SELECT, INSERT, DELETE` on `sessions`.
  - The app role gets nothing on `schema_migrations`.

  The role name comes from the runner (`appRole`) and is substituted into the SQL.

- [ ] **Step 2: Write the failing tests**
  - **`pg.spec.ts`:**
    - `test('withShop sets app.shop_id only inside its transaction')`: inside, `current_setting('app.shop_id', true)` is the id. In a following `platform` call it's `''` or null.
    - `test('a throw inside withShop rolls everything back')`: insert a ticket row, throw, and expect 0 rows afterwards.
    - `test('migrate is idempotent')`: a second `migrate` returns `[]`.
  - **`rls.spec.ts`:**
    - `test('every table with a shop_id column has RLS enabled and forced')`: query `pg_class` and `information_schema.columns`, and expect `relrowsecurity` and `relforcerowsecurity` on each.
    - `test('the app role owns nothing and cannot bypass RLS')`: `pg_roles.rolbypassrls = false`, `rolsuper = false`, and no table owned by it.
    - `test('a shop sees none of another shop's rows in any shop table')`: insert one row per shop table for shop A through `withShop(A)`. Then, through `withShop(B)`, `count(*)` is 0 for each table, and an `INSERT` with `shop_id = A` is rejected by the policy.
    - `test('with no shop set, shop tables read as empty')`.

- [ ] **Step 3: Run them and see them fail**

  Run: `cd shop-web && npx nx test api -- pg.spec rls.spec`
  Expected: FAIL, because `src/pg/db.ts` doesn't exist.

- [ ] **Step 4: Implement `db.ts`, `migrate.ts`, `@shop/pg-testing` and the globalSetup**
  - **globalSetup (`pg-setup.ts`):** reads `TEST_DATABASE_URL`, which is an owner or superuser URL. It creates the role `myopic_app` (`LOGIN PASSWORD 'myopic_app_test'`, no superuser, no `BYPASSRLS`) if it's missing, drops and recreates `myopic_template`, and runs `migrate` into it. If `TEST_DATABASE_URL` is unset, it fails with the message: `Set TEST_DATABASE_URL (see shop-web/tools/pg-local.sh)`.
  - **`tools/pg-local.sh`:** initialises and starts a throwaway cluster under `${TMPDIR:-/tmp}/myopic-pg` on port 54329 (`initdb`, then `pg_ctl start`), and prints `export TEST_DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres`. Running it again only starts the cluster if it's stopped.
  - **`ci.yml`:**
    - Add `services.postgres` (`image: postgres:16`, `env POSTGRES_PASSWORD: postgres`, port `5432:5432`, health check `pg_isready`).
    - Add `env TEST_DATABASE_URL: postgres://postgres:postgres@localhost:5432/postgres` to the job.

- [ ] **Step 5: Run the tests**

  Run: `eval "$(tools/pg-local.sh)" && npx nx test api -- pg.spec rls.spec`
  Expected: PASS.

  Then run the full check. Everything else still runs on SQLite and must stay green.

- [ ] **Step 6: Commit**

  `feat(v2): Postgres foundation with shops, forced RLS and test databases`

---

### Task 2: Accounts, sessions and request transactions on Postgres

**Files:**
- **Modify:**
  - `apps/api/src/accounts.ts`: async, on `Db`.
  - `src/http/deps.ts`: add `pg: Db`. During Tasks 2 to 5, `Deps` carries both `pg` and the SQLite parts that are still unported.
  - `src/view.ts`: `signedIn`.
  - `src/routes/auth.ts`, `src/routes/users.ts`, `src/cli.ts` (`admin <name>` with `--shop <slug>`), `src/config.ts` (`databaseUrl` from `DATABASE_URL`, `shopSlug` from `MYOPIC_SHOP`, default `shop-1`).
- **Create:** `src/http/shop-route.ts`.
- **Tests:** `test/accounts.spec.ts`, `auth.spec.ts`, `users.spec.ts`, `technicians.spec.ts`, `test/helpers.ts` (`makeServer` uses `freshDb()` and creates the `shop-1` shop).

**Interfaces:**
- Consumes: Task 1's `Db`, `Q` and `freshDb`.
- **Produces:**

  ```ts
  // http/shop-route.ts
  export type ShopCtx = { q: Q; shopId: number; user: User };
  export function shopRoute(role: Role | 'any', handler: (ctx: ShopCtx, req: Request, res: Response) => Promise<void>): RequestHandler;
  // accounts.ts (async versions of today's methods; same names, same errors)
  export class Accounts {
    constructor(db: Db, opts?: { iterations?: number });
    login(shopId: number, name: string, secret: string, role: Role, client: string): Promise<string>; // token
    session(token: string): Promise<{ user: User; shopId: number } | null>; // platform lookup, then user check in withShop
    logout(token: string): Promise<void>;
    // add, list, setSecret, setActive, deleteKioskSessions, makeAdmin: each gains a leading `q: Q` (in-shop) argument
  }
  export async function shopIdBySlug(db: Db, slug: string): Promise<number | null>;
  ```

  - **What `shopRoute` does:**
    - Reads the session cookie, then calls `accounts.session(token)`. With no session, or the wrong role, it answers exactly as `signedIn` does today.
    - Otherwise it runs `db.withShop(shopId, q => handler({ q, shopId, user }, req, res))`.
    - The reply is sent after the transaction commits. If `handler` throws, the transaction is rolled back and the error goes to Express's error mapping as today.
  - **Sign-in pages** (`/login/admin`, `/login/tech`, `/setup`, and the CLI) use `shopIdBySlug(db, config.shopSlug)`.

- [ ] **Step 1: Port the existing tests to Postgres**
  - Port the tests in the four spec files to `makeServer`/`freshDb`, keeping every expected value.
  - **Add:**
    - `test('names differing only in case clash in one shop; the same name in two shops is fine')`.
    - `test('a session from shop A never reads users of shop B')`: sign in to A, `GET /api/users` lists only A's users.
    - `test('a route that throws after a write keeps nothing')`: in the test only, mount a route through `shopRoute` that inserts a user, then throws. Expect a 500, and the user absent afterwards.

- [ ] **Step 2: Run them and see them fail**

  Run: `npx nx test api -- accounts.spec auth.spec users.spec technicians.spec`
  Expected: FAIL, because `Accounts` still takes a `DatabaseSync`.

- [ ] **Step 3: Port `accounts.ts` and `view.ts`, add `shop-route.ts`, and switch the auth, users and cli routes**
  - Keep the hashing semaphore, timing equalisation and in-memory lockouts unchanged.
  - Session expiry is checked in SQL: `expires > $now`.

- [ ] **Step 4: Run the full check (unit and e2e)**

  Expected: green.

- [ ] **Step 5: Commit**

  `refactor(v2): accounts and sessions on Postgres; per-request shop transactions`

---

### Task 3: Tickets on Postgres

**Files:**
- **Modify:**
  - `apps/api/src/store.ts`: async `TicketStore` on `Q`.
  - `src/purge.ts`: across shops.
  - `src/routes/tickets.ts`, `src/routes/catalog.ts` (only if it touches tickets), `src/server.ts` (purge wiring).
- **Delete:** `src/db.ts`, `src/py-json.ts` (`pyDumps`; no Python reads the column now), `test/sqlite.spec.ts`.
- **Tests:** `test/store.spec.ts`, `tickets.spec.ts`, `delete.spec.ts`, `checkin.spec.ts`.

**Interfaces:**
- Consumes: Task 2's `shopRoute` and `ShopCtx`.
- **Produces:**

  ```ts
  export class TicketStore {  // stateless; every method takes the in-shop q
    create(q: Q, fields: Record<string, unknown>): Promise<Ticket>;      // id from shop_counters.next_ticket (UPDATE … RETURNING)
    get(q: Q, id: number): Promise<Ticket | null>;
    list(q: Q, statuses?: string[]): Promise<Ticket[]>;
    save(q: Q, t: Ticket, version: number, opts?: SaveOpts): Promise<Ticket>; // SELECT … FOR UPDATE, version check, UPDATE; Stale as today
    purge(q: Q, now: Date): Promise<number>;
    filledMarker(q: Q): Promise<string>;
    purgeOn(t: Ticket): string | null;
  }
  export function startPurge(db: Db, store: TicketStore, log: string, opts?: PurgeOpts): { stop(): void }; // for each active shop: withShop(id, q => store.purge(q, now))
  ```

  - `saveTx` disappears: callers are already inside the request transaction.
  - The "newest ticket waits" rule is removed from `purgeable` callers only if `@shop/domain` keeps a separate copy. Otherwise keep the domain function and stop passing it the newest id. Typecheck and the existing purge tests decide; record the choice in the report.

- [ ] **Step 1: Port the tests and add the Review Focus tests**
  - Port the four spec files to Postgres, keeping their expected values.
  - **Add:**
    - `test('two shops create tickets at once: each gets 1..20 with no gaps or repeats')`: `Promise.all` of 20 creates per shop.
    - `test('two saves of one ticket at the same version: one succeeds, the other is Stale with the stored ticket')`: two `withShop` calls racing.
    - `test('a stored ticket with an unknown key and odd key order replies in today's field order with the unknown key kept')`: insert raw `jsonb` directly, then `GET /api/tickets/:id`. Compare the reply's key order to a fixture captured from the pre-task SQLite server.

- [ ] **Step 2: Run them and see them fail**

  Run: `npx nx test api -- store.spec tickets.spec delete.spec checkin.spec`
  Expected: FAIL.

- [ ] **Step 3: Port the store, purge and ticket routes. Delete `db.ts` and `py-json.ts`.**

- [ ] **Step 4: Run the full check**

  Expected: green.

- [ ] **Step 5: Commit**

  `refactor(v2): tickets on Postgres with per-shop numbers`

---

### Task 4: Own bills and v1 links on Postgres

**Files:**
- **Modify:**
  - `apps/api/src/billing/ownbills.ts`: async on `Q`. The counter is per shop, `SELECT … FOR UPDATE`.
  - `src/history/links.ts`: async on `Q`.
  - `src/routes/ownbills.ts`, `src/routes/bills.ts` (its own-bill parts only).
- **Tests:** `test/ownbills.spec.ts`, `links.spec.ts`.

**Interfaces:**
- Consumes: Task 3's `TicketStore`.
- **Produces:** `OwnBills` and `LinkStore` with today's method names. Each is `async` and takes the in-shop `q` first. `OwnBills.firstNumber(q)` reads the highest old bill number from `legacy_invoices` in the same shop.

- [ ] **Step 1: Port the tests**
  - Port the two spec files, keeping their expected values (including the `'1000000'` first number for a shop with no old bills).
  - **Add:** `test('two shops approve bills at once: each shop's invoice numbers run on from its own counter, no collisions')`.

- [ ] **Step 2: Run them and see them fail**

  Expected: FAIL.

- [ ] **Step 3: Port `ownbills.ts`, `links.ts` and their routes**

  Replace `BEGIN IMMEDIATE` blocks with the request transaction plus `FOR UPDATE` on the counter and ticket rows.

- [ ] **Step 4: Run the full check**

  Expected: green.

- [ ] **Step 5: Commit**

  `refactor(v2): own bills and v1 links on Postgres`

---

### Task 5: Bill history, old bills, job mapping and price suggestions on Postgres

**Files:**
- **Modify:**
  - `apps/api/src/history/bills.ts`: async on `Q`. Read `legacy_*` with joins in place of `ATTACH`; `json_extract` becomes `data->>'…'`; `GLOB` becomes `~`.
  - `src/jobs/index.ts`, `src/jobs/jobmap.ts`, `src/jobs/suggest.ts`, `src/jobs/propose.ts`, `src/routes/jobmap.ts`, `src/routes/suggest.ts`, the rest of `src/routes/bills.ts`.
- **Delete:** `src/legacy/imdb.ts`, `test/legacy-seed.ts`, `apps/pages-e2e/src/old-bills.ts` and its seed copy. Both copies are replaced by `@shop/pg-testing`'s `seedLegacy`.
- **Tests:** `test/bills.spec.ts`, `jobmap.spec.ts`, `suggest.spec.ts`.

**Interfaces:**
- Consumes: Task 4, and Task 1's `seedLegacy(db, shopId, invoices)`.
- **Produces:**
  - `History` and `JobIndex` with today's method names, async, taking `q` (and `shopId` for `JobIndex`, whose in-memory cache is keyed by shop).
  - `seedLegacy` fills every derived column phase 1's helper filled (`plate_norm`, `phone`, year, make and model through the copied `parseVehicle`).

- [ ] **Step 1: Port the tests and add**
  - Port the three spec files to `seedLegacy`, keeping their expected values.
  - **Add:**
    - `test('shop B's Bill history, suggestions and job map never include shop A's old bills')`.
    - `test('job index caches per shop')`: build A's index, then B's job map shows B's groups only.

- [ ] **Step 2: Run them and see them fail**

  Expected: FAIL.

- [ ] **Step 3: Port the modules and routes; delete the SQLite legacy code and both old seed copies**

- [ ] **Step 4: Run the full check**

  Expected: green.

- [ ] **Step 5: Commit**

  `refactor(v2): Bill history, old bills, job mapping and suggestions on Postgres`

---

### Task 6: Server on Postgres only, isolation suite, e2e on Postgres, docs

**Files:**
- **Modify:**
  - `apps/api/src/server.ts` and `src/main.ts`:
    - **Startup:** open `Db` from `config.databaseUrl`, then check that `schema_migrations` has every migration and refuse to start otherwise. Then purge, setup code and listen.
    - **CLI:** add `migrate` (uses `DATABASE_OWNER_URL`).
  - `src/config.ts`: drop `db` and `invomaxDb`.
  - `src/http/deps.ts`: no SQLite parts.
  - `apps/pages-e2e/src/global-setup.ts`: `freshDb()`, the shop, `seedLegacy`, then start the built server with `DATABASE_URL`.
  - `shop-web/README.md`, `README.md`, `docs/superpowers/V2-HANDOFF.md`.
- **Create:** `apps/api/test/isolation.spec.ts`.
- **Delete:** any remaining `node:sqlite` import. `git grep -n "node:sqlite"` must print nothing.

**Interfaces:**
- Consumes: everything above.
- Produces: env contract `DATABASE_URL` (app role), `DATABASE_OWNER_URL` (`migrate` only) and `MYOPIC_SHOP` (sign-in shop slug), documented in both READMEs.

- [ ] **Step 1: Write `isolation.spec.ts`**
  - **Setup:**
    - Two shops, A and B. Each gets an admin, a technician, tickets in every status, a deposit, an own bill, a v1 link of each source, a job-map rule and one old bill, all through the API or `seedLegacy`.
    - Sign-in for each shop is created by `accounts.login(shopId, …)` directly, since the sign-in pages serve only `MYOPIC_SHOP`.
  - **The test:**
    - Read the route list from `apps/api/openapi.yaml` (every path and method) so a new route can't be missed. For each route, call it as A's admin and as A's technician with B's ids, invoice numbers, phone, plate and keys.
    - Expect 404, 403 or 401, or a reply containing none of B's ids, names, phones, plates or invoice numbers (a string search of the whole body for B's marker values).
    - Writes with B's ids must leave B's rows unchanged: compare a `withShop(B)` snapshot before and after.
  - **Also:**
    - `test('the server refuses to start when a migration is missing')`.
    - `test('a fresh database with no shops: sign-in pages answer and say setup is needed, nothing crashes')`.

- [ ] **Step 2: Run them and see them fail**

  Expected: FAIL, because the server still opens SQLite.

- [ ] **Step 3: Switch the server, config, CLI and e2e setup to Postgres only; remove the last SQLite code**

- [ ] **Step 4: Update the docs**
  - **READMEs:** running locally (`tools/pg-local.sh`, `migrate`, env vars).
  - **`V2-HANDOFF.md`:** what phase 2 changed, the single sign-in shop bridge until phase 4, and the notes for phase 3 (settings and catalog tables) and phase 7 (load shop 1's `tickets.db` and `invomax.db` into Postgres; ticket ids stay; set `shop_counters` past the highest ids).

- [ ] **Step 5: Run the full check and the grep**

  Run: `npx nx run-many -t lint typecheck test build && NX_DAEMON=false npx nx e2e pages-e2e && git grep -n "node:sqlite"`
  Expected: all green, and the grep prints nothing.

- [ ] **Step 6: Commit**

  `feat(v2): Postgres-only server, cross-shop isolation suite, e2e on Postgres`
