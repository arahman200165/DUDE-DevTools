# Spike 1051: the guest app (32-SS6, PD-268, PD-270, PD-278)

Run 2026-12-29 on `master` (d2fad920 and later), Windows 11, Node 24, real production builds. No tracked file was edited: the guest entry was built by overriding options on the `ng build` command line.

## Verdict: go with plan changes

A second entry is feasible. The **unedited** `SaveSphereEditor`, `SaveSpherePdfReader` and `SaveSphereCanvasViewComponent` render a note, a PDF and a canvas from a separate bootstrap, under a strict CSP, with DI providers only (`src/seams.ts`). The lazy-route-tree fallback is not needed. The plan changes below are needed before it is safe or small.

## Measured

Raw bytes of the built files (kB = 1000 bytes), brotli in brackets. "+" is what the route adds to the initial closure.

| | Reuse owner components | Portable packages only (floor) |
| --- | --- | --- |
| Initial JS | 248.9 (68) | 220.6 (60) |
| Global CSS (the owner's `styles.css`) | 93.2 (13) | 93.2 (13) |
| + note | 1379 (357) | 666 (184) |
| + PDF, route | 1453 (376) | 3.7 (2) |
| + PDF, dynamic runtime | 507 (130) pdf.js | 680 (177) viewer and pdf.js |
| pdf.js worker | 1262 (330) | same |
| + canvas | 1423 (373) | 180 (54), render only |
| KaTeX, only for math | 262 (64) | same |

The floor column is not feature-equal: no toolbar, find, thumbnails, annotations, cards or interaction (`src/thin-*.ts`).

Why reuse is heavy (bytes in the note route):

- `@dude-devtools/tool-registry` **276 kB**: `PersistenceService` imports `TOOL_METADATA`; the ink settings and `AppearanceService` use it.
- `core/savesphere` **151 kB**: `SaveSphereStore`, `SaveSphereImages`, the port and transport token factories with their owner adapters. Providing a stub for a class token still bundles the class.
- `typebox` **100 kB**: the `@dude-devtools/contracts/hub` barrel.
- The PDF reader imports `INK_LOCAL_ORIGIN` from the `savesphere-editor` barrel, so the PDF route carries Tiptap, ProseMirror and the canvas engine.

## Proposed budgets (raw, enforced like `check-savesphere-bundle-budgets.mjs`)

| Area | Warn | Error |
| --- | --- | --- |
| Guest initial JS plus CSS (list, sign-in, shell) | 450 kB | 550 kB |
| + note reader and editor | 950 kB | 1.1 MB |
| + PDF, excluding worker | 1.2 MB | 1.4 MB |
| + canvas | 1.2 MB | 1.4 MB |
| pdf.js worker | | 1.7 MB (as today) |

The route ceilings assume the registry, TypeBox and owner-store cuts (about 500 kB of the measured 1.38 MB). Those cuts were not built. Also add a forbidden-module list for the whole guest graph: `tool-registry`, `savesphere.store`, the Hub-web and desktop adapters, `core/hub-web`, the IndexedDB cache and capture modules. The owner's 1.5/1.6 MB initial budget is unaffected.

## Found by running it

1. **A read-only editor writes to its document and sends the change.** `[readOnly]="true"` showed "pending upload (2 waiting)" and sent a Yjs update adding `blockId` and new structs (two different seeds built by `markdownToDoc`). Under PD-274 and spike 1050 the Hub would refuse this and close a viewer's socket. `SaveSphereDocSession` needs a receive-only mode that never sends step 2 or updates.
2. **The appearance mirror writes the owner's key.** Opening the canvas wrote `localStorage['dude-devtools:v1:settings:appearance']` although a memory backend was installed: `mirrorAppearanceForPrepaint` bypasses it, and the guest app shares the owner's origin. It needs a switch.
3. **The canvas view has no read-only input.** Read-only was forced with `trashed`, which shows "This canvas is in the trash".
4. **The PDF reader without item ids shows "Opening the annotation layer…" forever.** A public reader needs an explicit "no annotations" state.
5. **`providedIn: 'root'` services see the owner port.** `SaveSphereImages` and `SaveSphereCanvasCards` must be re-provided beside a route-level `SAVESPHERE`, or they inject the owner factory.

Nothing else was written: no IndexedDB, Cache, service worker registration or `/api` request on any of the three routes (note and PDF wrote no storage at all).

## Seams

Already there: `SAVESPHERE`, `SAVESPHERE_DOC_TRANSPORT`, `SAVESPHERE_INK_RECOGNIZER`, `PDF_RUNTIME_LOADER`, `port.blobUrl` (guest blob URLs), `installLocalBackend` (memory storage), `createHubWebDocTransport({ socketUrl })` (guest socket path). `src/snapshot-transport.ts` shows that a public link needs no socket: a fake link over one HTTP snapshot drives the unchanged session and renderers.

To add (small, in owner code): tokens or narrow interfaces for ink settings, note search and create, "can capture tasks", images, and the appearance revision, so the store, capture store and `PersistenceService` are not imported; a manifest-scope lookup that `PersistenceService` receives instead of importing; subpath imports instead of the `contracts/hub` and `savesphere-editor` barrels.

## Build and serving

- **Today:** `ng build --configuration production,hub` writes `dist/hub-web/browser`; `add-hub-static.mjs` adds `hub-worker.js`; the Hub's static handler (`server/static.ts`) answers every extensionless GET outside `/api` with the root `index.html`. The worker registers at scope `/` when `BUILD_HOST === 'hub'`, and `ngsw-config.hub.json` `navigationUrls` is `/**` minus dotted paths, `/api` and `/sandbox`, so **it would answer `/shared` and `/s/` with the cached owner shell**.
- **Needed:**
  1. A `guest` build target (own entry, index, assets limited to what it uses, no service worker), with `deployUrl: /guest/`, copied to `hub-web/browser/guest/` after the ngsw step. Verified: with `--deploy-url /guest/` and `<base href="/">` all routes render and the worker loads from `/guest/`.
  2. Static handler: `/shared`, `/shared/*`, `/s`, `/s/` answer `guest/index.html`.
  3. `ngsw-config.hub.json`: add `!/shared`, `!/shared/**`, `!/s`, `!/s/**`, `!/guest/**`. Checked with the Angular config generator: those paths then go to the network and owner paths stay. A browser holding the old worker serves the owner shell until it updates.
  4. `ensureKatexStylesheet` resolves against `/`, so it uses the owner build's copy (not exercised).

## CSP

Verified in headless Chromium (no violation; inline Beasties script hashed, as the Hub already does):

```
default-src 'none'; script-src 'self' <inline hashes>; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;
font-src 'self' data:; connect-src 'self' blob:; worker-src 'self'; manifest-src 'self'; frame-src 'none';
object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
```

- No `wasm-unsafe-eval`: the viewer passes no `wasmUrl` and sets `isEvalSupported: false`. JPX or JBIG2 images may therefore not decode; not tested.
- `img-src` without `https:` blocks remote images in shared notes, which is wanted (no guest IP leak).
- The Hub's `onSend` hook gives scripts the owner CSP, which would let the pdf.js worker connect to any HTTPS host. Serve `/guest/*` with the guest CSP too, plus `no-store` and `X-Robots-Tag: noindex` for the two HTML routes.
- Same origin as the owner app: the CSP and the API's credential separation are the protection, not storage isolation.

## Guest tools mode (PD-278)

Feasible with **no manifest change**, in the main Hub build (the tools are not in the guest entry). Make the guest session look like `web-standalone`, as the sample renderer already overrides `hostKind`:

- `main.ts`: when the owner boot ends `signed-out` and a guest session probe succeeds, set a guest flag before bootstrap. An owner session always wins.
- `PlatformService.hostKind` returns `web-standalone` for that flag. Then `hubSessionGuard` already passes, `/hub/*` does not match, `SAVESPHERE`, sync, notifications and Hub settings sections are unavailable. No guard or shell edit for this.
- `app.config.ts` keys the service worker and capture queue on `BUILD_HOST`, not `hostKind`: both need the flag.
- Storage: reuse the technique of `core/sample-data/sample-storage.ts` `expose()` to replace `localStorage`, `sessionStorage` and `indexedDB` with `dude-guest:` namespaced ones. `installLocalBackend` alone misses direct users (history, network history, some tools).
- Local shell destinations (pipelines, workspace, projects, history, settings and so on) stay visible. If "tools-only" must hide them, that is a sidebar and route change (a new recorded shell exception).

Assessed by reading code only; not built or run.

## Not verified

A real Hub, guest session, cookie, socket or static handler; editing, comments, presence, search, history and download; the refactors and therefore the route ceilings; the tools mode; math, ink content, images and item cards; JPX and JBIG2; Firefox, Safari, phones and in-app browsers (Google refuses sign-in in many embedded WebViews); accessibility and theme passes.

## Reproduce

From the repository root, packages built. `make-seed.mjs` regenerates `src/seed.generated.ts`.

```
S=docs/delivery/spikes/ss6/guest-app
npx ng build --configuration production --browser $S/src/main.guest.ts --ts-config $S/tsconfig.guest.json --index $S/src/index.guest.html --output-path dist/spike-ss6-guest --service-worker false --stats-json
node $S/measure.mjs dist/spike-ss6-guest route-note.ts=note route-pdf.ts=pdf route-canvas.ts=canvas
node $S/probe.mjs dist/spike-ss6-guest
```

For the floor use `src/main.thin.ts` and `thin-note.ts=note thin-pdf.ts=pdf thin-canvas.ts=canvas`. In Git Bash, `--deploy-url /guest/` needs `MSYS_NO_PATHCONV=1`.
