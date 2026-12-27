# Myopic (v2)

Myopic is a service for auto-repair shops: the technician's phone page, the admin's ticket board, our own bills and printing, bill history, and price suggestions. Today everything lives on one PC in one shop, so a dead disk, a theft or ransomware could take every ticket and bill with it. v2 turns it into one hosted service that many shops sign in to, each walled off from the others, with off-site encrypted backups, stronger sign-in and an audit trail. It is built to be run by one person.

## Where things are

- **v1** (the version the original shop runs on its PC) lives on `main` and is tagged `v1.0`. It is not changed by v2 work.
- **v2** is built on branches off it, in phases. Phase 1 removed the Python, InvoMax and shop-PC code, leaving the cloud core: a TypeScript server and React admin app in `shop-web/`. Phase 2 (this branch) moved all data into one Postgres database, where every shop's rows carry `shop_id` and forced row-level security keeps shops apart.
- **Phase 3 (per-shop settings, catalog, and tax and supplies rules) is next.**

## Run it locally

```
cd shop-web
npm ci
eval "$(tools/pg-local.sh)"   # a throwaway Postgres 16 for the tests; prints TEST_DATABASE_URL
npx nx run-many -t lint typecheck test build
NX_DAEMON=false npx nx e2e pages-e2e
```

The tests need `TEST_DATABASE_URL`: an owner or superuser URL of a scratch Postgres 16 server (`tools/pg-local.sh` makes one; CI uses a `postgres:16` service).

The server reads these variables:

- `DATABASE_URL`: the database as the app role `myopic_app` (required).
- `DATABASE_OWNER_URL`: the same database as its owner, read only by `node shop-web/apps/api/dist/main.js migrate`. The server refuses to start until every migration is applied.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `APP_ORIGIN` (e.g. `https://app.example.com`): Continue with Google. Until all three are set the server starts and the sign-in screen says "Sign-in isn't set up yet."
- `OIDC_ISSUER` (default Google's) and `MYOPIC_TECH_SIGNIN` (`on` or `off`, the default: technicians don't sign in in v2.0).

`shop-web/README.md` has the full steps: the app role, `migrate`, adding a shop, and the first admin's invite (`node shop-web/apps/api/dist/main.js invite --shop <slug> <email>`). Run `npx nx build api` before `node shop-web/apps/api/dist/main.js`. `SHOP_ROOT` is optional: the server walks up from its own folder to the one holding `web/admin.html`, and that folder holds `vehicles.json`. A shop's settings (bill header, technicians, notice, Oil Change, tax rule, first invoice number, logo) and its parts catalog are in Postgres: the owner loads them with `node shop-web/apps/api/dist/main.js shop-setup --shop <slug> <folder>` from a `shop-settings.json`, `logo.*` and `parts.csv` in v1's format. `/bills` and `/jobs` need the admin app built (`npx nx build admin-app`).

## Design and plans

- Design: `docs/superpowers/specs/2026-12-09-hosted-multi-shop-design.md`
- Phase plans: `docs/superpowers/plans/`
- What phases 1 and 2 changed and what later phases must know: `docs/superpowers/V2-HANDOFF.md`
- v1's handoff, kept as it was: `docs/superpowers/HANDOFF.md`
