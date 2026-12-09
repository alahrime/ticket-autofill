# shop-web

Myopic v2's server and admin app (TypeScript, Express 5, `node:sqlite` until phase 2 moves to Postgres), in an Nx monorepo.

- `apps/api` - the Express server (listens on `127.0.0.1:8081`)
- `libs/domain` - pure domain code, imported as `@shop/domain`
- `apps/admin-app` - the React admin app (Vite, React 19; Bill history at `/bills`, job mapping at `/jobs`)

```
npm ci
npx nx test api
npx nx build api
npx nx run-many -t lint typecheck test build
NX_DAEMON=false npx nx e2e pages-e2e
```

`node:sqlite` runs fine under Jest (see `apps/api/test/sqlite.spec.ts`), so `better-sqlite3` is not needed.

## The admin app

`apps/admin-app` is a React 19 app built with Vite into `apps/admin-app/dist` (git-ignored; `npx nx build admin-app`). The server serves its `index.html` at `/bills` and `/jobs` to a signed-in admin (anyone else gets a 303 to `/admin`; a "Not built yet" page until it is built) and its files at `/app/assets/` (nothing outside that folder, no folder listings, cached for a year since every name carries its hash). It talks to the API through `@shop/api-client` (Orval's TanStack Query hooks); the filters, the page and the open bill live in the URL query. `npx nx test admin-app` runs its Vitest tests (jsdom, Testing Library, a mocked `fetch`). It loads nothing from the internet: system fonts, no CDN.
