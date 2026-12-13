# 32-SS5 spike 1005 (graph and Anki): results

Date: 2026-12-13. Host: Windows 11 (10.0.26300), AMD Ryzen 9 5900X (24 logical cores), 32 GB, NVIDIA RTX 3070 Ti, Node v24.21.0, Chromium 153.0.8010.12 via Playwright 1.63.0 (repo root). Folder: `docs/delivery/spikes/ss5/graph-anki/` (own `package.json`, `.gitignore`; `node_modules/`, `out/`, `.tmp/` ignored; nothing outside this folder was changed, nothing committed). Other spikes ran concurrently on the machine; every timed run below went through the machine-wide bench lock wrapper, except where marked "(not under the lock)".

## Verdict (one row per 1005 proof of PD-242)

| # | Proof | Verdict | Basis (numbers are from the commands in "Reproduce") |
|---|---|---|---|
| 1 | Graph renders 5,000 nodes / 20,000 edges at 30 fps or better on desktop Electron and on the Android WebView, layout off the main thread or capped by an iteration budget | **PASS on the desktop harness; PARTIAL for the 4x-throttled proxy; Electron on a display and the Android WebView are OWED-LIVE-PASS** | Headless 60 Hz Chromium, software raster, 2 runs: pan, zoom, drag all 58.8 to 60 fps, frame p95 16.7 to 16.8 ms, JS work p95 1.0 to 1.7 ms. Layout in a Worker: render 60 fps, p95 16.7 to 16.8 ms while the worker computes. 4x CPU throttle, same software harness: **FAIL, 8.9 to 24 fps** (main thread and CPU raster both throttled: the same pessimistic double penalty SS4 recorded). 4x throttle, headed GPU (RTX 3070 Ti), uncapped: 67 to 128 fps, work p95 5.1 to 9.3 ms, but 3.5 to 12.6 % of frames over 33 ms in pan-mid, pan-labels, zoom-sweep. The throttle did not slow the Worker (see 1b), so the layout part of the proxy is arithmetic only |
| 2 | An `.apkg` parser opens a hostile corpus (zip bombs, traversal, huge collection, malformed `media` map, newer schema) and refuses each within limits with no crash and no write outside staging | **PASS** | 68 cases (15 import, 53 refused): **68/68 as expected, 0 crashes, 0 write calls outside staging, 0 new files outside staging, staging removed on every path, `Object.prototype` untouched**. Slowest case 11.6 s (10,000 media files), peak child RSS 316 MB (50,000 notes) under `--max-old-space-size=256`, peak staged 512 MB only for the 520 MB case that is refused at the cap |
| 3 | (added by the brief) Round trip exporter to parser | **PASS** | records to `.apkg` (latest, legacy 2, legacy 1) and back: equal notes, cards, review log, media bytes; a second export-import is a fixed point. Real Anki desktop open: **OWED-LIVE-PASS** |

Go/no-go reading: **GO** on a canvas graph with an in-house force layout in a Worker, the 5,000 / 20,000 hard cap, and an `.apkg` parser built on the SS3 archive reader. The two open risks are the Android WebView frame rate (the 4x-throttled software harness fails; the GPU proxy passes on average but not at p95) and real-world Anki packages (every fixture here is synthetic, written from the Anki sources).

## Reproduce

All from `docs/delivery/spikes/ss5/graph-anki/`:

```
npm install                       # d3-force 3.0.1 only
node build.mjs                    # esbuild: browser harness, worker, and the Hub modules the Anki code reuses
node --test graph/layouts.test.mjs anki/anki.test.mjs   # 7 graph tests + 13 Anki tests, 20/20 pass (the 68-case corpus is a separate runner)
node graph/layout-bench.mjs --runs 3                         # Node layout bench        -> results/layout-node.json
node graph/size.mjs                                          # bundle sizes             -> results/sizes.json
node graph/run-chromium.mjs --runs 2 --profile desktop        # headless 60 Hz           -> results/chromium-desktop.json
node graph/run-chromium.mjs --runs 1 --profile desktop --throttle 4   # 4x CPU throttle  -> results/chromium-desktop-throttle4x.json
node graph/run-chromium.mjs --headed --uncapped --throttle 4 --runs 1 --only pan-fit,pan-mid,pan-labels,zoom-sweep,drag-static --out results/headed-gpu-uncapped-throttle4x.json
node graph/micro.mjs              # per-draw cost breakdown (edges / nodes / labels), forced raster
node anki/hostile-run.mjs         # the corpus, one child process per case -> results/hostile.json
```

Timed commands were run as `bash .../with-bench-lock.sh <command>`. The layout bench shared the machine with my own fixture smoke runs during its first half (3 runs each, medians shown); the d3 12k/48k runs vary from 18.7 to 27.0 s for that reason and because other spikes ran. `run-chromium.mjs` serves `out/` over `http://127.0.0.1:<port>` because a Worker cannot be created from a `file:` page. Runs per configuration were reduced (2 desktop, 1 throttled, 1 headed) to fit the time budget; the phone profile (`--profile phone`, 412x915 at dpr 3) is built into the harness but was **not run**.

## 1. Graph

### 1a. Synthetic data (`graph/gen.mjs`, seeded)

Chung-Lu power-law expected degree (Pareto 2.2), Zipf-skewed collections, 80 % intended intra-collection edges, 5 % intended orphans, 8 node types, 6 edge kinds (the AI `derived` kind is dashed). Measured (`graphStats`):

| | 5k / 20k | 12k / 48k |
|---|---|---|
| nodes, edges, collections | 5,000, 20,000, 40 | 12,000, 48,000, 80 |
| orphans | 359 (7.18 %) | 824 (6.87 %) |
| intra-collection edges | 72.6 % | 73.3 % |
| degree mean, median, p99, max | 8, 4, 74, 593 | 8, 4, 67, 948 |
| log-log slope of the degree tail | -1.55 | -1.63 |
| largest, smallest collection | 680, 33 | 1,199, 44 |

### 1b. Layout: d3-force 3.0.1 (ISC) against an in-house port (`graph/layouts.mjs`)

The port keeps d3's forces and alpha schedule (link with degree-based strength and bias, many-body charge with Barnes-Hut criterion theta 0.9, x/y gravity, centre, velocity decay) on typed arrays; the charge force uses an implicit fixed-depth grid pyramid (a quadtree with no allocation: counting-sort leaf cells, level sums). **The engine is 82 lines** (123 for the file with d3 wrapper and settle helper). Correctness (tests): one tick of the charge force against the exact O(n^2) force on 1,500 random nodes, relative RMS error **0.0079 (port) against 0.0091 (d3)**; 1,500-node graph settled by both: median edge length 134.3 against 133.9, collection separation 0.5499 against 0.5496; pinning works in both; both deterministic.

Node 24.21 (the Worker's V8), 300-tick budget (alpha reaches its minimum at about tick 300), median of 3 after a discarded warm-up:

| Graph | Engine | Time to settle | Tick median / p95 / max | Edge length median / p95 | Collection separation | Overlap | Same-seed deterministic | Residual movement, last 10 ticks (mean / max) |
|---|---|---|---|---|---|---|---|---|
| 5k/20k | d3-force | **6,523 ms** | 22.1 / 47.6 / 67.5 ms | 210.0 / 808.3 | 0.509 | 0 % | yes | 0.054 / 0.41 |
| 5k/20k | in-house | **1,878 ms** | 6.2 / 8.3 / 9.9 ms | 210.1 / 807.8 | 0.508 | 0 % | yes | 0.055 / 0.40 |
| 12k/48k | d3-force | **23,836 ms** (18.7 to 27.0) | 80.5 / 137 / 177 ms | 299.5 / 1,253 | 0.504 | 0 % | yes | 0.081 / 0.61 |
| 12k/48k | in-house | **5,287 ms** | 15.9 / 19.7 / 24.8 ms | 299.5 / 1,256 | 0.504 | 0 % | yes | 0.080 / 0.74 |

Same quality, 3.5x (5k) and 4.5x (12k) faster per graph. **Stability when data changes**: adding 1 % new nodes (8 links each, placed at their neighbours' centroid) and reheating to alpha 0.3 for 100 ticks moves the existing nodes by a mean of 55.8 (d3) and 57.2 (port) units at 5k, 94.0 and 93.96 at 12k (max about 3,000 and 4,500): **the same for both engines, and too much movement**; a lower reheat (not measured here) is the first thing to try. Incremental reheat time: d3 2,413 ms, port 623 ms (5k).

Browser, Worker, headless 60 Hz, 2 runs, rendering continuously while the layout settles from the initial placement (`layout-worker-*`):

| Engine | Layout wall (page) | Worker compute | Frames while it ran | Main-thread message handling |
|---|---|---|---|---|
| in-house | 2.6 to 3.3 s | 2.8 s | 60 fps, p95 16.7 to 16.8 ms, 0 % over 33 ms, JS work p95 1.0 to 1.4 ms | 2.3 ms in total over the run |
| d3-force | 7.7 to 10.3 s | 9.7 s | 60 fps, p95 16.8 ms, 0 % over 33 ms, JS work p95 1.1 to 1.5 ms | 5.9 ms in total |

The baseline that must not ship, the same 300 ticks in one main-thread task (`layout-main-*`, 2 runs): **in-house blocks the page 2.3 to 2.6 s (worst single tick 16 ms), d3-force 6.2 to 7.5 s (worst tick 43 ms); no frame is produced for that whole time.** Both exceed one frame per tick, so the Worker (not just an iteration budget) is required for 5,000 nodes; a budget alone would only cap the freeze (for example 60 ticks of the port is about 0.4 s).

**The CDP 4x CPU throttle does not throttle the Worker**: layout compute under 4x was 2.1 s (in-house) and 7.4 s (d3), the same as unthrottled. Main-thread work under 4x did slow (the blocking baseline went to 12.2 s and 36.7 s). So the throttled layout time is not a phone estimate. As arithmetic on the measured Node times only (not a measurement): a core 4x slower than this one would settle the port in about 7.5 s and d3-force in about 26 s at 5k/20k.

Sizes (esbuild, minified, tree-shaken, `results/sizes.json`): d3-force engine 14.9 KB min / 5.7 KB gzip (plus d3-dispatch, d3-quadtree, d3-timer, all ISC); in-house engine **3.5 KB min / 1.7 KB gzip**; renderer 4.9 KB / 2.2 KB.

### 1c. Rendering (`graph/renderer.mjs`, Canvas 2D)

Edges are sorted by kind once and drawn as one batched path per kind (the dashed AI kind separately); nodes are bucketed by type, one path and one fill per type, and a node under 1.5 px is a 2 px rect; viewport culling is a linear test over typed arrays (microseconds at 5,000 nodes); labels only at zoom 1.2 or more, highest degree first, at most 120, one per coarse grid cell; colours come from CSS custom properties re-read by `readTokens()` (the app calls it on `AppearanceService.revision()`).

**Finding that shaped the design: in a software raster the cost is the sum of segment lengths, not the segment count.** `graph/micro.mjs` (forced raster; not under the lock, so rough): at the fit zoom the 20,000 edges are 1.41 M px of line and cost 14.5 ms; at zoom 0.58 they are 4.2 M px and 37 to 53 ms; at zoom 1.6 they are 8.3 M px and 111 to 147 ms. Nodes cost 4 to 13 ms, 120 labels cost 0.1 to 1.2 ms. A first harness run without any LOD (headless, 1 run, not under the lock) gave pan-mid 19.9 fps and pan-labels 14.4 fps. **LOD adopted: while the view is changing, the renderer samples every `stride`-th edge so that the drawn line length stays under 1.2 M px (stride 2 at the fit zoom, 4 at mid zoom, 7 at the label zoom); at rest every edge is drawn.** A full-detail redraw costs 18 to 21 ms at the fit zoom and 50 to 59 ms at mid zoom in this software harness (one hitch when a gesture ends); the interacting draw costs 10.7, 19 and 18.9 ms (forced raster) at the three states.

Headless 60 Hz Chromium 153 (old headless shell, SwiftShader, software raster; pessimistic), viewport 1620x920 at dpr 1, scenes of 5,000 nodes / 20,000 edges, 2 runs, median shown (CPU load before the runs 13.9 and 13.3 %). fps over the scenario; frame = rAF interval; "work" = main-thread JS per frame (draw calls, excludes raster):

| Scenario | fps | frame p95 / p99 / max | over 33 ms | work p95 / max | drawn per frame (nodes / edges / labels) |
|---|---|---|---|---|---|
| pan, all in view (fit zoom) | 60.0 | 16.7 / 16.8 / 16.8 | 0 % | 1.1 / 1.4 | 4,980 / 10,002 / 0 |
| pan, mid zoom (3x fit) | 59.7 | 16.7 / 16.8 / 33.4 | 0.3 % | 1.6 / 3.3 | 3,811 / 4,524 / 0 |
| pan with labels (zoom >= 1.2) | 60.0 | 16.8 / 16.8 / 16.8 | 0 % | 1.0 / 1.2 | 1,367 / 1,427 / 120 |
| zoom sweep (0.8x fit to 4x) | 59.9 | 16.8 / 16.8 / 33.3 | 0 % | 1.4 / 1.9 | 2,830 / 5,724 / 50 |
| drag a hub, static layout | 59.2 | 16.8 / 33.4 / 33.5 | 1.1 % | 1.7 / 2.0 | 4,241 / 4,862 / 0 |
| drag a hub, live layout (port in the Worker, positions streamed every 8 ms) | 54.0 | 33.4 / 33.4 / 33.5 | 5.1 % | 1.7 / 2.0 | 4,256 / 4,852 / 0 |
| drag a hub, live layout (d3-force) | 51.5 | 33.4 / 33.4 / 33.5 | 5.9 % | 1.8 / 2.1 | 4,249 / 4,848 / 0 |
| 12k/48k raw (over the cap), pan | 58.2 | 33.3 / 33.4 / 33.4 | 1.2 % | 2.1 / 2.3 | 11,950 / 16,001 / 0 |
| 12k/48k aggregated to 80 cluster nodes, pan | 60.0 | 16.7 / 16.8 / 16.8 | 0 % | 0.4 / 0.5 | 79 / 2,305 / 77 |

Main-thread cost of the live layout: 0.03 to 0.04 ms per position message (a Float32Array copy and a loop).

**4x CPU throttle on the same software harness (1 run): FAIL**, 8.9 to 24 fps (pan-fit 19.9, pan-mid 8.9, pan-labels 11.8, zoom-sweep 17.2, drag-static 10.8, drag-live 10.8, layout-worker 21.8 to 23.3, aggregated pan 18.5, 12k raw 11.0), p95 50 to 183 ms. JS work stays 1.6 to 11.9 ms per frame, so the time is the throttled CPU raster. SS4 found the same for its canvas on this harness and read the GPU path as the realistic proxy.

**4x CPU throttle, headed Chromium on the RTX 3070 Ti, vsync and frame cap off (1 run)**: this session shows the frame-pacing caveat SS4 documented (intervals measure the pipeline, not a display), so read the work column and the tail:

| Scenario | fps (uncapped) | frame p95 / p99 | over 33 ms | work p95 / max |
|---|---|---|---|---|
| pan, fit | 128 | 21.9 / 23.6 | 0 % | 5.1 / 12.9 |
| pan, mid | 71 | 29.5 / 43.4 | 3.5 % | 8.0 / 12.6 |
| pan, labels | 82 | 41.6 / 42.6 | 12.6 % | 5.2 / 5.7 |
| zoom sweep | 90 | 40.5 / 74.9 | 6.4 % | 7.5 / 14.5 |
| drag hub, static | 67 | 28.5 / 43.2 | 1.7 % | 9.3 / 13.1 |
| 12k/48k raw pan | 59 | 34.5 / 50 | 6.2 % | 14.1 / 24.8 |
| 12k/48k aggregated pan | 288 | 14.8 / 20 | 0.2 % | 1.4 / 1.7 |

Reading: on a GPU raster, 4x-throttled main-thread work stays under 10 ms for every 5,000/20,000 scenario (median fps well above 30), but a tail of 3.5 to 12.6 % of frames over 33 ms means "30 fps at p95" is not shown for pan-with-labels or the zoom sweep. Whether an S25 Ultra WebView holds 30 fps is **OWED-LIVE-PASS** and so is Electron on a physical display. If the device pass shows misses, the LOD levers already in the renderer are `edgePxBudget` (lower it), the label cap, and dropping labels while a gesture runs.

### 1d. Aggregation above the cap (`aggregateByCollection`)

A 12,000-node / 48,000-edge graph (over the 5,000 / 20,000 cap) collapses to **80 cluster nodes (one per collection, size = member count) and 2,305 aggregated edges (weight = link count)** in 11 to 20 ms on the main thread plus a 20 to 22 ms layout (300 ticks), with this banner text: "This graph has 12,000 items and 48,000 links, over the 5,000 / 20,000 limit, so items are grouped by collection. Open a collection to see its items." The rendered view holds the budget (79 nodes, 2,305 edges; 60 fps headless, 288 fps uncapped GPU at 4x throttle). Opening collections re-expands them one by one while the rendered node count stays at or under 5,000; an expansion that would exceed the cap is refused and listed in `refusedExpansions` (tested). A graph under the cap is returned unchanged. Rendering the same 12k/48k graph raw is possible at the pan level (58 fps headless, interacting LOD on), but its layout takes 4.5 to 5.3 s (port) or 18.7 to 27 s (d3-force), so the cap is set by layout time, not drawing.

### 1e. Accessibility

`tableRows(graph, { text, collection, orphansOnly, limit })` in `graph/gen.mjs` is the keyboard list / table alternative: a 10-line projection of the same arrays (label, type, collection, link count), filterable and sortable, needing no layout; tested. Roving focus over the visible subset and "go to neighbour" are the same index arithmetic over `src`/`dst`. Not built (a note, as asked).

### 1f. Library or port, and the cap

**Recommendation: the in-house port, no force-layout dependency.** Same layout quality, deterministic, 3.5x to 4.5x faster per layout (1.9 s against 6.5 s at 5k, 5.3 s against 23.8 s at 12k), 3.5 KB minified instead of 14.9 KB plus three packages, and 82 lines that are covered by an exact-force test. d3-force (ISC) stays the fallback if the port ever needs features it lacks (it has no clustering force, collision force or per-link strengths other than d3's default rule). **Hard cap: 5,000 nodes and 20,000 edges as PD-251 says**, aggregation above it, layout always in a Worker, and a LOD budget of about 1.2 M px of edge length while the view is changing.

## 2. Anki `.apkg` / `.colpkg`

### 2a. Formats (read from the Anki sources on 2026-12-13: `import_export.proto`, `package/meta.rs`, `package/media.rs`, `storage/schema11.sql`, `upgrades/schema14_upgrade.sql`, `schema15_upgrade.sql`, `notetypes.proto`)

| Format | Contents | Schema |
|---|---|---|
| legacy 1 (no `meta`) | `collection.anki2`, `media` JSON `{"0":"name"}`, media files named by index | 11 (JSON `models` and `decks` in `col`) |
| legacy 2 ("Support older Anki versions") | `meta` (protobuf version 2, optional), `collection.anki21` (real), `collection.anki2` (a stub), `media` JSON, media files | 11 |
| latest (Anki >= 2.1.50 **default**) | `meta` = protobuf `PackageMetadata { version = 1 }` (3), `collection.anki21b` = **zstd** of SQLite, `media` = **zstd** of protobuf `MediaEntries { name = 1, size = 2, sha1 = 3, legacy_zip_filename = 255 }`, each media file zstd | 18 (`notetypes`, `fields`, `templates`, `decks` tables with protobuf `config`; `unicase` collation) |

`.colpkg` has the same zip layout (a whole collection instead of some decks). `meta` version above 3 or `col.ver` above 18 is refused (`package-too-new`, `schema-too-new`); 12 to 17 are `schema-unsupported`.

**Decision on anki21b: PARSE it.** It is what Anki exports by default; refusing it would reject most real files and tell the user to re-export with a checkbox. Cost: Node 24's built-in `zlib.zstdDecompress*` (no dependency), a 60-line protobuf codec (`anki/proto.mjs`, no protobufjs), and about 25 lines to read schema 18. Not parsed: schema 12 to 17 intermediate files (Anki never writes them into packages).

**Finding (research, to be verified on a real file): `unicase`.** Schema 18 declares `COLLATE unicase` (a collation Anki registers itself) on `fields`, `templates`, `notetypes` and `decks`. On a fixture built to the same DDL, plain SQLite (and `node:sqlite`, which has no way to register a collation) failed with `no query solution` and `no such collation sequence: unicase`. The parser therefore **rewrites the schema text in the staged copy before opening it**, same length, `unicase` to `BINARY ` (it walks the `sqlite_master` btree from page 1 and touches only its leaf pages; `patchUnicase`), and then opens the file read-only. The fixture result is a hypothesis about real files: **OWED-LIVE-PASS**.

### 2b. Parser (`anki/parser.mjs`), reuse and design

Reused unmodified from SS3 (PD-197): `openImportArchive` (fflate streaming reader: path rules, duplicate refusal, per-entry and total caps, ratio guard), `htmlToMarkdown` and `precheckHtml` (the allowlist converter, with `linkedom` loaded lazily) through `anki/hub-reuse.ts` and esbuild. SQLite is `node:sqlite` (the Hub's), compression is `node:zlib`. **No new dependency** except d3-force in this spike's own `package.json` (not recommended).

`stageApkg(file, stagingDir)` writes only inside the staging directory, with names it generates (`db/<fixed name>`, `media/<n>.bin`, `items.jsonl`); an entry name is a lookup key, never a path (the one writer checks `resolve(...)` stays inside staging and opens with `wx`). `preview()` writes nothing; `commit(sink)` is the only call that reaches the caller's sink; `discard()` removes the staging directory; any failure removes it.

Limits (`APKG_LIMITS`): 200 MB compressed (`stat` before reading), 500 MB expanded (counted after zip and zstd, in staging), 50,000 notes, 10,000 media files (PD-250); proposed here: 250,000 cards, 2,000,000 revlog rows, 100 MB per media file, 1 MiB per note (read through a `length()` gate so an oversized cell is never loaded), 16 MiB for any JSON or `meta`, 10,100 zip entries, ratio 100 (the SS3 default is 250), 64 schema objects, a 120 s wall clock checked cooperatively (the Hub's parse worker adds the hard kill).

Defences, in order: central-directory pre-check (symlink mode bits, encryption flag, ZIP64 markers, duplicate names, declared sizes); streaming caps from the SS3 reader; zstd guarded by a window cap (`ZSTD_d_windowLogMax` 26), a byte cap and a ratio guard; SQLite header check (page count against the file and against the 500 MB budget) before open; open `readOnly` with `defensive` (on by default in Node 24.21, which blocks `writable_schema`), no extension loading, `trusted_schema=OFF`, `query_only=ON`, `mmap_size=0`, `hard_heap_limit` 256 MB, `max_page_count`; schema gate (any trigger, view or virtual table, a generated column on an Anki table, more than 64 objects, or a missing Anki table is a refusal); then an **authorizer** that allows only SELECT of the Anki tables and the functions `count, length, min, max, typeof` (the authorizer passes the function name as the third argument, not the second); templates are never read for execution, only their text is compared with field names to tell reversed from basic. Media map: parsed into a `Map`, keys must be 1 to 6 digits (anything else, `__proto__` included, is ignored with a count), names become display names only (control characters, separators, `:`, trailing dots and Windows reserved names are cleaned, never used as a path).

Mapping (PD-250): basic (2 fields, 1 template), reversed (2 fields, 2 templates, template 2 shows field 2 and not field 1), cloze (`type` 1; card ord = cloze number minus 1; `{{c1::text}}` kept), any other note type imported as basic with a `note-type-other` count (and templates beyond the first dropped with `card-dropped-other-template`). Fields become Markdown through the SS3 converter: `<img src="cat.png">` becomes `[image: cat.png](media:N)` and `[sound:x]` becomes `[audio: x](media:N)` only for files in the package; unreferenced media is not imported. Card state is carried as a `legacy` block (state, suspended, buried, due date, interval, ease, reps, lapses). Revlog rows become review-log entries (rating 1 to 4, time, duration capped at an hour, kind, interval); rows with ease 0 or type 4 (manual) and rows for unknown cards are counted, not imported. Filtered-deck cards use their original deck.

### 2c. Hostile corpus (`anki/hostile.mjs`, `node anki/hostile-run.mjs`, `results/hostile.json`)

Each case runs in its own child (`node --max-old-space-size=256`, 120 s kill) next to a canary directory; all `fs` and `fs/promises` write calls are traced (wrapped before the parser is imported) and the sandbox tree is diffed. Time is the child's stage time (zip, SQLite, mapping); RSS is the child's peak. 68 cases: 53 refused, 15 imported; **68/68 as expected**.

| Case | Outcome | Time | Peak RSS | Peak staged |
|---|---|---|---|---|
| zero-stream bomb, 600 MiB in about 600 KB, honest header | refused `entry-too-large` (from the header) | 6 ms | 51 MB | 0 |
| same stream, header lies "1,000 bytes" | refused `ratio` | 254 ms | 137 MB | 49 MB (the ratio guard stops it at 48 MB staged; it was 148 MB at the SS3 default ratio 250) |
| central directory declares 3 GiB | refused `declared-too-large` | 2.5 ms | 51 MB | 0 |
| 520 MiB of ratio-3 text, header lies | refused `entry-too-large` at the 500 MiB cap | 4.8 s | 124 MB | 512 MB |
| 201 MB stored file | refused `too-large-compressed` | 0.5 ms | 51 MB | none |
| nested zip bomb (media 0 is a zip of 1 GiB zeros, 1 MB) | imported as an unreferenced opaque file, dropped; never opened | 230 ms | 70 MB | 1 MB |
| zip used as `collection.anki2` | refused `sqlite-malformed` | 12 ms | 51 MB | 4 KB |
| 10,200 entries | refused `too-many-entries` | 3 ms | 51 MB | 0 |
| 10,001 media / 10,000 media | refused `too-many-media` / imported | 7.6 s / 11.6 s | 193 / 238 MB | 34 / 217 KB |
| traversal: `../x`, `a/../../x`, `..\x`, `.. /x`, absolute path, `C:\x`, `\\srv\sh\x`, `//srv/sh/x`, NUL in name (8 cases) | all refused `unsafe-path` | 9 to 11 ms | 52 MB | 0 |
| unix symlink entry / duplicate names / encrypted flag / ZIP64 marker | refused `zip-symlink` / `duplicate-path` / `zip-encrypted` / `zip-unsupported` | 2.5 to 3.2 ms | 50 MB | 0 |
| truncated / random bytes / empty file | refused `malformed-zip` | 2.6 to 5.7 ms | 50 MB | 0 |
| entries named `CON`, `NUL.txt`, `aux`, `LPT1`, `foo.`, trailing space | imported; 7 `unknown-entry` counts; staging holds only generated names | 215 ms | 70 MB | 24 KB |
| media JSON with `__proto__`, `constructor`, `prototype` keys | imported; 3 keys ignored; `Object.prototype` unchanged | 210 ms | 70 MB | 24 KB |
| media JSON 20 MiB / array / invalid / 200,000-deep `[` | refused (`ratio`, `media-map-invalid` x3) | 19 to 63 ms | 52 to 95 MB | 0 to 219 KB |
| media JSON with 10,001 keys / wrong value types | refused `too-many-media` / imported with names dropped | 33 / 227 ms | 58 / 70 MB | |
| media names: NUL, `CON`, `NUL.txt`, `../../x.png`, `C:\x.png`, 300 chars, RTL override | imported; 8 renamed; no file has any of those names | 178 ms | 70 MB | 25 KB |
| header claims 2^31-1 pages / 1,000 pages in a 5-page file / magic plus garbage / half a file | refused `sqlite-too-large` / `sqlite-malformed` x3 | 16 to 19 ms | 52 MB | 12 to 24 KB |
| trigger / view / virtual table / generated column / 5,000 tables / `cards` text garbage | refused `sqlite-hostile-schema` x4, `ratio` (20 MB schema), `sqlite-malformed` | 18 to 154 ms | 52 to 107 MB | 24 KB to 10.8 MB |
| missing Anki tables | refused `sqlite-not-anki` | 17 ms | 52 MB | |
| `col.ver` 19 / 12 / latest with 17 / meta version 4 | refused `schema-too-new` / `schema-unsupported` x2 / `package-too-new` | 17 to 24 ms | 52 MB | |
| 50,001 notes / 50,000 notes | refused `too-many-notes` / imported | 164 ms / 2.7 s | 112 / 316 MB | 5 MB |
| 2,000,001 revlog rows | refused `too-many-reviews` | 513 ms | 123 MB | 53 MB |
| 3 MiB field / 150,000 nested `<div>` / 400,000 tags | imported; `field-too-large` x1 / `field-too-complex` x1 / x2 | 186 to 226 ms | 71 to 79 MB | |
| WAL-mode header | imported; every write inside staging | 172 ms | 70 MB | 24 KB |
| zstd bomb as collection / as media (600 and 200 MiB of zeros) | refused `ratio` after 8 MiB | 48 / 56 ms | 61 MB | 8.2 MB |
| zstd garbage / media list garbage / meta garbage / latest without collection / 10,001 media entries / bad media SHA-1 | refused `malformed-zip` / `media-map-invalid` / `meta-invalid` / `no-collection` / `too-many-media`; SHA-1 mismatch imported with the file dropped (`media-bad-hash`) | 6 to 34 ms | 51 to 61 MB | |

Containment evidence: **0 write calls outside the staging directory (about 4 to 48 traced write calls per case; 40,008 for the 10,000-media case), 0 new files outside it, the canary untouched, staging removed after every case, no `CRASH`**. Native SQLite I/O is not visible to the trace, so the sandbox-tree diff is what covers it. The `10,000 media` cost (11.6 s) is per-file staging overhead under write tracing: about 1 ms per media file.

Not exercised (named so they are not assumed): a zstd frame that declares a very large window (the window cap is set but no such frame was built); a file with an overflowing `sqlite_master` record; a real Anki file of any version; concurrent imports.

### 2d. Round trip (`anki/exporter.mjs`, test "round trip")

Records to `.apkg` in latest, legacy 2 and legacy 1 and back through the parser: equal records (the optional-reversed note type comes back as plain Basic, so only its type name differs), equal media bytes, equal review log (the manual and orphan revlog rows are counted on import and are not exported), and a second export-import is a fixed point. The exporter writes stock Basic, Basic (and reversed card) and Cloze note types, media as files with the protobuf or JSON map, and the review log as revlog. **A real Anki desktop (and AnkiDroid) open of the exporter output: OWED-LIVE-PASS.**

## Pinned dependencies

| Package | Version | Licence | Size | Use | Recommendation |
|---|---|---|---|---|---|
| d3-force | 3.0.1 | ISC | 14.9 KB min / 5.7 KB gzip with d3-dispatch 3.0.2, d3-quadtree 3.0.2, d3-timer 3.0.2 (all ISC); 54.6 KB unpacked | comparison engine only | **not adopted** |
| in-house layout | (this folder) | repo licence | 3.5 KB min / 1.7 KB gzip, 82 lines | recommended | adopt |
| fflate | repo root 0.8.x | MIT | already in the Hub | zip reader (`import-archive.ts`, reused) | reuse |
| linkedom | repo root 0.18.15 | ISC | already in the Hub | DOM for the HTML converter | reuse |
| node:sqlite, node:zlib (zstd) | Node 24.21.0 built-ins (SQLite 3.53.4) | | | collection reader, zstd | built-in |
| playwright 1.63.0, esbuild | repo root | Apache-2.0 / MIT | | harness | dev only |

## Recommended amendments

**PD-250 (flashcards and Anki)**
- Parse `collection.anki21b` (zstd, schema 18, protobuf `meta` and media list); refuse `meta` version above 3 and `col.ver` above 18 with a clear message; accept `col.ver` 11 and 18 only. Offer "re-export with Support older Anki versions" only for the refused cases.
- Add to the limit list: 250,000 cards, 2,000,000 review rows, 100 MB per media file, 1 MiB per note, ratio 100 for the collection and zstd streams, and a central-directory pre-check that refuses symlinks, encrypted entries and ZIP64.
- Record the closed refusal reasons (as `ApkgRefused`) and the closed warning codes (`note-type-other`, `note-without-cards`, `orphan-card`, `revlog-manual-skipped`, `revlog-orphan`, `media-unreferenced`, `media-missing`, `media-renamed`, `media-bad-hash`, `field-too-large`, `field-too-complex`, `unknown-entry`, `media-map-key-ignored`).
- Name the reversed-card rule (two templates, the second shows field 2 and not field 1); optional-reversed and other types import as basic with a report line.
- Review history: import rating, time and kind into the review log; the `legacy` schedule block (state, interval, ease, due) is kept for the report, and the first card state should come from replaying the imported log through `ts-fsrs` (cards without a log start new), to be confirmed at Milestone 1015.
- Fields become Markdown through the SS3 converter, media become `media:N` references to staged attachments, unreferenced media is not imported.

**PD-251 (graph)**
- Engine: the in-house grid Barnes-Hut layout in a Worker (no dependency); state the LOD rule (edge length budget of about 1.2 M px while the view changes, labels from zoom 1.2, at most 120) and the full-detail redraw at rest.
- Keep 5,000 / 20,000 and the aggregation by collection; the banner text and the expand-while-under-cap rule are in `aggregateByCollection`.
- Incremental updates reheat at a low alpha (0.3 moved existing nodes by a mean of 57 units; try 0.05 to 0.1 and measure), and the layout of a stable graph should be cached rather than recomputed on every open (the first layout is 1.9 s at 5k on this machine).
- The accessibility list is `tableRows` over the same arrays.

**PD-263 (dependencies)**
- Replace "a force-layout library only if spike 1005 prefers one to a port" with "the layout is in-house; no force-layout dependency".
- State that the `.apkg` reader is `openImportArchive` plus `node:sqlite` (read-only, defensive, authorizer) plus Node's built-in zstd, and that `srs.apkg-import` runs in the SS3 parse worker (memory cap and wall-clock kill), not in the Hub process.

## Owed live passes

1. Electron on a physical display: 60 fps pan, zoom and drag at 5,000 / 20,000 (OWED-LIVE-PASS; this session's headed runs are not display paced).
2. Android WebView (S25 Ultra and the Tab): at least 30 fps with the LOD levers named above; the global graph is out of scope on Android, the local graph is not (OWED-LIVE-PASS). The phone profile of the harness (412x915, dpr 3) was not run.
3. Real Anki exports: 2.1.x legacy, the 2.1.50+ default `.apkg`, a `.colpkg`, an AnkiDroid export, and one with a very large revlog, through `stageApkg` (OWED-LIVE-PASS): the fixtures are synthetic and the `unicase` behaviour is untested on a real file.
4. Anki desktop and AnkiDroid opening the exporter output (OWED-LIVE-PASS).
5. A zstd frame with a very large declared window, and a `sqlite_master` that overflows its page, against the parser.
