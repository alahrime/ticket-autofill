# shop-web

Myopic v2's server and admin app (TypeScript, Express 5, Postgres 16), in an Nx monorepo.

- `apps/api` - the Express server (listens on `127.0.0.1:8081`)
- `libs/domain` - pure domain code, imported as `@shop/domain`
- `libs/pg` - `Db` (a pool; every piece of shop work in one transaction for its shop), the migrations and their runner, imported as `@shop/pg`
- `libs/pg-testing` - throwaway test databases (`freshDb()`) and the old-bills seed (`seedLegacy`), imported as `@shop/pg-testing`
- `apps/admin-app` - the React admin app (Vite, React 19; Bill history at `/bills`, job mapping at `/jobs`)

```
npm ci
eval "$(tools/pg-local.sh)"   # a throwaway Postgres for the tests; prints TEST_DATABASE_URL
npx nx test api
npx nx build api
npx nx run-many -t lint typecheck test build
NX_DAEMON=false npx nx e2e pages-e2e
```

## Postgres

Everything is in one Postgres 16 database. Every table holding a shop's data has `shop_id`, and row-level security, enabled and forced, lets a transaction see and change only the rows of the shop it set (`Db.withShop`). The server connects as `myopic_app`, a role that owns nothing and can't bypass row-level security; migrations run as the owner.

**Environment:**

| Variable | Who reads it | What |
|---|---|---|
| `DATABASE_URL` | the server, `invite` and `shop-setup` | The database as the app role, e.g. `postgres://myopic_app:<password>@127.0.0.1:5432/myopic`. Required. |
| `DATABASE_OWNER_URL` | the `migrate` command only | The same database as its owner role. The running server never needs it. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | the server | The Google OAuth web client for Continue with Google. Until both and `APP_ORIGIN` are set, the server still starts and the sign-in screen says "Sign-in isn't set up yet." Never put real values in the repo. |
| `APP_ORIGIN` | the server | The address people open, e.g. `https://app.example.com`: Google returns to `<APP_ORIGIN>/auth/google/callback`. On `https://` the session cookie is `__Host-myopic` and `Secure`; on `http://` (local runs, e2e) it is `myopic`. Its host is the admins' passkeys' relying party: a name, never an IP address (locally `http://localhost:<port>`). |
| `OIDC_ISSUER` | the server | The OpenID Connect issuer (default `https://accounts.google.com`; the tests point it at their fake). |
| `MYOPIC_TECH_SIGNIN` | the server and `invite` | `on` lets technicians sign in (and be invited); `off`, the default in v2.0, keeps it to admins and `/tech` answers 404. |
| `TEST_DATABASE_URL` | the api tests and pages-e2e | An owner or superuser URL of a scratch server: the tests make `myopic_app` if missing, a migrated template database, and one database per test file, dropped afterwards. |
| `SHOP_ROOT`, `SHOP_PORT` | the server | The folder holding `web/`, `vehicles.json` and `shop.log` (default: found by walking up to `web/admin.html`), and the port (default 8081). |

**Tests.** `tools/pg-local.sh` starts a throwaway cluster under `${TMPDIR:-/tmp}/myopic-pg` on port 54329 (trust auth, 127.0.0.1 only; when run as root it runs Postgres as the `postgres` system user) and prints the `TEST_DATABASE_URL` export. Run it again after a reboot. CI uses a `postgres:16` service instead.

**Running the server locally** against the cluster above (any Postgres 16 works the same way):

```
eval "$(tools/pg-local.sh)"
psql "$TEST_DATABASE_URL" -c "CREATE ROLE myopic_app LOGIN PASSWORD 'local-only' NOSUPERUSER NOBYPASSRLS" -c "CREATE DATABASE myopic"
export DATABASE_OWNER_URL=postgres://postgres@127.0.0.1:54329/myopic
export DATABASE_URL=postgres://myopic_app:local-only@127.0.0.1:54329/myopic
npx nx build api
node apps/api/dist/main.js migrate      # applies what schema_migrations lacks; safe to run again
psql "$DATABASE_OWNER_URL" -c "INSERT INTO shops (slug, name, created) VALUES ('shop-1', 'Shop 1', '2026-12-22T09:00:00')"
node apps/api/dist/main.js invite --shop shop-1 owner@example.test   # the shop's first admin, for 7 days
node apps/api/dist/main.js    # with GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and APP_ORIGIN set to sign in
```

- **The server refuses to start** while a migration is missing from `schema_migrations`, and says to run `migrate`. Add a migration by appending to `MIGRATIONS` in `libs/pg/src/migrations.ts`; never edit one that has shipped.
- **Shops are added by hand** (the `INSERT` above) until the owner console (phase 6).
- **Public pages and the installable app:** the sign-in screen at `/` (`web/home.html`) and `/privacy` (`web/privacy.html`, a draft for a lawyer) need no sign-in and run no script. `/manifest.webmanifest` and `/brand/` serve the app's name and icons from `web/brand/` (the logo there is a placeholder). The owner's Google setup is in `../docs/runbooks/google-sign-in.md`.
- **Signing in is Continue with Google, by invite only.** The first Google sign-in with an invited email (any case, spaces trimmed; Google must have verified it) joins that shop; after that the person is known by Google's `sub`. Someone in several shops picks one after signing in. A sign-in with no membership and no live invite gets "You don't have access. Ask your shop admin to invite you." The start and the return allow 20 requests per 5 minutes per client address. Admin sessions end 12 hours after sign-in or after 2 hours unused; technicians' after 30 days unused.
- **Admins have a passkey.** At their first sign-in an admin adds one (the page `/passkey`); until then that page, `/api/me` and sign-out are all they can reach (the API answers 403 `enrol`). Changing the shop's settings or logo, replacing the parts list, fixing or deleting a bill, every change on the People page and reading the Audit log need a passkey confirmation in the last 15 minutes (else 401 `confirm`; the pages ask for the passkey and send the change again). Technicians are never asked.
- **People** (`/people`, in the menu): a shop's admins invite people by their Google email, change a role, reset someone's passkeys and remove someone; the last three sign that person out at once, and a shop always keeps one active admin ("A shop needs at least one admin.").
- **The Audit log** (`/audit`, in the menu) lists every sign-in and change, newest first, 50 a page. Each entry is written in the change's own transaction and holds ids, numbers and field names only, never a customer's details or an email.
- **`invite --shop <slug> <email> [--role admin|technician]`** invites someone to a shop for 7 days (as the app role, `DATABASE_URL`), with an audit entry; a Technician only while `MYOPIC_TECH_SIGNIN` is `on`. Passwords, PINs, setup codes and the `admin` command are gone.
- **`shop-setup --shop <slug> <folder>`** sets a shop's settings, logo and parts catalog (as the app role, `DATABASE_URL`, in one transaction) from `<folder>`'s `shop-settings.json` (v1's `shop` and `technicianNames`, plus optional `billNotice`, `oilChange`, `firstInvoiceNo` and `taxRule: {taxRatePercent, taxLabor, taxSupplies, suppliesPercent, suppliesCapDollars}`) its first `logo.png`, `logo.jpg`, `logo.jpeg` or `logo.svg`, and `parts.csv` (v1's format; it replaces the whole catalog). A missing key or file leaves its setting as it is; a bad key or file changes nothing and is named; an unknown key in `shop-settings.json` is warned about on stderr. A shop's admin can also download and upload the catalog as CSV (`GET` / `PUT /api/catalog/csv`). A shop with no settings has a blank header, no technicians, no notice, no Oil Change button, first number 1000000 and shop 1's tax rule.

## The admin app

`apps/admin-app` is a React 19 app built with Vite into `apps/admin-app/dist` (git-ignored; `npx nx build admin-app`). The server serves its `index.html` at `/bills` and `/jobs` to a signed-in admin (anyone else gets a 303 to `/admin`; a "Not built yet" page until it is built) and its files at `/app/assets/` (nothing outside that folder, no folder listings, cached for a year since every name carries its hash). It talks to the API through `@shop/api-client` (Orval's TanStack Query hooks); the filters, the page and the open bill live in the URL query. `npx nx test admin-app` runs its Vitest tests (jsdom, Testing Library, a mocked `fetch`). It loads nothing from the internet: system fonts, no CDN.
