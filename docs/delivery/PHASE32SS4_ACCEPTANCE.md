# Phase 32-SS4 implementation and acceptance evidence

**Status: the build is complete and gated (Milestones 962-997, 2026-12-10 to 2026-12-13); closure is gated on the physical passes below, none of which has been run.** SaveSphere Ink and PDF is built: the portable ink model and engine, hybrid notes (`inkBlock` and `image`), the PDF viewer and annotation layer, "Export annotated copy", the Android document scanner, the recognition framework with Tesseract, the Windows ink recognizer helper and the Samsung Notes fidelity pass, replica derived passages, the infinite canvas and live item cards. The four track gates and the exit suites are green for everything that ran on this machine, and every figure below is from the plan's gate records. **Nothing has run on a physical device, a pen, a packaged build, a Docker daemon, an elevated terminal, a real PDF viewer or one of the owner's real exports.**

**Per [PD-237](PHASE32SS4_PLAN.md#pd-237--closure-an-automated-gate-three-physical-device-passes-and-the-samsung-run), unlike 32-SS1 to 32-SS3, the phase closes when these passes pass, while the build is complete and gated.** The roadmap's exit gate names them and the owner has all three devices: a Galaxy S25 Ultra, a Galaxy Tab with S Pen and a Windows pen device. The 32-SS3 owed passes still do not gate 32-SS4; they keep their deadline, the 32-SS5 release checklist ([32-SS3 acceptance](PHASE32SS3_ACCEPTANCE.md)). A pass that fails is a defect against 32-SS4 and is fixed and rerun; a skipped pass stays **OWED**.

The decisions are [PD-217 to PD-239](PHASE32SS4_PLAN.md), the as-built record is the [As built (summary)](PHASE32SS4_PLAN.md#as-built-summary) and the per-milestone detail is in [Deviations and implementation notes](PHASE32SS4_PLAN.md#deviations-and-implementation-notes). The Hub still has one owner and one environment (PD-027).

## Implemented scope

| Milestones | Implementation |
|---|---|
| 962 | Decisions PD-217 to PD-239; program documents amended |
| 963-966 | The four spikes (ink, recognition, PDF and scanner, canvas) and the go/no-go record: go for all four tracks |
| 967-975 | Track A: document kinds and `doc_id`, `@dude-devtools/savesphere-ink`, editor schema version 2, web and Electron ink, Android ink (`androidx.ink`), the `image` node, write-time recognition, convert to text, the Track A suites |
| 976-982 | Track B: the annotation layer, the PDF viewer (web, Electron view-only, Android bundle), annotation tools, "Export annotated copy", the Android document scanner, the Track B suites |
| 983-989 | Track C: the recognition framework, the Windows ink-recognizer helper, Tesseract, OCR coverage and the backfill, Samsung Notes fidelity, replica derived passages, the Track C suites |
| 990-995 | Track D: the canvas core, renderer and interaction, ink and images on the canvas, live item cards, the canvas on every surface, the Track D suites |
| 996 | Exit suites: the as-built constraint audit, the vault-leak coverage manifest, the offline-replay matrix for ink, annotations, scans and the canvas, the bundle budgets |
| 997 | The as-built summary, this document and the final gate record |

## Automated exit gate evidence

The gate is [PD-237](PHASE32SS4_PLAN.md#pd-237--closure-an-automated-gate-three-physical-device-passes-and-the-samsung-run)'s: ink, annotation layers and canvases merge additively offline; the originals-untouched suite passes; every recognition path produces passages that search finds on the Hub and on both replicas; the recognition corpus meets its thresholds (regression gates on a synthetic corpus, not claims about real handwriting); the hostile-input, vault-leak and bridge suites pass; the canvas benchmark passes; and the audit of every 32-SS4 row of the as-built table passes. The counts below are the plan's gate records, not figures re-measured by Milestone 997.

### Track gate records

| Gate | Milestones | Date | Result and counts | Record |
|---|---|---|---|---|
| Track A, ink core and hybrid notes | 967-975 | 2026-12-11 | Green after the listed fixes: `lint`, `check:generated`, `check:dockerfiles`, `hub:compile`, `check:mobile`, `test:packages` (6,144), `test:hub`, `test:electron`, `test:mobile`, `test:high-consequence`, `ng test` (10,266) and Gradle `:dude-devtools-ink:testDebugUnitTest` (89). One environmental failure owed: the elevated `hub-integration` spec | [Milestone 975 entry](PHASE32SS4_PLAN.md#milestone-975--track-a-suites) |
| Track B, PDF and scanner | 976-982 | 2026-12-12 | Green for what ran: `test:packages` (847 files, 6,531 tests), `test:electron` (198 files, 2,519 tests), `ng test` (956 files, 10,279 tests), `test:mobile` (88 files, 1,105 tests plus six `node --test` files), the production build (1.38 MB initial) and the rest; one fix (the vault table named in the document store). The Gradle `pdf` and `scanner` suites were not run | [Milestone 982 entry](PHASE32SS4_PLAN.md#milestone-982--track-b-suites) |
| Track C, recognition and Samsung Notes | 983-989 | 2026-12-12 | Green for what ran, after four fixes: `test:packages` (849 files, 6,542 tests), `test:hub` (392 files, 5,090 tests passed, 15 skipped), `test:electron` (199 files, 2,528 tests), `ng test` (958 files, 10,294 tests), `test:mobile` (88 files, 1,108 tests), `check:hub-capabilities`, `test:high-consequence` and one production build (1.39 MB initial) | [Milestone 989 entry](PHASE32SS4_PLAN.md#milestone-989--track-c-suites) |
| Track D, canvas, plus the exit suites | 990-996 | 2026-12-13 | Green for what ran, after one fix (the two Dockerfiles lacked the canvas package manifest): `test:packages` (905 files, 7,341 tests), `test:hub` (401 files, 5,268 tests passed, 15 skipped), `test:electron` (202 files, 2,569 tests), `ng test` (968 files, 10,419 tests), `test:mobile` (93 files, 1,161 tests plus the native privacy test), `check:hosts`, `check:dockerfiles`, `check:portable`, `check:hub-capabilities`, the three WebView bundle checks, `test:high-consequence` and one production build (1.39 MB initial, prefetch 525.7 kB of 800 kB) | [Milestone 996 entry](PHASE32SS4_PLAN.md#milestone-996--exit-suites) |
| Documentation gate | 997 | 2026-12-13 | Recorded in the [final gate record](PHASE32SS4_PLAN.md#phase-32-ss4-final-gate-record): the as-built audit spec with this file present, `lint`, `generate:registry` and `check:generated` | [Milestone 997 entry](PHASE32SS4_PLAN.md#milestone-997--as-built-docs-acceptance-document-and-final-gate-record) |

### What each requirement is proven by

| Requirement | Suite | What it proves |
|---|---|---|
| Ink, annotations and canvases merge additively offline | `packages/savesphere-ink` merge matrix, `packages/savesphere-canvas/src/merge-matrix.spec.ts` (27), `apps/web/src/app/core/savesphere/canvas-merge-matrix.spec.ts`, `packages/savesphere-editor/src/canvas-merge-matrix.spec.ts`, `apps/hub/src/savesphere/docs/canvas-merge-matrix.spec.ts` (6), the annotation merge specs | Three replicas (the Agent replica, Android and Hub web) edit a base offline and converge in every delivery order with no loss and no duplicate; the Hub derives the same links and passages in every order |
| Originals untouched | `apps/hub/src/savesphere/pdf-export/originals-untouched-scan.spec.ts`, `export-parse-back.spec.ts`, `apps/mobile/src/savesphere/pdf-host/pdf-originals-readonly.spec.ts`, the recognition idempotence cases | The SHA-256 of every PDF and image original is the same before and after every annotation, export, OCR, recovery and backfill path |
| Every recognition path yields searchable passages | `apps/hub/src/savesphere/recognition/recognition-paths.spec.ts`, `ocr-coverage.spec.ts`, `replica-passages.spec.ts`, `packages/savesphere/src/derived-passages.spec.ts` | Ink, OCR, annotation, scan and Samsung recovery passages reach Hub search and both replica feeds, with the page or block anchor |
| Recognition corpus thresholds | `apps/hub/src/savesphere/recognition/recognition-corpus.spec.ts` (12) | Per-class, per-engine memory and CER gates on a synthetic corpus; not a claim about real handwriting |
| Hostile input | `hostile-pdf-export.spec.ts`, the Samsung `ink-recoverer.spec.ts`, the image-header and helper-failure specs, `bridge-fuzz.spec.ts` (49 tests), `sys-validation-ink-fuzz.spec.ts` | Malformed, encrypted, recursive and huge PDFs and images are refused with closed codes; stroke payloads over the bridge and the `recognizeInk` IPC are held to strict validators |
| Vault leak | `vault/vault-leak.suite.spec.ts` (54), `vault/vault-leak-ss4-coverage.spec.ts` (57: 18 surfaces x 3 entities) | No OCR, handwriting, annotation, card preview or canvas text of a vault item reaches FTS, a replica feed, an export, a mirror, a backup, the audit log or a log |
| Offline replay | `savesphere-offline-replay-matrix.spec.ts` (53), `savesphere-ss4-replay-matrix.spec.ts` (11) | Every ink, annotation, scan, export, canvas and recognition operation sent twice and after a simulated crash ends equal to a control that received it once |
| Canvas performance | `node scripts/canvas-bench.mjs --run`, `size-ceilings.spec.ts` (16), `bench-gates.spec.ts` | On the GPU path every scenario passes the 16.7 ms work gate (`drag-50-selected` 0.3 ms at 5,000 elements, 0.5 ms at 10,000). These are **uncapped main-thread work figures from a Remote Desktop host, not frames** (OWED-CANVAS-FPS) |
| IME compositing | `node scripts/canvas-ime.mjs`, `interaction/remote-update-hold-text.spec.ts` | A remote insert at the composing caret passes 9 of 9 with the hold and 4 of 14 without, driven by CDP in Chromium; a real OS IME is owed (OWED-CANVAS-FPS) |
| As-built constraint audit | `apps/hub/src/savesphere/savesphere-ss4-asbuilt-audit.spec.ts` (30) | Every row of the PD-238 table and of the program table's 32-SS4 rows is claimed by an audit entry and holds in code; the 13 OWED ids are listed below and required in this file |
| Bundle budgets | `scripts/check-savesphere-bundle-budgets.mjs` (a `postbuild` step), `tests/savesphere-bundle-budgets.spec.ts` (15) | The initial bundle is 1.39 MB raw and holds no ink, PDF, canvas, Yjs or Tiptap module; each lazy chunk is under its ceiling and outside the entry closure and the prefetch group |
| Confirmation boundaries | `npm run test:high-consequence` | "Show linked images inline" and "Re-run recognition" preview first and write nothing until the single-use token is confirmed |
| Kotlin and Android | `:dude-devtools-ink:testDebugUnitTest` (89 at the Track A gate), `:dude-devtools-pdf:testDebugUnitTest` (19) and `:dude-devtools-scanner:testDebugUnitTest` (16), `tests/mobile-native-privacy.test.mjs` | Only the ink suite is recorded in a track gate; the PDF and scanner suites are recorded green when written (Milestones 979 and 981) but listed as not run by the Track B gate, so all three are re-run in step A0. The native privacy test passes (its merged-manifest part skips until a release build exists) |

### Exit gate status

| Requirement | Automated evidence | Owed pass |
|---|---|---|
| Ink merges additively offline across the Agent replica, Android and the Hub | The merge matrices above | A2 (airplane-mode ink merged with the desktop on the S25 Ultra) |
| Annotation layers and canvases merge the same way | The matrices above | A2, W4 |
| The originals-untouched suite passes | Green at the Track B and Track C gates | V1 (the three viewers, on a real file) |
| Every recognition path produces passages search finds | The recognition path and replica specs | A5 (ML Kit), H1 (the Windows recognizer), S1 (a real Samsung export) |
| Corpus thresholds met | The corpus spec | The ML Kit row is set after A5 |
| Hostile-input, vault-leak and bridge suites pass | The suites above | A6 (CSP and lockdown in a real WebView) |
| The canvas performance benchmark passes | The benchmark, uncapped work | F1 (display-paced 60 fps) and A7 (the S25 Ultra at 50 fps), I1 (real IMEs) |
| The audit of every 32-SS4 row passes | 30 of 30 | The 13 OWED ids below |

## OWED items

Each OWED id of the as-built audit is a guided step below. The audit spec (`apps/hub/src/savesphere/savesphere-ss4-asbuilt-audit.spec.ts`) requires every id to appear in this file.

| OWED id | Carried by |
|---|---|
| OWED-S25-TAB-INK | A2 to A4 (S25 Ultra), T1 (Galaxy Tab) |
| OWED-WINDOWS-PEN | W1 to W4 |
| OWED-CANVAS-FPS | F1, A7, I1 |
| OWED-PDF-VIEWERS | V1, A4 |
| OWED-SCANNER-DEVICE | A5 |
| OWED-MERGED-MANIFEST | A0 |
| OWED-WEBVIEW-CSP-DEVICE | A1 |
| OWED-SERVICE-ACCOUNT | H1 |
| OWED-DOCKER-SEA-OCR | H2 |
| OWED-SAMSUNG-EXPORT | S1 |
| OWED-MLKIT-INK | A5 |
| OWED-HUB-INTEGRATION | H3 |
| OWED-BROWSER-NAV | B1 |

## Guided owner script

For the owner. Run the groups in any order except where one names another. Each step is an action to take followed by what you should see, written as a checkbox. Tick it when it passes, and record the evidence in the **Result** line under each group and mark Pass or Fail. A Fail is a defect to fix and rerun, not a note; a skipped group stays **OWED**.

**Privacy of the results.** Record **counts and words only**: counts of strokes, pages, items, passages, annotations and failures, versions, devices and millisecond figures. Never paste a title, a handwriting sample, recognized text, a file name, a path from your data, an address or a screenshot of content. Where a step says "send back", send only what it names. Hand-written notes and real exports stay on your machine.

**Common setup.**

- A Hub built from the current `master` as a Windows 11 service (`dude-devtools-hub provision status` shows the content store, FTS and blob store `ready`), the owner created, SaveSphere provisioned. A throwaway library is better than real data until the passes pass.
- The desktop app enrolled to that Hub, Settings > Sync > SaveSphere on for the desktop and every phone, and the repository checked out on the machine that runs the commands (`npm install` done).
- The owner password for step-up prompts.
- Per device: **Samsung Galaxy S25 Ultra** (S Pen), **Samsung Galaxy Tab with S Pen** and a **Windows pen device** (a Surface-type or Wacom). These are the three devices [PD-237](PHASE32SS4_PLAN.md#pd-237--closure-an-automated-gate-three-physical-device-passes-and-the-samsung-run) names.

### A0. The Android build, the Gradle suites and the merged manifest (OWED-MERGED-MANIFEST)

Sources: Milestones 971, 979, 981, 994, 996. Run on the machine that builds Android (JDK and the Android SDK present).

- [ ] **Gradle suites.** From `apps/mobile/android` run `./gradlew :dude-devtools-ink:testDebugUnitTest :dude-devtools-pdf:testDebugUnitTest :dude-devtools-scanner:testDebugUnitTest` (use `gradlew.bat` on Windows). Pass: all green (the ink suite was 89 tests at Track A, the PDF suite is 19, the scanner suite 16). Send back: the three totals.
- [ ] **Fresh release build.** Run `npm run mobile:prebuild`, then the Gradle release build the `mobile-package` job runs, so a merged release manifest exists.
- [ ] **Merged release manifest.** Run `DUDE_REQUIRE_MERGED_RELEASE_MANIFEST=1 node --test tests/mobile-native-privacy.test.mjs` (set the variable with `$env:` on PowerShell). Pass: it runs rather than skips and passes, with the exact permission set (`ACCESS_NETWORK_STATE`, `CAMERA`, `INTERNET`, `RECEIVE_BOOT_COMPLETED`, `VIBRATE`, `WAKE_LOCK`, the own-package dynamic-receiver permission), the six exported components, and `GmsDocumentScanningDelegateActivity` present with `exported="false"` as the only document-scanner component. Send back: pass or fail and, on a fail, the component or permission name that differs.
- [ ] **Bundles fresh.** `npm run check:webview`, `check:pdf-webview` and `check:canvas-webview` report fresh.

**Result: OWED.**

### A1. The three Android WebView bundles on a device (OWED-WEBVIEW-CSP-DEVICE)

Sources: Milestones 971, 979, 994 (the note, PDF and canvas bundles). Install the release or preview build from A0 on the S25 Ultra, paired to the Hub, with `adb` connected.

- [ ] **Each bundle mounts.** Open a note, then a PDF attachment ("Open in viewer"), then a canvas (created on the web first; Android has no "New canvas"). Pass: each page renders and is usable; there is no blank WebView.
- [ ] **No CSP violation.** Run `adb logcat -c`, repeat the three opens, then `adb logcat -d | findstr /i "Content Security Policy"` (or `grep -i` on a Unix shell). Pass: no violation line from any of the three bundles. The PDF bundle's only permitted exceptions are the `worker-src blob:` worker and the single `connect-src https://pdf-blob.invalid` origin that native answers.
- [ ] **The pdf.js worker starts from a `blob:` URL** and a 200-page PDF scrolls to the end without the page going blank. Send back: page count, scroll smoothness in words, any renderer-process loss.
- [ ] **Lockdown.** Tap a link inside a note: it opens the system handler, never in-page navigation; the WebView is never given `file:` or `content:` access. Pass: stated in words.

**Result: OWED.**

### A2. Galaxy S25 Ultra, ink: latency, handoff, palm rejection, S Pen button, offline merge (OWED-S25-TAB-INK)

Sources: Milestones 963, 971, 975, 979, 992. About 30 minutes. The build from A0, a throwaway note, and the desktop app open on the same Hub.

- [ ] **Wet to dry without a gap.** New note, add an ink block, write with the S Pen at several speeds, in red and in black. Pass: the wet stroke (`androidx.ink`) is replaced by the dry stroke with **no white flash, no doubled red-blue stroke at the end and no moving stroke** (the Milestone 963 emulator run proved the mechanism and left the visual proof owed). Record words.
- [ ] **Latency.** Compare the S Pen tip to the line with a 240 fps camera, or against Samsung Notes written side by side. Pass: not visibly worse than Samsung Notes. Send back: the figure in milliseconds if measured, else "comparable" or "worse".
- [ ] **The 33 ms handoff.** Write 30 short strokes 150 ms apart. Pass: all 30 are committed, in order, none lost and none doubled (count the strokes in the saved note). Send back: strokes drawn and strokes saved.
- [ ] **Palm rejection.** Rest the whole hand on the screen while writing with the pen, then pan and pinch with two fingers. Pass: the palm leaves no mark, the two-finger gestures pan and zoom, and with "Draw with finger or mouse" off a finger never inks.
- [ ] **S Pen side button as eraser.** Hold the barrel button and drag over strokes. Pass: no wet stroke is drawn, whole strokes are removed, and the eraser tool's partial erase removes only the touched part. Also hover the pen above the screen: nothing is drawn.
- [ ] **Scroll and zoom with ink present**, and rapid short strokes arriving during a handoff. Pass: strokes stay aligned to the paper and nothing is dropped.
- [ ] **Airplane-mode ink, then merge.** Enable airplane mode, write three strokes and erase one, close and reopen the note, disable airplane mode, and wait for the sync. On the desktop, write a different stroke in the same note before reconnecting the phone. Pass: both devices show the same note with every surviving stroke from both, no loss and no duplicate. Send back: strokes on each device before and after the merge.

**Result: OWED.**

### A3. Galaxy S25 Ultra, convert to text and recognition search (OWED-S25-TAB-INK)

- [ ] On the desktop, write a short sentence in an ink block, select it and use Convert to text. Pass: the text is inserted and the strokes stay. On the phone, select the sentence with the lasso and use Convert to text (added at Milestone 1110). Pass: the text is inserted, the selected strokes are removed and Undo restores them.
- [ ] Search the Hub web app and the phone for a word you handwrote. Pass: an `ink` hit appears with its jump to the block. Send back: found or not found, per surface.

**Result: OWED.**

### A4. Galaxy S25 Ultra, PDF annotation and the pdf.js reader (OWED-PDF-VIEWERS, OWED-S25-TAB-INK)

Sources: Milestones 977 to 980. Use a throwaway 200-page PDF and a short text PDF.

- [ ] **The viewer.** Open the long PDF through "Open in viewer". Pass: page n/N, zoom, find and the outline panel work; a real touch text selection shows handles; scrolling holds a steady frame rate. Send back: scroll smoothness in words and any memory warning.
- [ ] **Annotations.** Highlight, underline, strike out, add a comment, add a text box, draw with the S Pen at three zoom levels and on a rotated page, then use the eraser and the lasso. Pass: the wet stroke lines up with the dry one at each zoom and rotation, and the annotation list shows each item.
- [ ] **Offline layer.** With a layer already opened, enable airplane mode, add two annotations, reconnect. Pass: they appear on the Hub web viewer. (A first open with no connection is read-only by design.)
- [ ] **The annotated export** is checked in V1.

**Result: OWED.**

### A5. Galaxy S25 Ultra, the scanner and the ML Kit consent (OWED-SCANNER-DEVICE, OWED-MLKIT-INK)

Sources: Milestones 973, 981.

- [ ] **First scan.** From the capture screen choose "Scan a document" with a network connection. Pass: the first-use hint says the scanner module downloads through Google Play services; the scanner opens; a three-page scan returns JPEG pages and a PDF. Send back: pages returned and whether the first scan needed a download.
- [ ] **New PDF item.** Choose "New PDF item". Pass: it appears in the inbox as a file item with the scan's PDF, and after the Hub's text extraction its text is searchable. Repeat offline and reconnect: exactly one item.
- [ ] **Add to this note.** From an open note scan two pages and choose "Add to this note", online and then offline. Pass: one `image` node per page at the caret, the pages upload (offline they wait and finish on reconnect), and no page is attached twice. Send back: pages scanned, attachments on the note.
- [ ] **Without the module cached.** Disable network before the first scan on a fresh install. Pass: a calm fixed sentence, no crash.
- [ ] **Result URIs.** Confirm the scan results were readable by the app (no "could not be saved" sentence).
- [ ] **ML Kit consent.** In a note with ink open the handwriting recognition prompt. Pass: the model-download consent prompt appears once; declining leaves ink working with no recognition; accepting downloads the English model (about 20 MB) and the device records `savesphere.ink:handwritingModelConsent`.
- [ ] **Recognition.** Write five handwritten words, wait, and search for them. Pass: the words are found on the phone, offline after the model download too, and the passage is the `ink` kind with provenance. Send back: words written, words found, and the figure on the part-A stroke set if you run it (the ML Kit corpus row is set from this).

**Result: OWED.**

### A6. Galaxy S25 Ultra, the canvas with cards (OWED-S25-TAB-INK)

Sources: Milestones 992 to 994.

- [ ] Create a canvas on the web, add a text element, a shape, an ink stroke, an image and two item cards, then open it on the phone. Pass: it renders at the right place; the wet layer draws in canvas space after the camera is panned and zoomed; tapping a card opens its item; a deleted item's card shows "Item deleted".
- [ ] Edit offline (move an element, add text, ink), reconnect and compare with the desktop. Pass: no loss and no duplicate.

**Result: OWED.**

### A7. Galaxy S25 Ultra, canvas at 50 fps (OWED-CANVAS-FPS)

Sources: Milestones 966, 995. The 5,000-element scene and the 10,000-element scene.

- [ ] **Build a large canvas.** On the desktop, build a canvas of about 5,000 elements (select all, duplicate and paste repeatedly: a paste is limited to 300 elements per transaction, and the hard cap is 10,000), let it sync, and open it on the phone. If a scene of that size cannot be made in the app, record that and use the spike's S25 steps in [canvas/RESULTS.md](spikes/ss4/canvas/RESULTS.md) (the benchmark page opened in Chrome on the device) for the figure.
- [ ] **Measure.** Pan, zoom, fling and drag 50 selected elements for 30 seconds each, with `adb shell dumpsys gfxinfo <package> framestats` (or the Android GPU profile) running. Pass: **at least 50 fps** panning, zooming and flinging, and dragging 50 selected elements stays smooth. Send back: the element count, the frame rate per scenario and the dropped-frame percentage.

**Result: OWED.**

### T1. Galaxy Tab with S Pen (OWED-S25-TAB-INK)

Sources: Milestones 971, 979, 981, 992, 994. Install the same build.

- [ ] **Large-screen layout.** Open the SaveSphere list, a note, a PDF and a canvas in portrait and landscape and in split screen. Pass: layouts use the width, nothing overlaps the toolbar or the ink palette, and the PDF outline panel and tool panel are reachable.
- [ ] **The same ink and PDF checks as A2 and A4** (wet to dry, palm rejection, S Pen button as eraser, the 30-stroke handoff, an annotated PDF page). Pass: as A2 and A4.
- [ ] **Canvas performance.** The A7 run on the Tab. Pass: at least 50 fps. Send back: the frame rate and device model.
- [ ] **Scanner and ML Kit** only if the Tab has a camera and Play services; otherwise record "not applicable".

**Result: OWED.**

### W1. Windows pen device, desktop-app ink (OWED-WINDOWS-PEN)

Sources: Milestones 963, 970, 973. Windows 11 with a pen, display scaling at 125 or 150 percent. Packaged build preferred; `npm run electron:dev` is acceptable for ink.

- [ ] **The pointer data.** From the repository root run `docs\delivery\spikes\ss4\ink\electron\run-pen-latency.cmd`, draw 20 strokes with the pen tip and press **Save result JSON**. Repeat with the barrel button held, with the eraser end (expect `buttons` bit 32 and `button` 5), and while tilting and twisting the pen. Also run `--query "draw=immediate"`, `--query "draw=immediate&dense=redraw"` and `--query "ink=1"` (the last tries `navigator.ink`). Pass: pressure varies with force, tilt and twist ranges move, the eraser end is identified, and `navigator.ink` is reported present or absent. Send back: event to drawDone p50 and p95 in milliseconds, coalesced and predicted counts per move, and whether `navigator.ink` was present.
- [ ] **In the app.** In the desktop app add an ink block to a note and write: pressure changes the line width, the eraser end erases whole strokes, the barrel button is the eraser tool, a resting palm leaves no mark when a pen is in range, and a mouse draws nothing unless "Draw with finger or mouse" is on. Pass: each stated.
- [ ] **Windows ink recognition on the desktop.** Write a handwritten sentence, wait, and search for a word of it. Pass: found. (The `recognizeInk` path through `windows-sys`; if the Windows handwriting language feature is missing the app shows the fixed sentence.) Send back: words written and found.

**Result: OWED.**

### W2. Windows pen device, Hub web ink in a browser (OWED-WINDOWS-PEN)

- [ ] Open the Hub web app in Edge and in Chrome with the same pen and repeat the in-app ink checks on a note. Pass: the same behaviour, plus: scrolling the page with a finger does not ink, and the pen draws on the `desynchronized` canvas with no visible lag.

**Result: OWED.**

### W3. Windows pen device, PDF annotation (OWED-WINDOWS-PEN, OWED-PDF-VIEWERS)

- [ ] On the Hub web app open a PDF and annotate with text markup, a comment, a text box and the pen at 125 and 150 percent scaling, then use the eraser end and the lasso. Pass: ink lines up with the page at both scalings and on a rotated page. (The desktop app views a PDF without annotating by design; annotate in the Hub web app.)
- [ ] Press **Export annotated copy** and open the copy in V1.

**Result: OWED.**

### W4. Windows pen device, the canvas (OWED-WINDOWS-PEN)

- [ ] In the desktop app and Hub web open a canvas: draw ink, drag shapes, add a card and an image. Pass: the pen works at every zoom, selection handles and snapping guides behave, and the canvas edit made in the app appears in the browser.
- [ ] Run the display-paced benchmark in F1.

**Result: OWED.**

### F1. Display-paced 60 fps on the owner's desktop (OWED-CANVAS-FPS)

Source: Milestones 966, 995. The Milestone 995 numbers are uncapped main-thread work measured over Remote Desktop. Run locally on a physical display, not over Remote Desktop.

- [ ] From the repository root run `npm run build:packages`, then `node scripts/canvas-bench.mjs --run --no-uncapped --runs 3` (the real `CanvasView`, headed Chromium on the GPU path, vsync and the frame limit **on**, so the intervals are display-paced). Pass: **at least 60 fps** on pan, zoom, fling and `drag-50-selected` at 5,000 elements and the gates of the run report pass. Send back: the fps per scenario, the GPU line the run prints and the refresh rate of the display.
- [ ] Repeat with `--throttle 4` and with `--elements 10000` (informational: record words). Optionally run the spike's Electron harness, `../../../../../node_modules/electron/dist/electron.exe electron/bench-main.cjs --runs 3` from `docs/delivery/spikes/ss4/canvas/`, to see the same scenes in Electron.

**Result: OWED.**

### I1. Real OS input methods in a canvas text element (OWED-CANVAS-FPS)

Source: Milestone 995 (the CDP-driven test passes; a real IME is owed). Create a canvas with a text element and edit it while a second device types into the same element.

- [ ] **Microsoft Pinyin.** Compose a phrase with a candidate window, commit one candidate and cancel another. Pass: the composition shows, the commit lands once, a remote insert at the composing caret does not duplicate or break the composition.
- [ ] **Japanese IME.** The same with a conversion (hiragana to kanji) and an inline prediction.
- [ ] **Samsung Keyboard** on the S25 Ultra and the Tab, including predictive text and swipe typing.
- [ ] **Gboard** the same.
- Pass for each: no duplicated, dropped or reordered characters; the remote edit appears after `compositionend`. Send back: pass or fail per IME and the failing case in words.

**Result: OWED.**

### V1. Three PDF viewers on an annotated copy (OWED-PDF-VIEWERS)

Source: Milestone 980 and the spike's owner files. Make the files from a PDF you own: annotate it in the Hub web viewer with a highlight with a comment, an underline, a strike-out, an ink stroke, a sticky note and a text box, then press **Export annotated copy** twice, once plain and once with **Flatten**. Open the produced items from the Hub. The spike's reference set is `docs/delivery/spikes/ss4/pdf/out/owner/` (regenerate with `node make-owner-files.mjs` there).

For each of **Adobe Acrobat Reader**, **Microsoft Edge** and **Samsung Notes** (on the S25 Ultra):

- [ ] **Annotated (incremental) copy.** Pass: the six annotations are visible in the same places (yellow highlight with a popup, blue underline, red strike-through, the ink stroke, the note icon, the text box with wrapped text), on the `/Rotate 90` page as well; in Acrobat the Comments pane lists them by author `DUDE` and they can be selected and edited.
- [ ] **Flattened copy.** Pass: it looks the same with an empty Comments pane.
- [ ] **The original item** looks unmarked and its SHA-256 (shown in the item's attachment detail) is unchanged.
- [ ] **Encrypted refusal.** Try the export on a password-protected PDF. Pass: the Hub refuses with the sentence that says to remove the password first and creates no item.
- Send back: per viewer and per copy, pass or fail and, on a fail, which annotation type is wrong. No file contents.

**Result: OWED.**

### S1. The owner's real Samsung Notes export (OWED-SAMSUNG-EXPORT)

Sources: Milestones 964, 987. Export one or more handwritten Samsung Notes pages as PDF (Samsung Notes > the note > Save as file > PDF), copy the files to the repository machine, and run from the repository root with `npm install` done so `@napi-rs/canvas` resolves:

```
node scripts/samsung-render-check.mjs "<path to one or more exports>" --pages
```

(`--no-render` skips drawing; `--canvas-root <dir>` names where the canvas package lives.) The output is **counts only** as JSON: no text, no coordinates, no file name (files are numbered).

- [ ] **Counts.** Pass: `totals.strokePages` is above zero on a handwritten export; `penPaths` equals `paired + skeleton + stroke paths` for each page; `blankPages` matches the pages you know are empty; `recoveryRefused` is 0. If `paintItems` is 0 and `imageOps` is above 0 on a handwritten page, that export keeps its ink as a raster: recovery does not apply and the page is read as an image (record it, it is not a failure). Send back: the JSON totals only.
- [ ] **Import and recognition.** Import the file through Import > Samsung Notes (PDF). Pass: after the Hub has run, each handwritten page leaves "awaiting text recognition" in exactly one of three states (recognized, recognized with low confidence, "not recognizable" with its reason), and searching for a word you wrote finds the page. Send back: items and pages per state, and found or not found.
- [ ] **Known unhandled cases** (recorded, not defects): pen colours are not separated, highlighters read as ink, white-fill erasures remove nothing, clipped pages are not clipped, a page that mixes a text layer and ink only has ink recovered when it has fewer than 3 text characters.

**Result: OWED.**

### H1. The Hub service-account proof of the Windows ink recognizer (OWED-SERVICE-ACCOUNT)

Sources: Milestones 964, 984. **Ink recognition on a Windows Hub is not claimed until this passes.** The owner's elevated run of 2026-12-10 passed 7 of 7 as `LOCAL SERVICE` in Session 0; the virtual service account (`NT SERVICE\DudeDevToolsHub`'s account type) was not reached because of a harness defect since fixed. Run **elevated** (Run as administrator) from the repository root; the helper `docs\delivery\spikes\ss4\recognition\build\recognizer-spike.exe` must exist (build it with `build.ps1` in that folder), and if the corpus was cleaned run `node corpus\generate.mjs` there first.

- [ ] **The service context.**

  ```
  powershell -NoProfile -ExecutionPolicy Bypass -File "docs\delivery\spikes\ss4\recognition\run-as-service.ps1" -Contexts service
  ```

  The script stages the helper and four samples under `%ProgramData%`, runs the probe in a temporary Windows service with its own virtual service account and deletes the service and the staging folder in a `finally` block. It does not touch the installed Hub service. Pass: `context.json` shows session 0, `userInteractive` false and the expected account, and `summary.json` has `ok: true` for all 7 commands with OCR text near the reference. Likely failures, in order: the English OCR pack or the handwriting recognizers not visible to a service profile (`engine-unavailable` or `no-ink-recognizers`) and the staging folder ACL. Send back: `results\svc-overall.json` and the `summary.json` of the service context.
- [ ] **The installed Hub.** With the packaged Hub running as its service, write ink on a note from a Hub web client with the Windows handwriting language feature installed, then open Settings > SaveSphere > Recognition. Pass: the ink engine reads "ready" for the Windows recognizer, a handwritten note gets its `ink` passages from the Hub's fallback job, and with the feature missing the engine reads "unavailable" and Tesseract is used. Send back: engine states in words and passages created.

**Result: OWED.**

### H2. The Docker image, the packaged Hub and OCR at the 512 MB class (OWED-DOCKER-SEA-OCR)

Sources: Milestones 964, 985, 986. The release artifacts were not rebuilt in the milestones; the Dockerfile fix of Milestone 996 is proven only by the manifest check.

- [ ] **Docker image.** From the repository root run `docker build -f apps/hub/Dockerfile -t dude-devtools-hub .`, then `docker run -d --name dude-devtools-hub -p 127.0.0.1:47600:47600 -v dude-devtools-hub:/data dude-devtools-hub`. Pass: the build succeeds (the canvas package manifest line is present) and the container starts. Send back: build success and the image size.
- [ ] **OCR in the container.** Provision the container Hub, upload a photographed page image and a scanned PDF as items, and wait for the recognition jobs. Pass: the image and each page gain `ocr` passages, a search finds a word from them, no job reports out of memory, and the engine status reads Tesseract ready. Send back: passages created, jobs failed, the container's peak memory if you read `docker stats`.
- [ ] **Packaged Hub on Windows.** Run `npm run hub:stage` and `npm run hub:sea` (or the installer build), start the SEA executable and repeat the OCR check, including the staged `pdf-canvas` side folder for a PDF page without a text layer. Pass: the same, and `npm run check:hub-capabilities` stays green. Send back: pass or fail, and whether page rendering worked.
- [ ] **Hostile image.** Upload a 9,000 by 9,000 pixel PNG. Pass: refused by the header check as `too large`, no memory spike beyond the 512 MB class.

**Result: OWED.**

### H3. The elevated hub-integration spec (OWED-HUB-INTEGRATION)

Sources: Milestones 971 to 995 (it was excluded from every gate because the Hub CLI `tls proxy-pin add` needs an Administrator terminal). In an **Administrator** terminal from the repository root:

```
npx vitest run --config vitest.electron.config.mts apps/device-agent/src/hub/hub-integration.spec.ts
```

- [ ] Pass: the spec passes against the document-kind routes and the replica feed. Send back: the test count and pass or fail, and on a fail the failing test's title.

**Result: OWED.**

### B1. Hard navigation of the production build (OWED-BROWSER-NAV)

Sources: Milestones 977, 994, 996 and the project's verification rule. After `npm run build` serve `dist` and, separately, run `npm run build:hub-web` for the Hub web build.

- [ ] **Direct routes.** In a browser type, without going through the app, the production build's `/savesphere`, `/savesphere/<canvas item id>/canvas`, `/savesphere/<note id>` and `/savesphere/<file item id>/pdf/<attachment id>`, and reload each. Pass: each renders (a fresh load needs no router state), the lazy canvas, PDF and ink chunks load on demand, and the network panel shows the pdf.js worker and the canvas engine fetched only on those routes.
- [ ] **No eager heavy code.** Open `/app` and `/savesphere` and read the network panel. Pass: no pdf.js, canvas engine, Yjs, Tiptap or ink chunk loads before a note, canvas or PDF is opened.
- [ ] **Budgets.** `npm run build` and `npm run build:hub-web` run their `postbuild` (the cache budget, the SaveSphere bundle budgets and the prerender check). Pass: both exit 0; the initial total is at or under 1.39 MB with no budget warning (the warning budget is 1.4 MB, so 10 kB of headroom remains). Send back: the initial totals of both builds and the prefetch total of 800 kB.
- [ ] **Offline.** After one visit, go offline and open a note and the canvas route. Pass: they load from the cache.

**Result: OWED.**

## Owed items collected from the milestone entries

Nothing is dropped: each owed item of each [plan entry](PHASE32SS4_PLAN.md#deviations-and-implementation-notes) is listed with its source and the step that carries it.

| Source | Owed item | Carried by |
|---|---|---|
| 963, 971, 975, 979, 992, 994 | The `androidx.ink` wet layer over the WebView (no flash, no doubling, the 33 ms handoff, a real S Pen hover and button, palm rejection, the picture overlay's stroke width, a pen hover arming an image overlay, a wet layer on a PDF page and a panned canvas), the Maestro ink, PDF and canvas flows | A2, A4, A6, T1 |
| 970, 973 | A real Windows pen (pressure, tilt, the eraser end, barrel button, `navigator.ink`), the Windows recognizer on the desktop | W1, W2 |
| 966, 991, 995 | Display-paced 60 fps, the S25 Ultra and Tab at 50 fps, real OS IMEs in a canvas text element, a multi-touch pinch with real fingers | F1, A7, T1, I1 |
| 965, 977, 978, 979, 980 | The pdf.js viewer in the locked WebView on a device, a 200-page file, annotated copies in Acrobat, Edge and Samsung Notes, an export of the owner's real PDFs | A1, A4, V1, W3 |
| 965, 973, 981 | The Play services scanner (both destinations, the first-scan download, the result URIs), the ML Kit model consent and its recognition figures | A5 |
| 979, 981, 994, 996 | The merged release manifest, the Gradle suites for the PDF and scanner modules, the CSP and lockdown of the three bundles on a device | A0, A1 |
| 964, 984 | The Windows ink recognizer under the Hub service account | H1 |
| 964, 985, 986, 996 | The Docker image and the packaged Hub OCR at the 512 MB class | H2 |
| 964, 987 | The owner's real Samsung Notes exports | S1 |
| 967 to 996 | The elevated `hub-integration` spec | H3 |
| 977, 994, 996 | A browser pass of the production build's direct routes and the Hub web budget | B1 |
| 970, 977, 978, 991, 993 | A visual pass of the new screens in every theme and contrast mode, the keyboard path and a screen reader on the PDF toolbar, the canvas and the cards (the contrast matrix ran; nothing was looked at) | B1 (record words) |
| 972, 973 | The `image-links-upgraded` and `handwriting-model-consent` audit events are not recorded (no client-to-Hub audit path for SaveSphere UI actions); the Android palette "Convert to text" entry is not built | Recorded as deferred in the plan; not gating |
| 996 | A replica attachment attach has no idempotency key, so a scan page whose answer was lost and which the phone sends again can become a second attachment (the blob is stored once) | Recorded as a known gap; not gating |

## Results

Fill one row per pass in the commit that runs it. The result cells are blank: no pass has been run.

| Pass | Gates closure | Status | Date | Machine and versions | Evidence (counts and words only) | Notes |
|---|---|---|---|---|---|---|
| A0 Android build, Gradle suites, merged manifest (OWED-MERGED-MANIFEST) | Yes | OWED | | | | |
| A1 WebView bundles on a device (OWED-WEBVIEW-CSP-DEVICE) | Yes | OWED | | | | |
| A2 S25 Ultra ink (OWED-S25-TAB-INK) | Yes | OWED | | | | |
| A3 S25 Ultra convert to text and search (OWED-S25-TAB-INK) | Yes | OWED | | | | |
| A4 S25 Ultra PDF annotation (OWED-PDF-VIEWERS) | Yes | OWED | | | | |
| A5 S25 Ultra scanner and ML Kit (OWED-SCANNER-DEVICE, OWED-MLKIT-INK) | Yes | OWED | | | | |
| A6 S25 Ultra canvas with cards | Yes | OWED | | | | |
| A7 S25 Ultra canvas 50 fps (OWED-CANVAS-FPS) | Yes | OWED | | | | |
| T1 Galaxy Tab with S Pen (OWED-S25-TAB-INK) | Yes | OWED | | | | |
| W1 Windows pen, desktop ink (OWED-WINDOWS-PEN) | Yes | OWED | | | | |
| W2 Windows pen, Hub web ink | Yes | OWED | | | | |
| W3 Windows pen, PDF annotation | Yes | OWED | | | | |
| W4 Windows pen, canvas | Yes | OWED | | | | |
| F1 Display-paced 60 fps (OWED-CANVAS-FPS) | Yes | OWED | | | | |
| I1 Real IMEs (OWED-CANVAS-FPS) | Yes | OWED | | | | |
| V1 Acrobat, Edge, Samsung Notes (OWED-PDF-VIEWERS) | Yes | OWED | | | | |
| S1 Real Samsung Notes export (OWED-SAMSUNG-EXPORT) | Yes | OWED | | | | |
| H1 Hub service-account proof (OWED-SERVICE-ACCOUNT) | Yes | OWED | | | | |
| H2 Docker image and packaged-Hub OCR (OWED-DOCKER-SEA-OCR) | Yes | OWED | | | | |
| H3 Elevated hub-integration spec (OWED-HUB-INTEGRATION) | Yes | OWED | | | | |
| B1 Hard navigation and budgets (OWED-BROWSER-NAV) | Yes | OWED | | | | |
| Final consolidated automated gate | Yes | Recorded in the [plan's final gate record](PHASE32SS4_PLAN.md#phase-32-ss4-final-gate-record) | | | | |

### Sign-off

| Device or run | Owner | Date | Status |
|---|---|---|---|
| Galaxy S25 Ultra (A0 to A7) | | | OWED |
| Galaxy Tab with S Pen (T1) | | | OWED |
| Windows pen device (W1 to W4, F1, I1) | | | OWED |
| Real Samsung Notes export (S1) | | | OWED |
| Hub service account, Docker and elevated spec (H1 to H3) | | | OWED |
| PDF viewers and browser navigation (V1, B1) | | | OWED |
| **Phase 32-SS4 closed** | | | OWED |

**Closing rule.** Per [PD-237](PHASE32SS4_PLAN.md#pd-237--closure-an-automated-gate-three-physical-device-passes-and-the-samsung-run), Phase 32-SS4 closes when every pass above passes, with the same counts-and-words discipline; the build is complete and gated today. A Fail is a defect against 32-SS4 and is fixed and rerun. A pass the owner decides not to run needs a dated decision that names it. Results are recorded in the commit that runs them. These passes do not gate starting 32-SS5, but the phase is not declared closed while any row is OWED.

## Commands

Use Node 24 and npm 11.19; run from the repository root.

| Purpose | Command |
|---|---|
| Full regressions | `npm test`, `npm run lint`, `npm run test:electron`, `npm run test:high-consequence`, `npm run check:generated`, `npm run check:dockerfiles`, `npm run check:portable`, `npm run check:mobile`, `npm run check:inventory`, `npm run check:hosts` |
| Hub (includes the replay matrices, the vault-leak suites, the as-built audit and the recognition suites) | `npm run test:hub` |
| The as-built audit alone | `npx vitest run --config vitest.hub.config.mts apps/hub/src/savesphere/savesphere-ss4-asbuilt-audit.spec.ts` |
| Packages (the ink, PDF, canvas, doc and editor suites) | `npm run test:packages` |
| Electron host and bundle-budget spec | `npm run test:electron` |
| Android | `npm run test:mobile`, `npm run check:mobile`, `node --test tests/mobile-native-privacy.test.mjs`, the Gradle JVM tests in A0, `maestro test apps/mobile/.maestro/live/savesphere-ink.yaml` and `savesphere-pdf.yaml`, `savesphere-scan.yaml`, `savesphere-canvas.yaml` (use `maestro.bat` on Windows) |
| WebView bundles | `npm run check:webview`, `npm run check:pdf-webview`, `npm run check:canvas-webview` |
| Canvas benchmark and IME case | `node scripts/canvas-bench.mjs --run`, `node scripts/canvas-ime.mjs` |
| Samsung render check (counts only) | `node scripts/samsung-render-check.mjs "<export.pdf>" --pages` |
| Production build and budgets | `npm run build`, `npm run build:hub-web` (the `postbuild` runs the cache budget, `scripts/check-savesphere-bundle-budgets.mjs` and the prerender check) |
| Compiled Hub | `npm run hub:compile`, `npm run check:hub-capabilities` |
| Data-scope inventory | `node scripts/data-scope-inventory.mjs --check` |
