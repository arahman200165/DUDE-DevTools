# AGENTS.md — apps/web/src/app/guest/

The guest app (32-SS6, PD-278): a second Angular entry (`main.guest.ts`, build target `guest`, `deployUrl` `/guest/`) the Hub serves at `/shared` to people who are not the owner. It is not part of the owner shell: no tool, route or shell file of the owner app knows it.

- No owner stores, tool registry, persistence, service worker or owner transports, and no storage of any kind. `scripts/check-guest-bundle-budgets.mjs` fails on a forbidden module and over 550 kB of initial JavaScript plus CSS.
- Call the Hub only through `GuestApi`. Import from `@dude-devtools/contracts/hub/guest-paths` and `@dude-devtools/api-client/<file>`; contract schema files are `import type` only (never the `contracts/hub` barrel: it carries TypeBox).
- Theme tokens only; `check:design` scans this directory in full.
- A public link's page (`public/`, `/s/`) is lazy too and reuses the pages and readers through the `GuestContent` seam (`guest-content.ts`), so a shared page or reader asks that, never `GuestApi` directly. The item page and every reader (`readers/`) are lazy (`loadComponent` or `@defer`); `GUEST_ROUTES` in the budget script holds each route's ceiling. Readers draw shared content read only, with no document session: a view-only guest's write closes the socket. Editing (`edit/`, signed-in guests only, each piece behind `@defer` and its capability) uses the owner's portable `SaveSphereDocSession` over `edit/guest-doc-link.ts`, writes nothing on open, keeps unsent changes in memory only, and calls changes through `GuestWriteApi` so none of it is in the initial bundle. Readers are built from the portable SaveSphere packages, never by importing an owner reader component (it would drag owner stores into the graph).

Serving, CSP and headers: `apps/hub/src/server/static.ts`. Spike: `docs/delivery/spikes/ss6/guest-app/RESULTS.md`.
