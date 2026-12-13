# 32-SS5 Milestone 1002 spike: vectors and the local embedding model

Date: 2026-12-13. Folder: `docs/delivery/spikes/ss5/vectors/` (own `package.json`; git-ignored: `node_modules/ out/ models/ build/ bundle-out/ embeddings/ corpus.json .tmp/ *.db`). Nothing outside this folder was modified, nothing was committed. Every number below came from a command in this folder (logs in `out/`).

## Environment

| Item | Value |
|---|---|
| Host | Windows 11 Pro 26300, AMD Ryzen 9 5900X (12 cores, 24 logical), 31.9 GB RAM, Node v24.21.0. **Other spikes were running on the machine** (every timed run was inside the machine-wide bench lock, but the host is not quiet: treat timings as noisy, `batch 1` repeatability about +-15%) |
| Docker | 29.6.2 (Docker Desktop, WSL2). Images: `node:24-alpine` (Node v24.24.0, Alpine 3.25, musl; the base of `apps/hub/Dockerfile`) and `node:24-slim` (Debian 12, glibc, Node v24.24.0). Run as uid 10001 `dude` with a home dir, `--memory 512m --memory-swap 512m`. No container of this spike is left (`docker ps -a` shows only the owner's `savesphere-dev-*`) |
| Hub SQLite binding | `node:sqlite` (Node 24), `loadExtension` of the hash-pinned `build/vendor/sqlite-vec/vec0.dll` (sha256 `fcf98662...6476e6`, sqlite-vec v0.1.9); the savesphere.db connection and the backup scrub use plain `DatabaseSync` |
| Corpus | the 50 tracked `docs/**/*.md` outside `spikes/` split by `corpus.mjs` into **3,249 blocks of 100 to 510 BERT tokens** (p25 229, p50 331, p75 414, p95 471, mean 319; 3.8 M characters; 58 sub-100 tails dropped). Seeded, reproducible |
| Timing method | `bench-one.mjs`: fresh process per configuration, 8 warm-up blocks then 64 timed blocks (an even sample of the corpus), `batch`/`threads` as listed, `maxRSS` = `process.resourceUsage().maxRSS` (peak working set), model loaded **by path** |

## Reproduce

```
npm install                                  # onnxruntime-node 1.31.1, @huggingface/tokenizers 0.2.0, esbuild, postject (pinned)
# models: see the pinned-artifact table (URLs are commit-pinned Hugging Face resolve URLs; verify sha256) into models/bge-small and models/minilm
mkdir -p out .tmp embeddings
node corpus.mjs && node tokenizer-check.mjs  # proof 2 tokenization
node smoke.mjs
bash <bench lock wrapper> node bench-matrix.mjs --model bge-small --variant int8   # one model+variant per call (36 rows in out/bench-matrix.jsonl)
bash <bench lock wrapper> node embed-corpus.mjs --model bge-small --variant fp32 --threads 8   # writes embeddings/ (real vectors + 300 excerpt queries)
node quality.mjs ; node recall-real.mjs
node build-e2e.mjs && node out/vec-e2e.cjs   # proof 1, through the Hub's real backup/restore code (esbuild bundle of apps/hub/src)
node exp-vec1.mjs                            # proof 1, raw node:sqlite experiments
node sea/build-sea.mjs && node sea/run-sea.mjs --n 40                      # proof 2b, real Node SEA
bash docker-scripts/run.sh node:24-alpine alpine-wasm PKG=onnxruntime-web PROVIDER=wasm THREADS=1,2,4 N=24      # proof 2c
bash docker-scripts/run.sh node:24-slim slim-native PKG=onnxruntime-node PROVIDER=cpu THREADS=1,2,4 N=24
node vec-scale.mjs --variant float --keep --vacuum ; node vec-scale.mjs --variant int8 --keep   # also int8unit, bit, float-cos; then node recall-scale.mjs
node fts-fusion.mjs --variant int8 --build ; node fts-fusion.mjs --variant float
```

## Verdict table

| # | Proof | Verdict | Basis |
|---|---|---|---|
| 1 | vec0 survives `VACUUM INTO`, the backup scrub and a restore; "vectors are derived, dropped by the scrub and rebuilt on restore" | **PASS for survival; the plan's scrub mechanism is REFUTED, amend (separate `vectors.db`)** | `VACUUM INTO` works with the extension loaded **and without it** (shadow tables, rowids, bytes, kNN results identical). The real Hub scrub opens the copy with a plain `DatabaseSync`, where `DELETE FROM`, `DROP TABLE` and any read of a vec0 table fail with `no such module: vec0` and `sqlite_master` is not writable: **the existing scrub cannot drop vectors, so they ride into every backup** (3,000 vectors: 7.2 MB backup against 1.12 MB). A restore on a Hub with no extension does **not** fail (integrity_check ok, FTS rebuilt) but keeps a dead, unreadable vec0 table. A separate `vectors.db` is untouched by all of it (section 1) |
| 2a | Local embedding model in plain Node (onnxruntime-node) with tokenization | **PASS** | bge-small-en-v1.5 and all-MiniLM-L6-v2, fp32 and int8, 384 dimensions; HF tokenizer ids identical to an independent minimal WordPiece on 3,264 of 3,264 inputs (3,249 real blocks plus 15 hostile strings). 20 to 145 ms per block on the dev host (section 2) |
| 2b | Packaged in a REAL Node SEA executable | **PASS** | `bundle-out/ss5-embed.exe` (Hub SEA flow, esbuild CJS bundle 116 KB, onnxruntime-node loaded from a side folder `ort-native/` beside the executable, the `@napi-rs/canvas` precedent). Run with the worker-pool environment: cosine to plain-Node vectors min 1.000000, cold start 304 to 561 ms, 40 blocks 2.1 to 3.2 s wall (section 3) |
| 2c | In the Hub Docker base at 512 MB | **FAIL on `node:24-alpine` (musl) for the native runtime; WASM fallback PARTIAL (int8 only, at the cap); PASS on a glibc base (`node:24-slim`)** | section 4. Recommendation: move the Hub image runtime stage to a glibc base |
| 3 | 50,000 items (about 400,000 blocks) in the chosen vector storage within the PD-255 budget | **PASS with int8** | 400,000 rows: int8 156 MB, kNN k=20 p95 **260 ms**; float32 596 MB, p95 **643 ms**. Hybrid (FTS5 BM25 + kNN k=50 + RRF) over 400,000 blocks p95 **472 ms (int8)**, 621 ms (float32), against 1 s. recall@10 of int8 against float32: 0.969 real subset, 0.970 at 100k, 0.954 at 400k (section 5) |

**Go/no-go for PD-255: GO.** Model bge-small-en-v1.5 (384 dimensions), runtime onnxruntime-node 1.31.1 in the worker pool on a glibc image and in the Windows SEA side folder, int8 vector storage in a separate `vectors.db`.

## 1. Vectors through the Hub's real code paths

`out/exp-vec1.txt` (raw `node:sqlite`) and `out/vec-e2e.json` (the Hub's own code: `openSaveSphereDb` with the extension, `createBackupExportFile` = the v2 snapshot `VACUUM INTO` + scrub + `VACUUM INTO`, `previewRestore` + `applyRestore`, bundled unchanged by `build-e2e.mjs`). 3,000 SYNTHETIC unit vectors (seeded) of 384 dimensions in a float32 and an int8 vec0 table, explicit rowids 100000 + 7i.

| Question | Result |
|---|---|
| `VACUUM INTO` of a database with vec0 tables, extension loaded | works; same size as the source, all shadow tables (`_chunks`, `_info`, `_rowids`, `_vector_chunks00`, `_auxiliary` for aux columns) and the virtual table definition present; rowids preserved (min 1000, max 100000), kNN top-3 ids and distances identical to the source, int8 and partitioned tables identical |
| `VACUUM INTO` and plain `VACUUM` of such a database with **no** extension | **works** (the copy keeps the shadow tables and the definition) |
| Without the extension: `PRAGMA quick_check`, `integrity_check`, plain tables, FTS5 `MATCH`, FTS5 `delete-all` (the `clearSearchIndex` idiom) | all work |
| Without the extension: `SELECT`/`DELETE FROM`/`DROP TABLE` of the vec0 table | **fail: `no such module: vec0`**; shadow tables can be deleted from but that corrupts the vec0 table's consistency; `PRAGMA writable_schema` + `DELETE FROM sqlite_master` fails (`table sqlite_master may not be modified`) |
| With the extension loaded on the copy | `DROP TABLE` of all vec0 tables then `VACUUM INTO` works (no vec objects left, `integrity_check` ok, 32 KB) |
| **S1: vec0 inside savesphere.db, real backup + restore** | backup file 7,211,723 B (baseline without vectors 1,120,869 B); the vec0 tables are in the backup copy (the scrub cannot remove them); restore on a Hub **without** the extension succeeds (integrity ok, FTS `heron` found, 0.26 s) and the restored database holds all 10 vec objects, unreadable (`no such module: vec0`) until the extension is loaded, after which all 3,000 rows, the first rowid (100000), the vector bytes and a kNN (rowid 100035) match |
| **S2: vectors in a separate `vectors.db`** | backup file 1,120,869 B, identical to the baseline, restore identical to the baseline, nothing named `block_vec` in the restored database; derived data simply absent and rebuilt by the backfill |
| `VACUUM INTO` cost at 400,000 float32 rows | 3.4 s, a full 625 MB copy (a support-bundle copy with vectors would carry them) |

Confirmed: vectors are **derived and may be rebuilt on restore**. Refuted: **"dropped by the scrub"** as a mechanism in the current code (`SnapshotSpec.extra` receives a module-less `DatabaseSync`), and the `backup/classification.spec.ts` rule would additionally have to name 6 or more shadow tables per vec0 table. Making the scrub load the extension needs the DLL in every process that snapshots and still leaves the "Hub restored from a Windows backup onto Docker" case with a dead table that can never be dropped. Keeping vectors out of `savesphere.db` removes the whole class: the vector component opens `data/vectors.db` (WAL, the same pragmas) itself, loads the pinned library, never lists it in a backup or a `VACUUM INTO` copy, and a Hub with no library simply has no `vectors.db`. Joins to passages are done in application code (kNN to rowids, then `doc_blocks` lookups; this costs under 1 ms for 20 rows, see section 5).

## 2. Embedding model: bge-small-en-v1.5 and all-MiniLM-L6-v2 in plain Node

Tokenizer: `@huggingface/tokenizers` 0.2.0 (Apache-2.0, zero dependencies, about 8 KB gzip) against a minimal in-repo WordPiece (`lib-tokenizer.mjs`, about 50 lines): **3,264 of 3,264 identical** (`out/tokenizer-check.json`). Both models share the same `vocab.txt` (sha256 `07eced37...38a3`, 30,522 entries). bge pools CLS and has a 512-token limit; MiniLM pools the mean and has a **256-token** limit (`sentence_bert_config.json`), so a 300 to 510-token block is truncated by MiniLM. bge expects the query prefix `Represent this sentence for searching relevant passages: ` (not used for passages).

Time per block (ms), batch 1, `intraOpNumThreads` = threads, 64 timed blocks (`out/bench-matrix.jsonl`). Peak RSS in brackets (MB, whole process, model loaded by path):

| Model, variant | 1 thread | 2 | 4 | 8 | batch 4 at 4 threads | batch 16 at 4 threads (peak RSS) | cold start, process start to first embedding (4 threads) |
|---|---|---|---|---|---|---|---|
| bge-small fp32 (133 MB) | 144.7 (297) | 81.0 (293) | 50.9 (294) | 43.6 (295) | 102.6 (476) | 110.9 (1,050) | 399 ms |
| bge-small int8 (34 MB) | 93.6 (201) | 53.5 (201) | 29.8 (200) | 26.7 (201) | 65.3 (384) | 104.9 (925) | 283 ms |
| MiniLM fp32 (90 MB) | 49.7 (230) | 33.3 (235) | 20.3 (236) | 15.9 (230) | 18.1 (266) | 25.9 (444) | 350 ms |
| MiniLM int8 (23 MB) | 30.6 (155) | 17.9 (156) | 11.8 (157) | 10.7 (157) | 17.7 (200) | 20.7 (381) | 197 ms |

- **Batch against single:** batching is slower per block on unsorted real blocks (padding to the longest, 100 to 510 tokens) and costs memory (bge fp32 batch 16: 1,050 MB). Use **batch 1** (or batches of at most 4 sorted by length). Threads help to about 4, little beyond.
- **The whole corpus** (3,249 blocks, 8 threads, batch 1): bge fp32 44.6 ms per block (22.4 blocks/s, 145 s, peak RSS 320 MB), bge int8 38.1 ms (26.2 blocks/s, 124 s, 233 MB), MiniLM fp32 16.8 ms (59.5 blocks/s, 55 s, 238 MB). One excerpt query 7 to 9 ms (bge).
- **Backfill estimate for 400,000 blocks** (arithmetic on the measured batch-1 times): bge int8 at 4 threads 3.3 h, at 1 thread 10.4 h; bge fp32 at 4 threads 5.7 h. The first embedding of a 50,000-item Hub is therefore a background job of hours, which the PD-254 "Hub busy" yield and per-job caps must tolerate (resumable, idempotent).
- **Memory:** the V8 heap cap of the worker pool (`--max-old-space-size`) does **not** bound ONNX Runtime (native memory), as with Tesseract in SS4. Peak RSS at batch 1 is 200 MB (int8) to 297 MB (fp32); loading the model from a buffer instead of by path added about 120 MB (414 against 294 MB for fp32 in a side run), so the worker must hand the model to onnxruntime **by file path**.
- **Quality (a self-retrieval proxy, not a semantic benchmark; `out/quality.json`):** 300 excerpts of 12 to 30 words from random blocks, source block in the exact top 10 of all 3,249: bge fp32 0.617 (top 1 0.317, MRR 0.416), bge int8 0.597, MiniLM fp32 0.640 (MRR 0.476); excerpts from the later 45 percent of a block: bge 0.438, MiniLM 0.413. The int8 model's vectors agree with fp32 at mean cosine 0.9965 (min 0.9896). The proxy does not separate the two models; the choice follows context length (a 512-token block is not truncated by bge) and the PD-255 "bge-small class".
- **Model download size:** bge-small int8 34.0 MB (fp32 133.1 MB); MiniLM int8 23.0 MB (fp32 90.4 MB). Plus tokenizer files (0.7 MB `tokenizer.json`, `vocab.txt`, configs).

## 3. Packaged in a real Node SEA

`sea/build-sea.mjs` mirrors `scripts/build-hub-sea.mjs`: esbuild bundle (CJS, node24, same settings) of a stand-in `--internal-worker embed` entry, `--experimental-sea-config` (`main` only, `useCodeCache:false`), copy of `node.exe`, `postject` with the Hub's sentinel fuse. Result `bundle-out/ss5-embed.exe` 93.8 MB (a plain `node.exe` is 93.6 MB: the bundle adds 116 KB, because `onnxruntime-node` cannot be bundled).

How onnxruntime-node ships (the `@napi-rs/canvas` precedent): a **side folder** beside the executable, `ort-native/node_modules/onnxruntime-node/{package.json, dist/, bin/napi-v6/win32/x64/{onnxruntime.dll, onnxruntime_binding.node}}` plus `onnxruntime-common/{package.json, dist/cjs}`, loaded by the worker with `createRequire(path.join(sideRoot, 'noop.cjs'))('onnxruntime-node')`. **32.5 MB** (onnxruntime.dll 31.7 MB). `DirectML.dll` and `dxcompiler.dll` (36.5 MB) ship in the npm package for the DirectML provider but are **not needed** for the CPU provider (verified by removing them and running). `stage-hub.mjs` would copy this folder like `pdf-canvas`; the model (34 MB) is downloaded on opt-in into the data directory, not shipped. For arm64 or Linux the matching `bin/napi-v6/<os>/<arch>` folder is the side folder.

Run the way the Hub pool starts a child (allowlisted environment `SystemRoot windir TZ LANG LC_ALL`, scratch dir as cwd and `TEMP`, `NODE_OPTIONS=--max-old-space-size=256`), 40 corpus blocks (`out/sea-run.jsonl`):

| Config | exit | wall, spawn to exit | cold start (to first embedding) | ms per block | peak RSS | cosine to plain-Node vectors (min over 40) |
|---|---|---|---|---|---|---|
| bge fp32, 4 threads | 0 | 3.24 s | 561 ms | 64.9 | 275 MB | 1.000000 |
| bge int8, 4 threads | 0 | 2.13 s | 304 ms | 44.5 | 184 MB | 1.000000 |
| bge int8, 1 thread | 0 | 5.78 s | 461 ms | 131.7 | 183 MB | 1.000000 |

(The 4th configuration, MiniLM int8, was not run: its comparison file was not produced; MiniLM is not the recommendation.) Not done: running under the Hub Windows **service account** (owed live pass, as SS4's recognizer), and an arm64 build.

## 4. Docker at 512 MB (`--memory 512m --memory-swap 512m`, uid 10001)

`apps/hub/Dockerfile` uses **`node:24-alpine`** for both stages. Logs `out/docker-*.log`.

| Base and runtime | Result |
|---|---|
| `node:24-alpine`, `onnxruntime-node` 1.31.1 | **FAILS to load**: `Error loading shared library ld-linux-x86-64.so.2: No such file or directory (needed by .../libonnxruntime.so.1)`. The package ships only glibc binaries. With `apk add gcompat libstdc++` it still fails: `Error relocating libonnxruntime.so.1: fcntl64: symbol not found` |
| `node:24-alpine`, `onnxruntime-web` 1.31.1 (WASM, 153 MB installed) | loads and runs in plain Node. **fp32 is OOM-killed at 512 MB** (cgroup `oom_kill 3`). int8 runs but sits **at the cap**: peak RSS 460 / 478 / 502 MB for 1 / 2 / 4 threads (cgroup `memory.peak` 537,104,384), 259.1 / 145.5 / 90.9 ms per block (2.5 to 3 times slower than native), cosine to native int8 vectors 0.9967. Not recommended |
| `node:24-slim` (Debian 12, glibc), `onnxruntime-node` 1.31.1 (297 MB installed) | **PASS, no OOM** (cgroup `memory.peak` 536,915,968 reflects page cache of the model files; `oom 0`). fp32 152.4 / 82.2 / 50.7 ms per block (1 / 2 / 4 threads), peak RSS 321 / 276 / 320 MB; int8 85.3 / 53.6 / 34.9 ms, peak RSS 205 / 191 / 206 MB; cosine to the Windows vectors 1.000000 (cross-platform parity); cold start 454 to 1,517 ms (first run includes npm layer cache effects). ORT's Linux build prints `telemetry_1ds.cc ... No readable CA bundle was found; telemetry HTTPS uploads will be unavailable` at start: see owed passes |

The slim image is about 18 MB larger than alpine at the base (81.3 MB against 62.8 MB, `docker image inspect`). **sqlite-vec on Docker** (PD-147 says the Alpine image has no build): the npm `sqlite-vec-linux-x64` 0.1.9 `vec0.so` (sha256 `59237308...c4498e8`) **fails on Alpine** (`__memcpy_chk`, `__fread_chk`: symbol not found) and **loads and answers kNN on `node:24-slim`**. A musl build is possible (`docker-scripts/vec-musl-build.sh`: the v0.1.9 amalgamation tarball, sha256 `3acd67cb...cf61`, compiles on Alpine with gcc 15 after deleting its three `typedef u_int*` lines; the result loads and answers kNN) but it is a build we would own rather than a pinned release file. A glibc runtime base therefore gives the Docker Hub both semantic search and the pinned upstream library.

## 5. Scale: 100,000 and 400,000 rows

Real corpus vectors (3,249, bge-small fp32) plus SYNTHETIC rows: row `r` >= 3,249 is a seeded perturbation of a random real vector (`lib-vec.mjs`; cosine to its base about 0.65 to 0.96), so the neighbourhoods are dense like a real corpus, not uniform noise. Queries are the 50 real excerpt vectors. vec0 is an exact, single-threaded scan (no ANN index in v0.1.9). WAL, `synchronous=FULL`, inserts in 10,000-row transactions, `wal_checkpoint(TRUNCATE)` before the size is read, default page cache (`out/scale-*.json`). Latency is the whole `SELECT rowid, distance ... MATCH ? AND k = 20` call through `node:sqlite`, 50 queries after 3 warm-ups, host shared with other spikes.

| Storage | Rows | DB size | Bytes per row | Insert (cumulative, rows/s) | kNN k=20 p50 / p95 / max (ms) | recall@10 / @20 against exact float32 |
|---|---|---|---|---|---|---|
| float32 (L2) | 100k | 149.4 MB | 1,566 | 4.8 s, 20,944 | 160.6 / 168.9 / 173.3 | 1 / 1 |
| float32 (L2) | 400k | 596.1 MB | 1,563 | 22.4 s, 17,844 | 615.6 / 642.9 / 662.7 | 1 / 1 |
| float32 `distance_metric=cosine` | 100k | 149.4 MB | 1,566 | 4.3 s | 158.1 / 171.5 / 173.8 | 1 / 1 |
| float32 cosine | 400k | 596.1 MB | 1,563 | 17.8 s | 633.6 / 655.1 / 661.6 | 1 / 1 |
| **int8**, one fixed scale 127/max|x| = 235.9 | 100k | **39.0 MB** | 409 | 3.5 s, 28,732 | 60.9 / 64.5 / 67.3 | **0.970 / 0.974** |
| **int8** | 400k | **155.7 MB** | 408 | 14.3 s, 27,999 | **241.9 / 259.7 / 263.6** | **0.954 / 0.963** |
| int8, built-in `vec_quantize_int8(...,'unit')` (x*127 clamped) | 100k | 39.0 MB | 409 | 3.3 s | 61.4 / 66.2 / 67.3 | 0.912 / 0.916 |
| int8 `'unit'` | 400k | 155.7 MB | 408 | 17.7 s | 242.7 / 255.7 / 258.1 | 0.900 / 0.904 |
| bit (`vec_quantize_binary`, hamming) | 100k | 6.8 MB | 71 | 2.9 s | 6.8 / 7.0 / 7.3 | 0.370 / 0.348 |
| bit | 400k | 27.4 MB | 72 | 11.7 s | 27.2 / 30.6 / 32.7 | 0.288 / 0.333 |

Recall on the **real subset only** (3,249 blocks, 300 real queries, exact float32 cosine computed in JS as the truth; `out/recall-real.json`): bge fp32 vectors, float L2 and cosine 1.000; **int8 0.969 / 0.972**; int8 `'unit'` 0.923 / 0.920; bit 0.431 / 0.430 (MiniLM vectors: int8 0.987, 'unit' 0.946, bit 0.534). A single global scale (127 over the largest absolute component of the corpus) is clearly better than sqlite-vec's built-in `'unit'` mapping, because 384-d unit vectors have small components; the scale must be fixed per model and stored in the vector table's metadata (the query vector uses the same scale).

**Hybrid over 400,000 blocks** (`fts-fusion.mjs`; an FTS5 external-content porter index over the 3,249 real blocks plus 396,751 SYNTHETIC blocks made of 100 to 200-word windows of real text, 543 MB, built in 5.5 s of inserts plus a 13.5 s rebuild; query = an OR of up to 6 content words from the excerpt; BM25 top 50 + vec0 kNN k=50 + reciprocal rank fusion k=60 + loading the top 20 passages; sequential, one connection, 50 queries):

| Vectors | FTS BM25 p50 / p95 | kNN k=50 p50 / p95 | fusion | hydrate 20 | **total p50 / p95 / max (ms)** |
|---|---|---|---|---|---|
| int8 | 132 / 212 | 235 / 262 | under 0.1 ms | 0.4 / 0.7 | **370 / 472 / 475** |
| float32 | 103 / 163 | 444 / 502 | under 0.1 ms | 0.3 / 0.7 | 562 / 621 / 643 |

The PD-255 budget (hybrid p95 under 1 s over 50,000 items) is **plausible at 400,000 blocks for int8 (472 ms) and for float32 (621 ms)** on this host, with the caveats that the corpus is synthetic beyond 3,249 blocks, the FTS part alone (p95 163 to 212 ms for a 6-term OR) is at the separate full-text budget of 200 ms, the scan is linear (about 0.65 ms per 1,000 int8 rows: 1,000,000 blocks would be about 650 ms for the kNN alone), the machine was shared, and the Hub host is not this CPU. The FTS and kNN legs are independent and can run concurrently on two connections.

**Choice: int8** with a fixed per-model scale (memory 4 times smaller, kNN 2.5 times faster, backups and copies 4 times smaller, recall@10 0.95 to 0.97 against exact float32). Float32 remains available as a setting if the owner prefers exactness; at 596 MB it is not a default.

## Pinned artifacts

| Name | Version | Licence | Size | sha256 |
|---|---|---|---|---|
| `onnxruntime-node` (npm) | 1.31.1 | MIT | 307.6 MB unpacked (all platforms); win32-x64 `onnxruntime.dll` 31,736,672 B | `onnxruntime.dll` `beb6e1ed...efd11c45`; `onnxruntime_binding.node` (win32-x64, 358,200 B) `8d9f996f...a23d16f`; linux-x64 `libonnxruntime.so.1` (47,552,704 B) `f19a4da4...b0e6f`; npm integrity `sha512-ijnSghbD...bPYYQw==` |
| `onnxruntime-common` (npm) | 1.31.1 | MIT | 1.1 MB | npm integrity `sha512-F+nnYNiQ...LZjpg==` |
| `onnxruntime-web` (npm, fallback only) | 1.31.1 | MIT | 150.6 MB unpacked, `ort-wasm-simd-threaded.wasm` 14.8 MB | npm integrity `sha512-5GeH+bWQ...82URw==` |
| `@huggingface/tokenizers` (npm) | 0.2.0 | Apache-2.0 | 361 KB unpacked | npm integrity `sha512-LidMHe1F...99pg==` |
| `BAAI/bge-small-en-v1.5` `onnx/model.onnx` (fp32), revision `5c38ec7c405ec4b44b94cc5a9bb96e735b38267a` | 1.5 | MIT (model card) | 133,093,490 B | `828e1496d7fabb79cfa4dcd84fa38625c0d3d21da474a00f08db0f559940cf35` |
| `Xenova/bge-small-en-v1.5` `onnx/model_quantized.onnx` (int8, dynamic quantization of the above), revision `ea104dacec62c0de699686887e3f920caeb4f3e3` | 1.5 | derived from the MIT model; **the Xenova repository declares no licence field**: record or re-quantize in-house before shipping | 34,014,426 B | `6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4` |
| bge `tokenizer.json` / `vocab.txt` (BAAI, same revision) | | MIT | 711,396 B / 231,508 B | `d241a60d...9e5c66` / `07eced37...38a3` |
| `sentence-transformers/all-MiniLM-L6-v2` `onnx/model.onnx`, revision `1110a243fdf4706b3f48f1d95db1a4f5529b4d41` | | Apache-2.0 | 90,405,214 B | `6fd5d72fe4589f189f8ebc006442dbb529bb7ce38f8082112682524616046452` |
| `Xenova/all-MiniLM-L6-v2` `onnx/model_quantized.onnx`, revision `751bff37182d3f1213fa05d7196b954e230abad9` | | derived from the Apache-2.0 model (Xenova: licence field apache-2.0) | 22,972,370 B | `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1` |
| MiniLM `tokenizer.json` | | Apache-2.0 | 466,247 B | `be50c362...572037` |
| `sqlite-vec` Windows `vec0.dll` (the repository's pin, `scripts/fetch-sqlite-vec.mjs`) | 0.1.9 | MIT OR Apache-2.0 | | `fcf98662a7ad9dce394b96a88f91032047823831b951c76636787c312a6476e6` |
| `sqlite-vec-linux-x64` `vec0.so` (glibc; loads on Debian, fails on Alpine) | 0.1.9 | MIT OR Apache-2.0 | 159,816 B | `5923730861b86c707cca5602b5f91092f9e52a46706dbc6e269fd4bb9c4498e8` (npm integrity `sha512-w3tCH8xK...T7JQA==`) |
| sqlite-vec amalgamation tarball (musl build input) | 0.1.9 | MIT OR Apache-2.0 | | `3acd67cb4aff080c7050926fd3cf8227905fe5b7ee3829d8ee5024ab1283cf61`; the spike's musl `vec0.so` 163,704 B `b3f39cbc35678e4af19907c93a1a401182013b13ccbd074943318ed8dd6dcb38` (a local build, not a release artifact) |

The downloaded model and binary files are untrusted data: only their bytes are read; the hashes above are the Hugging Face LFS object ids (matching the files downloaded) and npm integrity values, recorded trust-on-first-download.

## Recommended plan amendments

**PD-255 (embeddings and hybrid search)**
- Vectors live in **`data/vectors.db`** (its own SQLite file, WAL, loaded only by the vector component with the pinned library), **not in `savesphere.db`**. Replace "dropped by the scrub" with "never in `savesphere.db`, never in a backup, export or support bundle, and rebuilt by the backfill"; the backup classification needs no vec0 shadow-table entries. A drift check compares `vectors.db` with the passage table by application query.
- Default model **bge-small-en-v1.5, 384 dimensions, int8 (the dynamic-quantized ONNX, 34 MB)**; `onnxruntime-node` 1.31.1 on a glibc runtime. Store the model id, dimension, quantization and the fixed int8 scale (127 over the largest absolute component, 235.9 for this model) in a metadata table; queries use the same scale; the table is keyed by model id. Use the global scale, not sqlite-vec's `'unit'` mapping (recall@10 0.97 against 0.92).
- Storage: int8, 408 bytes per row on disk, 156 MB for 400,000 blocks (float32 596 MB). kNN is an exact linear scan: record the cost model (about 0.65 ms per 1,000 int8 rows, p95 260 ms at 400,000) and the future lever (a bit-vector pre-filter, 6.8 ms per 100,000 rows but recall 0.29 to 0.37, only with a rescore) in case a corpus grows past about 1,000,000 blocks.
- Hybrid budget: **plausible** (measured p95 472 ms over 400,000 blocks with int8, 621 ms with float32, sequential); say so, keep the FTS leg inside its own 200 ms, and run the two legs concurrently if needed. Block cap: embed at most 510 content tokens (the 8,000-character cap of PD-254 is about 2,000 tokens, so the tail of a long block is not embedded; split long blocks at 400 to 510 tokens).

**PD-254 (pipeline)**
- `ai.embed` runs in a child of the worker pool at **batch size 1**, 2 to 4 ONNX threads, the model passed by file path: measured peak RSS 200 MB (int8) to 297 MB (fp32), so a 384 MB class for the child; the pool's `--max-old-space-size` does not bound it, the container (or Windows job) limit does. One embed child at a time by default; the Hub-busy yield matters because the 400,000-block backfill is 3.3 h (4 threads) to 10.4 h (1 thread).
- Processor identity = model id + quantization + scale + tokenizer hash; a changed id re-embeds lazily (already the rule).

**PD-263 (catalogue and dependencies)**
- Dependencies: `onnxruntime-node` 1.31.1 (MIT) and `@huggingface/tokenizers` 0.2.0 (Apache-2.0) in `apps/hub` only (a native-addon boundary check like `@napi-rs/canvas`'s in `check-package-boundaries.mjs`); `onnxruntime-web` is a recorded but rejected fallback.
- Windows packaging: side folder `ort-native/node_modules/{onnxruntime-node, onnxruntime-common}` (32.5 MB, `DirectML.dll` and `dxcompiler.dll` excluded) staged beside the executable by `stage-hub.mjs`; the model and tokenizer files are the opt-in, hash-pinned download into the data directory (34 MB plus 0.7 MB for int8).
- **Docker: change the runtime base from `node:24-alpine` to a glibc image (`node:24-slim`)**; musl cannot load the ORT binary (and `gcompat` does not rescue it) and the pinned glibc `sqlite-vec-linux-x64` loads there, which also retires the "Docker has no vector build" limitation of PD-147. `npm ci --ignore-scripts` is already used, which also skips `onnxruntime-node`'s postinstall download.

## Owed live passes and limits

- **OWED-LIVE-PASS** onnxruntime-node inside the SEA under the Hub **Windows service account** (the DLL load and `TEMP` handling), as the SS4 recognizer pass; also on arm64 Windows.
- **OWED** confirm ORT sends nothing: the Linux build logs a 1DS telemetry initialization; no session option to disable it was found in the JS API. Run a Docker `--network none` and a packet capture on the glibc image, and block the 1DS endpoints if it tries; the privacy invariant of PD-264 ("with a local model nothing leaves the host") depends on it. (The Windows build printed no such line.)
- The "Hub CPU" is this Ryzen 9 5900X under load from other spikes; the reference host (PD-255) number needs a rerun there. The corpus beyond 3,249 blocks, both for vectors and for FTS, is synthetic and labelled so.
- MiniLM int8 was not run through the SEA, and MiniLM was not embedded for the int8 corpus comparison (its fp32 recall rows are included).
- Not measured: concurrent write load during a kNN scan, `mmap_size` tuning, a vec0 table at 1,000,000 rows, a cloud embedding slot, the re-embed cost of a model change in the UI.
