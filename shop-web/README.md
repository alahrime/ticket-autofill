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
| `DATABASE_URL` | the server and the `admin` command | The database as the app role, e.g. `postgres://myopic_app:<password>@127.0.0.1:5432/myopic`. Required. |
| `DATABASE_OWNER_URL` | the `migrate` command only | The same database as its owner role. The running server never needs it. |
| `MYOPIC_SHOP` | the server and the `admin` command | The slug of the one shop the sign-in pages serve (default `shop-1`). After sign-in, every request takes its shop from its session. |
| `TEST_DATABASE_URL` | the api tests and pages-e2e | An owner or superuser URL of a scratch server: the tests make `myopic_app` if missing, a migrated template database, and one database per test file, dropped afterwards. |
| `SHOP_ROOT`, `SHOP_PORT` | the server | The folder holding `web/`, `vehicles.json`, `setup_code.txt` and `shop.log` (default: found by walking up to `web/admin.html`), and the port (default 8081). |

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
node apps/api/dist/main.js admin "Owner Test"   # or open /setup with the code in setup_code.txt
node apps/api/dist/main.js
```

- **The server refuses to start** while a migration is missing from `schema_migrations`, and says to run `migrate`. Add a migration by appending to `MIGRATIONS` in `libs/pg/src/migrations.ts`; never edit one that has shipped.
- **Shops are added by hand** (the `INSERT` above) until the owner console (phase 6). With no row for `MYOPIC_SHOP`, the server still starts and the sign-in pages say "This shop isn't set up yet."
- **`admin <name> [--shop <slug>]`** makes or resets an admin of `MYOPIC_SHOP`'s shop, or of the shop `--shop` names.
- **`shop-setup --shop <slug> <folder>`** sets a shop's settings, logo and parts catalog (as the app role, `DATABASE_URL`, in one transaction) from `<folder>`'s `shop-settings.json` (v1's `shop` and `technicianNames`, plus optional `billNotice`, `oilChange`, `firstInvoiceNo` and `taxRule: {taxRatePercent, taxLabor, taxSupplies, suppliesPercent, suppliesCapDollars}`) its first `logo.png`, `logo.jpg`, `logo.jpeg` or `logo.svg`, and `parts.csv` (v1's format; it replaces the whole catalog). A missing key or file leaves its setting as it is; a bad key or file changes nothing and is named; an unknown key in `shop-settings.json` is warned about on stderr. A shop's admin can also download and upload the catalog as CSV (`GET` / `PUT /api/catalog/csv`). A shop with no settings has a blank header, no technicians, no notice, no Oil Change button, first number 1000000 and shop 1's tax rule.

## The admin app

`apps/admin-app` is a React 19 app built with Vite into `apps/admin-app/dist` (git-ignored; `npx nx build admin-app`). The server serves its `index.html` at `/bills` and `/jobs` to a signed-in admin (anyone else gets a 303 to `/admin`; a "Not built yet" page until it is built) and its files at `/app/assets/` (nothing outside that folder, no folder listings, cached for a year since every name carries its hash). It talks to the API through `@shop/api-client` (Orval's TanStack Query hooks); the filters, the page and the open bill live in the URL query. `npx nx test admin-app` runs its Vitest tests (jsdom, Testing Library, a mocked `fetch`). It loads nothing from the internet: system fonts, no CDN.
