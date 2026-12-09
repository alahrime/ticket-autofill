# Myopic (v2)

Myopic is a service for auto-repair shops: the technician's phone page, the admin's ticket board, our own bills and printing, bill history, and price suggestions. Today everything lives on one PC in one shop, so a dead disk, a theft or ransomware could take every ticket and bill with it. v2 turns it into one hosted service that many shops sign in to, each walled off from the others, with off-site encrypted backups, stronger sign-in and an audit trail. It is built to be run by one person.

## Where things are

- **v1** (the version the original shop runs on its PC) lives on `main` and is tagged `v1.0`. It is not changed by v2 work.
- **v2** is built on branches off it, in phases. This branch is phase 1: the Python, InvoMax and shop-PC code is gone and what is left is the cloud core, a TypeScript server and React admin app in `shop-web/`.
- **Phase 2 (Postgres, with `shop_id` and row-level security) is next.**

## Run it locally

```
cd shop-web
npm ci
npx nx run-many -t lint typecheck test build
NX_DAEMON=false npx nx e2e pages-e2e
```

More in `shop-web/README.md`. The server needs a data folder (`SHOP_ROOT`) that holds `web/admin.html`; `node shop-web/apps/api/dist/main.js admin <name>` makes the first admin.

## Design and plans

- Design: `docs/superpowers/specs/2026-12-09-hosted-multi-shop-design.md`
- Phase plans: `docs/superpowers/plans/`
- What phase 1 removed and what later phases must know: `docs/superpowers/V2-HANDOFF.md`
- v1's handoff, kept as it was: `docs/superpowers/HANDOFF.md`
