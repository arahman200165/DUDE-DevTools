# 32-SS5 formula spike (Milestone 1001): results

Date: 2026-12-13. Host: Windows 11 (10.0.26300), AMD Ryzen 9 5900X (24 logical cores), Node v24.21.0, vitest 4.1.12, fast-check 4.10.2, Playwright 1.63.0 (Chromium from the repo root). Spike folder: `docs/delivery/spikes/ss5/formula/` (own `package.json`, not a workspace; `node_modules/`, `out/` git-ignored). Nothing outside this folder was changed, nothing committed. The prototype is throwaway; production code is `@dude-devtools/savesphere-formula` (PD-245), written fresh at Milestone 1008.

STATUS: COMPLETE. Every figure below comes from a command listed under "Reproduce"; raw JSON is in `out/` (git-ignored).

## Verdict

| # | Proof (PD-242 "Properties and formulas (1001)") | Verdict | Basis |
|---|---|---|---|
| 1a | PD-245 language parses, type-checks and evaluates a 1,000-character formula with no `eval`, `Function`, dynamic `import` and no regex from input; refuses over-limit input | **PASS** | prototype 1,082 lines in `src/` (engine 22,390 B min / 7,879 B gzip); 1,000-char formula evaluates, 1,001 refused (`too-long`); fuzz and hostile suite below; static scan below |
| 1b | Cycles refused: formula cycles, rollup-of-rollup to depth 3, relation cycles | **PASS** | `test/rollup.test.ts` (7 tests): formula and mixed formula/rollup cycles refused at compile time with the path, dependents marked `broken`; depth 3 accepted, depth 4 refused; data cycle harmless; runtime guard catches a cycle that slips past the static check |
| 1c | Hostile-input fuzz: deep nesting, huge literals, `constructor`/`__proto__`/`prototype` names, pollution, unicode/NUL, long lists, pathological lambdas | **PASS** | 50,095 cases, 0 thrown, 0 `internal` errors, max 7.5 ms per case, `Object.prototype` unchanged (details below) |
| 2 | 50,000 items, one formula + one rollup in a 200-row page, within a recorded budget on Hub / Agent replica / Android WebView; where-evaluated design recorded | **PASS with plan change** on Hub and Agent (Node stand-ins); **PARTIAL** for the Android WebView (4x CPU-throttle Chromium proxy only; real device **OWED-LIVE-PASS**) | 200-row page p95: 1.3 to 45.9 ms in Node memory, 1.7 to 30.1 ms Chromium 1x, 7.6 to 245 ms at 4x (page memo: at most 60.8 ms); Hub SQLite 0.1 to 2.1 s; 50,000-item computed filter + sort: 148 ms p95 in memory, 2.9 s on Hub SQLite read-time, **0.25 ms materialised** |
| 3 | A property edit merges field by field under `merge3`; a formula over the merged values converges | **PASS** (with two findings for PD-244/PD-246) | 5,000 random three-way offline scenarios, reusing `packages/sync/src/merge3.ts` unmodified |


## Reproduce

All from `docs/delivery/spikes/ss5/formula/`. No install is needed: vitest, fast-check, esbuild and Playwright come from the repository root `node_modules`; `node:sqlite` is built into Node 24 (the Hub uses it through `@dude-devtools/sqlite-store`).

```
node ../../../../../node_modules/vitest/vitest.mjs run          # 41 tests: language, rollups, fuzz, static scan, merge3 (about 5 s)
grep -nE '\beval\b|\bFunction\b|\bimport[[:space:]]*\(|\brequire[[:space:]]*\(|\bRegExp\b|\.(match|matchAll|replace|replaceAll|search|test|exec)[[:space:]]*\(|\b(globalThis|window|self|global|process)\b|__proto__|\.prototype\b|\.constructor\b|\bsetTimeout\b|\bfetch\b|\bWorker\b' src/*.ts   # exit 1, no matches
node bench/prepare.ts                                           # out/ss5.sqlite (47.4 MB), out/dataset.json
node bench/size.mjs                                             # engine bundle size
node bench/run-node.ts --section verify --stride 5              # cross-source equivalence (not timed)
bash <with-bench-lock.sh> node bench/run-node.ts --section compile,page --runs 30 --warmup 2 --out out/node-compile-page.json
bash <with-bench-lock.sh> node bench/run-node.ts --section scan --runs 30 --warmup 2 --out out/node-scan.json
bash <with-bench-lock.sh> node bench/run-node.ts --section mat  --runs 30 --warmup 2 --out out/node-mat.json
node bench/build-page.mjs
bash <with-bench-lock.sh> node bench/run-chromium.mjs --runs 30 --warmup 2 --out out/chromium-1x.json
bash <with-bench-lock.sh> node bench/run-chromium.mjs --throttle 4 --runs 30 --warmup 2 --out out/chromium-4x.json
```

`with-bench-lock.sh` is the machine-wide lock wrapper (a `mkdir` lock, always released) that the benchmark runs were executed under.

## 1. The prototype

Files: `src/types.ts` (limits, types, `Abort`), `src/parse.ts` (hand-written lexer and Pratt-style parser, no regular expressions), `src/compile.ts` (static type-check, schema compile, cycle and rollup-depth checks), `src/interp.ts` (the interpreter, `Evaluator`), `src/memory-source.ts`.

- **Language as built.** Literals (number, text with `\\ \" \' \n \t \r` escapes, `true`/`false`, list `[...]`), `prop("name")` (the name must be a text literal, resolved at compile time), arithmetic `+ - * / %`, comparison, `and`/`or`/`not`, `if(c,a,b)` (lazy), lambdas `x => expr` only as the last argument of `map`/`filter`, and the PD-245 function table: `concat contains length round dateAdd dateBetween now today formatDate sum min max count join map filter`. Rollups are property definitions (`relation`, `target`, `fn` of `count sum min max average percent_checked earliest latest unique`), not expressions.
- **Safety by construction.** The checker resolves every `prop()` and every lambda variable to an index or a compiled-property reference, and every function to a fixed `switch` case, so evaluation performs no name lookup at all: `constructor("x")`, `__proto__`, `globalThis`, `x.constructor`, `prop("s")[0]` are `unknown-fn`, `unknown-var` or `syntax` errors at compile time. Property tables are `Map`s. Stored values are read with `Object.hasOwn`.
- **Limits as built.** 1,000 characters (`too-long`); nesting depth 32 (`depth`); 10,000 steps per top-level evaluation (`steps`); 64 KiB UTF-8 of serialised result (`size`); 1,000 related items (`fanout`); rollup depth 3 (`rollup-depth`); and one limit PD-245 does not have, a 1 Mi-character allocation budget for intermediate text (`size`) so that `join(map(...))` cannot build gigabytes before the 64 KiB result check.
- **Typed error values.** `evaluate()` never throws: it returns `{ ok: false, error: { code, message, pos? } }` for every limit, `div-zero`, `range`, `bad-value` (a stored value that does not match its kind), `cycle`, and a final `internal` safety net that the suites require to stay at zero.
- **Empty values.** Text, checkbox and list properties read as `""`, `false`, `[]`; number and date read as `null` and `null` propagates through arithmetic, comparison and the date functions (`sum`, `min`, `max` skip nulls). A comparison involving an empty number or date is `null`, and a `null` used as a condition behaves as false in `if`, `and`, `or` and `filter` (but `not null` is true): the static type is boolean, the run-time value can be `null`, which PD-245 should state.

Interpretations I had to choose where PD-245 is silent (decide at 1008): **depth** is syntactic nesting (parentheses, call arguments, list brackets, lambda bodies, stacked unary operators); a left-associative chain such as `a+b+c+...` does not add depth (counting AST height would refuse a 33-term sum); **rollup depth 3** means three rollups in a chain (a rollup of a rollup of a rollup is allowed, four is refused, and a formula between two rollups does not reset the count); `dateBetween(a, b, unit)` is `a - b` truncated toward zero; `today()` is UTC midnight and `formatDate` is UTC (the owner time-zone rule of PD-244 is not prototyped); text comparison is UTF-16 code-unit order (locale independent, so replicas agree); `round` is `Math.round(x * 10^d) / 10^d` with `d` 0 to 15.

### 1a/1c. Hostile-input suite (`test/fuzz.test.ts`, `test/static.test.ts`)

`node ../../../../../node_modules/vitest/vitest.mjs run test/fuzz.test.ts` (counters in `out/fuzz-stats.json`):

| Group | Cases | Result |
|---|---|---|
| Deep nesting | 32 parentheses ok, 33 and 499 and 1,000 `(` give `depth`; 100,000 characters gives `too-long`; 31 nested `if` ok, 40 give `depth`; nested lists, 500 unary minus, 200 `not`, 40 nested `map` give `depth`; a 499-term left chain evaluates | all typed, none crash |
| Length boundary | 999, 1,000 characters evaluate; 1,001 gives `too-long`; 20-digit number ok, 21 gives `syntax`; 900-digit literal gives `syntax` | pass |
| Huge values | 8 x 10,000-char text concat = 80,000 gives `size`; 6 x 10,000 fits; a 65,537-byte result gives `size`; 1,000 x 100-char `join` gives `size`; quadratic `join(map(.., join(..)))` gives `size`; multibyte result sized in UTF-8 bytes | pass |
| Very long lists | a 200,000-element stored list: `length` is O(1); `map`, `contains`, `sum` over it give `steps`; a rollup over 1,000,000 relation targets gives `fanout` in under 50 ms without iterating | pass |
| Names | stored and formula properties named `__proto__`, `constructor`, `prototype`, `toString`, `hasOwnProperty` read correctly as plain keys; `valueOf`, `isPrototypeOf` are `unknown-prop`; 28 attack-shaped formulas (`constructor("x")`, `eval("1")`, `Function("return 1")()`, `import("x")`, `globalThis`, `process`, `require("fs")`, `x.constructor`, `prop("s").length`, lambda `f => f(f)`...) are all refused at compile time | pass |
| Prototype pollution | JSON-parsed values with own `__proto__`/`constructor` keys; `Object.getOwnPropertyNames(Object.prototype)` and `Array.prototype` identical before and after the whole run | pass |
| Unicode and control | raw NUL, NUL or newline in a text literal, BOM, fullwidth digits, NBSP, non-ASCII identifiers give `syntax`; emoji, lone surrogate, RTL override, combining marks in text literals evaluate; 500 emoji (1,000 UTF-16 units plus quotes) gives `too-long` | pass |
| Pathological lambdas | `map` nested 3 deep over 1,000 elements (10^9 iterations) stops at `steps` in under 100 ms; `filter` with `contains` over the same list stops at `steps`; shadowed parameters; parameters named `constructor`, `__proto__`, `round`; lambdas as an operand, a non-last argument or inside `concat` are refused | pass |
| Random | 20,000 token-soup strings, 5,000 arbitrary Unicode strings (up to 1,200 UTF-16 units), 20,000 one-character mutations of five valid formulas, 5,000 grammar-generated well-typed formulas evaluated twice (identical results) | no throw, no `internal` |

Totals (`out/fuzz-stats.json`): **50,095 cases; 7,277 evaluated to a value; 42,818 typed errors** (syntax 33,050; unknown-fn 5,753; unknown-var 1,610; type 1,472; unknown-prop 895; div-zero 14; depth 8; size 5; steps 5; too-long 4; fanout 1; range 1); **0 thrown, 0 `internal`; slowest single case 7.5 ms.**

**Static scan** (`test/static.test.ts`, 8 tests, scans the raw text of `src/*.ts` including comments and strings, with a self-test that the detector flags known-bad snippets): no `eval`, `Function`, `.constructor`, `import(`, `require(`, `RegExp`, regex methods (`match`, `replace`, `search`, `test`, `exec`...), regex literals, `globalThis`/`window`/`self`/`global`/`process`, `__proto__`/`.prototype`/`Reflect`, `setTimeout`/`fetch`/`Worker`/`WebAssembly`. The same patterns as a plain `grep -nE` (command in "Reproduce") exit 1 with no output. The interpreter itself uses the host `Date`, `Math` and `Number` (they are not reachable from a formula).

### 1b. Cycles and depth (`test/rollup.test.ts`)

- Formula cycle `a -> b -> a` plus `c` reading `a`: errors are `a: cycle` ("Dependency cycle: a -> b -> a"), `b: broken`, `c: broken`. A rollup whose target is itself, and a two-type cycle (A.x rolls up B.y, B.y is a formula reading B.z, B.z rolls up A.x): `cycle`.
- Rollup chain L0 <- L1 <- L2 <- L3 (three rollups): accepted. Four: `rollup-depth`. A formula between rollups does not hide the depth.
- A relation cycle in the data (item a points to b and b to a) with property-level acyclic rollups terminates and sums correctly.
- A cycle injected past the static check (mutating a compiled rollup to target itself, as a stale replica schema could) gives a typed `cycle` error at run time through the `active` set, no hang.
- Limits: 1,000 related items evaluate, 1,001 give `fanout`; a 1,000-element `filter` with a heavy body gives `steps`; **11 projects of 1,000 tasks under one person (11,000 leaf reads) give `steps`**.
- **Memo determinism.** A shared memo stores each computed value with its step cost and charges the cost again on a hit, so a result (value or error) does not depend on evaluation order or on which items were evaluated first. Verified: values, error codes and step counts are identical for fresh and shared memos, and across the memory, SQLite point-read and SQLite rollup-pushdown data sources, on 35,800 (item, property) cells (every 5th item of the 50,000-item dataset) plus 3,580 cells on the point-read source (`node bench/run-node.ts --section verify --stride 5`: 0 mismatches).

## 3. merge3 convergence (`test/merge.test.ts`)

**Reuse.** `packages/sync/src/merge3.ts` is imported unmodified (it also pulls `text-merge.ts`); it is a top-level, field-by-field object merge, so the item's property bag `{ propertyId: value }` maps onto it directly. Nothing had to be rebuilt.

**Scenario generator.** A task with 8 stored properties (text, number, checkbox, date, select, multi-select, url, relation) and 3 formulas reading them (`score` over estimate, tags, related and done; `label` over status, title, tags and due; `late` using `today()`); a random base (each property present with probability 0.5 to 0.9), then 0 to 3 random edits per replica (set, toggle, add or remove a tag or relation, insert a word in the title, or clear the property, 8 %). 5,000 scenarios, seed 1001 (`out/merge-stats.json`).

| Check | Result |
|---|---|
| Scenarios: no edit / one side only / both sides | 344 / 1,921 / 2,735 |
| `merge3` returned `merged` / `conflict` | 4,154 / 846 |
| Merged value equals an independent per-field oracle (a field changed on one side takes that side; both changed differently is a conflict) | 4,154 of 4,154 |
| Conflict field set equals the oracle's (exactly the properties edited differently on both sides) | 846 of 846 |
| Symmetric: `merge3(base, A, B)` equals `merge3(base, B, A)` (value, or conflict field set) | 4,154 of 4,154 and 846 of 846 |
| Formulas (`score`, `label`, `late`) over the merged value evaluate identically on two independent engines (separate schema compile, separate source built from a JSON round trip) and equal the formulas over the oracle's merge | 4,154 of 4,154 |
| Cross dependencies (A edits one input of a formula, B another, so the merged result differs from both sides' own) | 1,300 scenarios, all converge |
| Conflicts resolved last-writer-wins per field by a deterministic (`updatedAt`, `deviceId`) rule and evaluated | 846 of 846 converge. Note: this checks the determinism of the engine over a resolved bag, not the LWW policy, which is the same rule `mergeItemMeta` already uses |

Edge cases (same file): base unknown (`null`) merges disjoint fields and conflicts on a differing field; a property cleared on one side and edited on the other is a conflict, not a silent delete; cleared on one side only is cleared.

**Findings for PD-244/PD-246:**

1. **Multi-select and relation values are opaque to `merge3`.** Of the 846 conflicts, **247 (29 %) were conflicts only because both sides edited the same multi-select or relation property** (typically each added a different tag or link). Last-writer-wins on such a value drops the loser's additions in 180 of those 247. An add-wins set merge (the rule `mergeItemMeta` already uses for `tags` and `collectionIds`) kept every addition and was symmetric in 285 of 285 cases where both sides changed a list differently. **PD-244 should name an add-wins set rule for `multi-select` and `relation` values** (the existing `keyedList` field rule needs objects with a string key and does not fit string arrays).
2. **The `text` field rule is not symmetric.** For concurrent edits of the same text property merged with `{ title: 'text' }`, 1,548 of 1,887 (82 %) gave the same result when local and remote were swapped and **339 (18 %) did not** (two insertions at the same position are ordered "the other side's first"). This is fine when one authority (the Hub) merges in arrival order, as the sync design does, but a replica that merges independently on open-editor merge could diverge from the Hub's order; PD-244 should say text properties merge on the Hub (or use a symmetric tie-break) and that the Hub's result is the one replicas adopt.
3. **A property whose stored key is `__proto__` is not safe in `merge3`.** `out[k] = v` on a plain object invokes the prototype setter: a result for a bag with an own `__proto__` key loses that key and gets its prototype replaced (the result object's prototype only; `Object.prototype` is not polluted, checked). Property IDs are stable generated IDs in the real design, so this is only reachable if a bag is keyed by names; either way the production merge should build its result with `Object.create(null)` or `Object.defineProperty`.

## 2. Performance

### Method and caveats (read first)

- **Dataset** (`bench/common.ts`, seed 1001, deterministic): 50,000 items: 40,000 tasks, 2,000 projects, 3,000 people, 5,000 notes; 6 to 8 stored properties per type (task: title, status, estimate, due, done, tags, project, assignee; project: name, status, budget, start, due, tags, owner, tasks; person: name, email, org, birthday, role, skills, manager, projects; note: title, tags, rating, created, archived, related); 289,097 stored property rows and 181,164 relation links. Tasks per project follow Zipf(1) capped at 1,000: min 3, p50 6, p95 59, **max 1,000 (5 projects at 1,000, 59 over 100)**; projects per person p50 1, p95 7, max 100. Computed properties: task `rank` (formula over 4 stored properties) and `urgency` (formula with `today()`), `projBudget` and `projPct` (rollups through the project relation; `projPct` is a **rollup of a rollup**: a task reads its project's `pct`, which scans up to 1,000 tasks); project `total`, `pct`, `latest` (rollups over up to 1,000 tasks) and `rank` (a formula over a rollup); person `load` (**rollup of a rollup** over the person's projects) and `rank`; note `rank`. Real data will differ; the fan-out and its skew are the load-bearing assumption.
- **Page case** = 200 rows, each evaluating one formula column and one rollup column (`rank` + `pct` for projects, `rank` + `projPct` for tasks). Four pages: random projects, the 200 largest projects (worst fan-out), random tasks, 200 tasks drawn from the 20 largest projects (worst rollup-of-rollup). Each run evaluates all 400 cells. **Memo** `per-item` gives every cell a fresh memo (the literal PD-245 per-item budget); `page-shared` shares one memo across the page, charging each hit its original step cost (so outcomes are identical, verified above).
- **Sources.** *Node memory* stands for the Agent replica and the web read cache (JSON-parsed rows in a `Map`). *Node SQLite* stands for the Hub: `node:sqlite` (the Hub's driver), WAL, `synchronous=FULL`, tables `items`, `item_properties` (typed columns, primary key (item, property)) and `links` (relations, as PD-244 proposes), prepared statements; *point reads* issue one statement per property or relation read, *rollup pushdown* reads a whole rollup input with one join (`getRelatedValues`). SQLite was opened on a database already in the OS file cache; a cold Hub start will be slower.
- **Chromium** is Playwright 1.63 headless Chromium 153 on the same machine; *4x* is CDP `Emulation.setCPUThrottlingRate` 4. It is a **proxy** for the Android WebView: it slows main-thread compute only, not memory pressure, JIT tiering or GC of a real phone SoC. **The real S25 Ultra figure is OWED-LIVE-PASS**, and so is how the Android host feeds property values to the WebView (here the whole dataset is already in JS memory; a bridge or SQLite-over-JNI read would add cost that is not measured).
- **Runs.** 30 timed runs per cell after 2 warm-ups (`--warmup 2`; the brief's 5 were reduced to stay inside the run-time cap), p50 and p95 of the 30. Scans with a first run over 4 s were cut to 3 runs (marked n=3). The machine is shared with other spikes and a remote session; each timed command ran under the machine-wide lock, but a lock only excludes other lock users, so the p95 of the slow SQLite cases carries some noise (a p50 of one case can exceed its sibling by tens of percent for no reason in the code, for example the random-project SQLite rows). Node: v24.21.0, 31.9 GiB RAM, RSS 249 MiB after loading the 50,000-item dataset (JSON 16.26 MB); Chromium JS heap 74 MiB.
- **Not measured:** Hub on its real host or in Docker; Windows-service CPU limits; concurrent writers during a read; the Android host; a cold SQLite cache.

### Results: 200-row page, p50 / p95 in ms (30 runs)

| Page case (200 rows; formula + rollup) | Memo | Node memory (Agent replica) | Chromium 1x | Chromium 4x CPU throttle (Android proxy) | Node SQLite point reads (Hub) | Node SQLite rollup pushdown (Hub) |
|---|---|---|---|---|---|---|
| project-page-random-200 | per-item | 1.009 / 1.689 | 1.6 / 3 | 8.3 / 17 | 75.028 / 139.964 | 98.549 / 176.238 |
| project-page-random-200 | page-shared | 0.98 / 1.29 | 1.5 / 1.7 | 6.1 / 7.6 | 119.806 / 136.684 | 110.816 / 119.807 |
| project-page-largest-200 | per-item | 13.002 / 14.013 | 11.1 / 15.7 | 42.6 / 70.3 | 614.962 / 952.088 | 599.827 / 684.997 |
| project-page-largest-200 | page-shared | 12.682 / 16.941 | 11.5 / 13.6 | 40.4 / 60.8 | 881.319 / 979.006 | 540.166 / 581.322 |
| task-page-random-200 | per-item | 11.086 / 12.981 | 8.9 / 12.5 | 55.4 / 89.2 | 767.879 / 989.916 | 521.372 / 642.387 |
| task-page-random-200 | page-shared | 4.571 / 5.305 | 3.9 / 8.6 | 24.9 / 37.6 | 237.6 / 346.325 | 234.964 / 286.612 |
| task-page-in-largest-20-projects | per-item | 34.799 / 45.911 | 24.2 / 30.1 | 135.8 / 245.3 | 1752.081 / 2066.043 | 1218.76 / 1489.763 |
| task-page-in-largest-20-projects | page-shared | 5.1 / 7.464 | 2 / 2.3 | 17.3 / 25.3 | 243.851 / 274.965 | 103.362 / 153.747 |

Reading:

- **Replica / WebView (in-memory).** A typical page (random 200 rows, formula + rollup) costs **1.0 ms p50 / 1.7 ms p95 for projects and 4.6 / 5.3 ms for tasks** in Node; the worst page of the four (200 tasks inside the 20 largest projects, rollup of a rollup of up to 1,000 tasks) costs **34.8 / 45.9 ms with a fresh memo per cell and 5.1 / 7.5 ms with one memo per page**. Under the 4x CPU throttle the same pages are **8.3 / 17 ms typical and 135.8 / 245.3 ms worst per-item, 17.3 / 25.3 ms worst page-shared**. Engine compile (parse, check, cycle and depth validation) of the 4-type schema with 11 computed properties (5 formulas, 6 rollups) is 0.084 ms p50 / 0.125 ms p95 (200 runs).
- **A page-level memo is required, not an optimisation**: it takes the worst task page from 135.8 to 17.3 ms (4x) and from 1,219 to 103 ms on the Hub, because every row in a big project repeats the same 1,000-task scan. It is safe because a hit is charged its original steps.
- **Hub (SQLite)** is 10 to 100 times slower than memory for the same cells because every property read is a statement (about 6 to 7 microseconds each here): 200 random project rows cost 75 to 120 ms, the 200 largest projects 0.5 to 0.9 s, 200 random task rows 0.24 to 0.77 s (0.23 to 0.52 s with the pushdown), and the worst task page **1.75 s p50 / 2.07 s p95 per-item** (0.24 s page-shared with point reads, **0.10 s with pushdown plus a page memo**). The pushdown helps only where a rollup scans many rows (worst task page 1.22 s to 0.10 s with a memo; the largest-projects page 0.88 s to 0.54 s) and does not help small fan-outs (random project page 75 to 99 ms: the join costs as much as the few point reads).
- Step accounting: the four pages spend 10,772, 55,114, 60,736 and 150,252 steps in total; **the largest single cell is 1,011 steps** (a 1,000-task rollup), so the 10,000-step budget has about 10x headroom for one rollup. **Over the whole 50,000-item scan of every type's `rank` there were 0 `steps` errors** (all three data sources); the budget is reached only by a rollup of a rollup over more than about 10,000 leaf items (11 projects of 1,000 tasks under one person gives `steps`, see section 1b).

### Results: filter and sort on a computed value over all items, p50 / p95 in ms

| Scan (filter on a computed value, sort desc, first 200) | Memo | Node memory | Chromium 1x | Chromium 4x | Node SQLite point reads | Node SQLite pushdown |
|---|---|---|---|---|---|---|
| all-50000 rank (formulas + rollups + rollup-of-rollup) | per-item | 88.457 / 148.018 | 161.4 / 215.5 | 685.4 / 950.5 |  | 3409.457 / 3417.795 (n=3) |
| all-50000 rank (formulas + rollups + rollup-of-rollup) | scan-shared | 91.77 / 144.15 | 103.2 / 139.7 | 383.3 / 484.5 |  | 2044.617 / 2861.091 |
| task rank (40000, stored-only formula) | per-item | 44.568 / 54.071 | 60.4 / 69.5 | 206.2 / 237.3 | 1550.345 / 1738.357 | 1210.7 / 1422.653 |
| task rank (40000, stored-only formula) | scan-shared | 56.518 / 86.893 | 62.1 / 82.6 | 223.8 / 260.2 | 1308.035 / 1537.91 | 1253.774 / 1728.253 |
| project rank (2000, formula over a rollup) | per-item | 20.628 / 31.368 |  |  | 554.587 / 752.883 | 564.224 / 728.829 |
| project rank (2000, formula over a rollup) | scan-shared | 15.722 / 19.514 |  |  | 545.49 / 710.59 | 598.382 / 772.945 |
| person rank (3000, formula over a rollup of a rollup) | per-item | 25.342 / 31.514 |  |  |  | 2153.279 / 2657.988 |
| person rank (3000, formula over a rollup of a rollup) | scan-shared | 24.871 / 41.204 |  |  |  | 582.122 / 728.771 |
| task urgency (40000, uses today(); not materialisable) | per-item | 80.949 / 104.572 |  |  | 1282.861 / 1452.618 | 997.75 / 1368.598 |
| task urgency (40000, uses today(); not materialisable) | scan-shared | 95.641 / 127.536 |  |  | 1253.743 / 1436.813 | 960.582 / 1225.234 |


(The point-read source was not run for the person and all-item scans: a first run was projected to take minutes; the pushdown source stands for the Hub there. Chromium ran the all-item and task scans only; its filter threshold is a fixed value, Node's is the median rank, so the match counts differ and the cost is comparable but not identical. Every scan returns the 200 top rows after a filter that keeps about half of the rows, then a full sort of the survivors.)

**(a) Read-time evaluation of all 50,000 items:** in memory **88 ms p50 / 148 ms p95** (Node), **103 to 161 / 140 to 216 ms** (Chromium 1x), **383 to 685 / 484 to 951 ms at 4x throttle** (the first number in each pair is the shared-memo scan, the second the fresh-memo scan). On the Hub's SQLite it is **2.0 s p50 / 2.9 s p95 (scan-shared memo) and 3.4 s p50 per-item (n=3)**, and 1.2 to 1.6 s for the task-only scans.

**(b) Materialised in a SQLite column** (`items.rank_mat REAL`, an index on it; derived, never synced, rebuilt on restore; `out/node-mat.json`):

| Measure | p50 / p95 ms (n) |
|---|---|
| Backfill all 50,000: compute over SQLite with a scan-wide memo | 1,822 / 3,247 (10) |
| Backfill compute over the in-memory source (the replica case) | 107 / 198 (10) |
| Backfill write (50,000 `UPDATE`s in one transaction) | 101 / 179 (10) |
| Index build | 42.7 (1) |
| Filter + sort + first page of 200 (`WHERE rank_mat > ? ORDER BY rank_mat DESC, id LIMIT 200`, 24,139 matches) | **0.21 / 0.25** (30) |
| Same, page 100 (offset 20,000) | 5.7 / 8.9 (30) |
| Same, task-type only | 1.68 / 1.93 (30) |
| `COUNT(*)` of matches | 0.16 / 0.19 (30) |
| Maintenance on one task edit: write the value, recompute the task, its project and every person holding the project (about 5 rows touched), one transaction | typical random task **14.1 / 47.7** (55); a task in the largest project (1,000 tasks; 5 people hold it) **41.7 / 65.8** (55) |
| A plain property write nothing computed depends on | 3.1 / 3.6 (30) |
| Daily refresh of a `today()`-based value over 40,000 tasks (the only way to materialise a volatile value) | 1,052 / 1,221 (10) |

The maintenance walk is hand-coded for this schema (task to project to people through the `links` reverse index); a generic reverse-dependency walk is production work. `urgency` (uses `today()`) **cannot be kept valid by dependency maintenance at all**, only by a refresh when the day changes.

### Recommendation: "where evaluated" (PD-245)

The numbers support the PD-245 default and refine its Hub exception:

1. **Replicas (Agent) and the Android WebView: read-time evaluation from local data, with one memo per page or per scan.** A 200-row page is at most 46 ms p95 in Node and 245 ms p95 at 4x throttle without the page memo (25 ms with it); a full 50,000-item filter and sort is 148 ms p95 in Node and 484 to 951 ms p95 at 4x. Nothing needs materialising on a replica. Budget to record: **200-row page p95 at most 100 ms on the 4x proxy and on the Agent (met by all eight cases with the page memo; the per-item worst case at 4x, 245 ms, misses it), and a 50,000-item computed filter and sort p95 at most 1 s at 4x**. The Android value is the owed live pass; if the device is slower than 4x, replica scans over a computed value should fall back to a capped candidate set (a smart collection already shows at most 5,000 members, PD-246).
2. **Hub: evaluate cells for a page at read time (page memo plus the rollup pushdown), but do not read-time scan a large set.** A Hub page costs 0.1 to 0.6 s typical and up to about 1 s p95 for the worst-fan-out pages; budget **200-row page p95 at most 1 s on the Hub with the page memo**. Read-time scans over all items cost 1.2 to 3.4 s, which fails any interactive budget.
3. **Hub: materialise a derived `computed` column for a deterministic formula or rollup that a saved view filters or sorts on** (created when such a view is saved, dropped when no view uses it), maintained by a dependency walk on each property write (14 ms p50, 66 ms worst here), backfilled in about 2 s per 50,000 items and rebuilt on restore. Result: a filtered, sorted first page in 0.2 ms. It is a derived index like FTS, never synced and never in the change feed (PD-245 already says this).
4. **A formula or rollup that reads `now()` or `today()` is volatile: never materialised.** The views over it evaluate at read time (replicas) or on a capped candidate set on the Hub (1.0 to 1.3 s for 40,000 tasks), or the owner accepts a daily refresh (about 1 s per 40,000 items). The checker already knows (`CProp.volatile`).
5. **Do not evaluate on the Android client what it cannot read locally**: a computed value that reads a relation target not yet synced evaluates over the data the replica holds and says so (PD-246 already says views evaluate "over the property values they hold").

### Bundle size

`node bench/size.mjs`: the engine alone (`src/index.ts`, minified ESM) is **22,390 bytes, 7,879 bytes gzipped** (1,082 source lines).

## Verdict detail for proof 2

**PASS on the Hub and the Agent replica (Node stand-ins); PARTIAL for the Android WebView** (4x-throttle Chromium proxy passes; the real device is OWED-LIVE-PASS). "PASS with plan change": the design choice is recorded (above) and PD-245's Hub sentence is refined.

## Recommended plan amendments (PD-244, PD-245, PD-246)

PD-245
- Replace "with the Hub evaluating server-side for views that sort or filter on a computed value over a large set" by: the Hub **materialises a derived, unsynced column for each deterministic computed property that a saved view filters or sorts on** (maintained by a dependency walk on write, backfilled and rebuilt on restore); properties reading `now()` or `today()` are volatile and never materialised; replicas and the WebView evaluate at read time.
- State the **budgets**: 200-row page p95 at most 100 ms on the Agent and the Android 4x proxy, at most 1 s on the Hub; a computed filter + sort over 50,000 items p95 at most 1 s at 4x on a replica; Android real device to be confirmed.
- Require a **page-level (and scan-level) memo that charges a hit the original step cost**, so results do not depend on evaluation order; and a **set-based rollup read** (`getRelatedValues`) on the Hub.
- Define a **step**: one per evaluated node, one per related item visited, the charged cost of nested computed values, and a charge proportional to the length of a list or text for `contains`, `sum`, `min`, `max`, `join`, `unique` (otherwise steps do not bound CPU). Add the **1 Mi-character intermediate-text budget** (or an equivalent) beside the 64 KiB result limit.
- Define **depth** as syntactic nesting (a left-associative chain does not count), **rollup depth 3** as three chained rollups with formulas not resetting the count, `dateBetween(a, b, unit)` as `a - b` truncated toward zero, `today()`/`formatDate` as UTC until the owner time-zone rule is built, text comparison as UTF-16 code-unit order, `round` digits 0 to 15.
- Define **empty values**: text, checkbox and list read as `""`, `false`, `[]`; number and date read as `null`; `null` propagates through arithmetic and comparison and counts as false in `if`, `and`, `or`, `filter`. State that `prop()` takes a text literal and lambdas appear only as the last argument of `map` and `filter` (no dynamic property lookup, which is what makes name-based attacks impossible).
- State that a formula whose rollup input exceeds 10,000 steps shows a `steps` error cell (a rollup of a rollup over more than about 10,000 leaf items); on the 50,000-item synthetic dataset no `rank` cell reached it (largest single cell: 1,011 steps).

PD-244
- **Reconcile the two caps**: PD-244 allows 100 relations per property and PD-245 rolls up over at most 1,000 related items. A forward relation of 1,000 contradicts PD-244; say whether the 1,000 is reached through a backlink (reverse relation), through a rollup of a rollup (for example 100 x 10), or whether PD-244's cap rises to 1,000. The benchmark used forward lists up to 1,000 on `project.tasks` and capped `person.projects` at 100.
- Name an **add-wins set merge for `multi-select` and `relation` values** (29 % of the property conflicts in the simulation were only list conflicts and last-writer-wins lost an addition in 73 % of those), and say text properties merge on the Hub, which owns the order (the `merge3` text rule is not symmetric in 18 % of concurrent edits).
- Build merge results with `Object.create(null)` or `defineProperty` (`merge3` mishandles an own `__proto__` key); store properties by stable ID, never by name.

PD-246
- A smart collection or view over a computed property uses the Hub's materialised column for the Hub and a read-time scan with a scan memo on replicas; keep the 5,000-member cap as the fallback if the Android figure is worse than the 4x proxy.

## Owed live passes

1. **Android WebView host on the S25 Ultra** (and the Galaxy Tab): the 200-row page cases and the 50,000-item scan through the real property path (native SQLite to the WebView), p50 and p95 over 30 runs, against the budgets above. Not run: no device was used; the 4x CPU throttle is a compute-only proxy.
2. **Hub on its real host** (Windows service account, SEA executable and the Docker image within the worker memory cap): the Hub page cases and the materialised column, cold and warm cache, with a concurrent writer.
3. **Real data**: the fan-out distribution of the owner's own tasks and projects is unknown; re-run `node bench/run-node.ts` against a Hub backup if one is available.

## What was not covered

Owner time-zone rules for dates; localised text comparison; `formatDate` tokens beyond `YYYY MM DD HH mm ss`; editor features (completion, error squiggles); the rollup functions' behaviour with a relation whose target type is mixed; production code and the `@dude-devtools/savesphere-formula` API (Milestone 1008).
