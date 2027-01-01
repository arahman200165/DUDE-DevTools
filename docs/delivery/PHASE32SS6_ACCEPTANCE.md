# Phase 32-SS6 implementation and acceptance evidence

**Status: Half 1 (sharing) is built, Milestones 1048 to 1085, but the Milestone 1085 sharing gate is NOT passed.** It needs the owner's OWED-SHARE-OUTSIDE pass, which has not been run and cannot be waived ([PD-294](PHASE32SS6_PLAN.md#pd-294--closure-and-release)). Half 2 (wrap-up, Milestones 1086 to 1118) is not built. SaveSphere is not declared released.

**Not yet run:** a real guest, a real Google account, an outside network, a real Cloudflare Tunnel or public-mode Hub for sharing, a physical Android device or emulator, and the desktop sharing screens in Electron against a real Hub. The only run against a real compiled Hub in a browser is the Milestone 1084 drill, with a fake Google provider on one machine.

The decisions are [PD-268 to PD-295](PHASE32SS6_PLAN.md#decisions), the per-milestone record is [Deviations and implementation notes](PHASE32SS6_PLAN.md#deviations-and-implementation-notes), and the owner's setup steps are in [Turning sharing on](../savesphere/SHARING_SETUP.md). Milestone 1115 adds the grouped owner sessions for the whole phase.

## Implemented scope

| Milestones | Implementation |
|---|---|
| 1048 | Decisions PD-268 to PD-295; program documents amended |
| 1049 to 1053 | Five spikes: all go, four with plan changes, no fallback |
| 1054 to 1060 | Track A: permission rules, storage, guest invitations and Google sign-in, one grant resolver and guest read model, query targets and "Private item", document state safe for guests, search, files, export and history, owner routes, isolation gate |
| 1061 to 1067 | Track B: public links, photo metadata removal, the guest app (`/shared`) and its readers, the public page (`/s/`), guest tools mode, gate |
| 1068 to 1077 | Track C: guest document socket and editors, guest writes and task work, presence, comments on items, text, PDF, ink and canvas, guest provenance and AI policy, security gate |
| 1078 to 1085 | Track D: share dialog, Sharing screen, marks and filing warnings, activity, bell, digest and invite email, desktop and Android replicas, sharing and comments, Android owner sign-in, exit suites, gate fixes |

## Automated exit gate evidence

Counts are the plan's records, not figures re-measured for this document. The gate list is in [PD-268](PHASE32SS6_PLAN.md#pd-268--sequencing-spikes-and-gates).

| Gate | Result | Record |
|---|---|---|
| Track A (1060) | `test:hub` 7,063 passed, 15 skipped; `test:packages` 8,604; web 11,558; lint, inventories, generated, Dockerfiles, mobile, high-consequence, `hub:compile` and the production build passed. `test:electron` 3,247 passed, 1 failed (elevated terminal). A security review found four defects, all fixed | [1060](PHASE32SS6_PLAN.md#milestone-1060---isolation-gate) |
| Track B (1067) | `test:packages` 8,607; web 11,602; `test:hub` 7,130 passed, 1 timing failure that passed alone; `test:electron` 3,247 passed, the same elevated failure; the rest passed. Review: no read beyond a link, three lesser findings fixed | [1067](PHASE32SS6_PLAN.md#milestone-1067---track-b-gate) |
| Track C (1077) | `test:packages` 8,614; web 11,634; `test:hub` 7,234 passed in three shards, one stale-build failure that passed after a rebuild; `test:electron` 3,246 passed, the same elevated failure; the rest passed. Review findings fixed | [1077](PHASE32SS6_PLAN.md#milestone-1077---track-c-gate) |
| Exit suites (1084) | Hub browser runs: 386 passed, 2 failed, 10 not run, both failures needing elevation. The new sharing drill `e2e/hub/80-sharing.spec.ts` passed 8 of 8. Four defects fixed | [1084](PHASE32SS6_PLAN.md#milestone-1084) |
| Track D (1085) | Fixes from the gate run (widening access through sharing now needs the password, Android link copies marked sensitive, a phone allowlist entry removed, stale specs). Final run: `test:packages` 8,620 passed; `test:hub` 7,257 passed, 15 skipped; web 11,673 passed; `test:electron` 3,305 passed, 4 skipped, 1 failed (needs an elevated terminal); the sharing browser drill 8 of 8. **The gate is not passed: OWED-SHARE-OUTSIDE is open** | [1085](PHASE32SS6_PLAN.md#milestone-1085---sharing-gate) |

### What the automated evidence covers

| Requirement | Evidence | Still owed |
|---|---|---|
| Guests reach no vault, admin, device, sync, tools state, AI settings or owner realtime | Two-way route enumeration, the planted-secret leak suite, the vault-leak specs, three security reviews | O1 |
| Expiry, revocation and pause take effect | Revocation-timing and exit specs; the drill (removal closes the open editor within 5 s; a link stops at its expiry) | O1 |
| Guest and public pages are clean under their CSP | The drill, in headless Chromium | O1, B1 |
| Audit coverage | Route-gating and audit specs | None beyond O1 |
| Google sign-in | A fake identity provider | G1 to G4 |
| Android sharing, comments and owner sign-in | Unit and host specs, module JVM tests | A1 to A4 |
| Desktop sharing and comments | Unit and host specs | D1 |

## OWED items

Every owed item stays **OWED** until its script below is run and recorded. O1 cannot be waived. The others are passed, or waived by a dated [PD-140 entry](PHASE32SS_PLAN.md#dated-scope-entries-pd-140) stating the consequence ([PD-293](PHASE32SS6_PLAN.md#pd-293--the-owners-passes)). Owed passes of 32-SS1 to 32-SS5 remain in their own acceptance documents.

| Script | Id | Pass |
|---|---|---|
| O1 | OWED-SHARE-OUTSIDE | A real guest and a public link from an outside network |
| E1 | none | The elevated device-agent `hub-integration` spec |
| E2 | none | `e2e/hub` `50-backup-transfer` and `70-platform` from an elevated terminal |
| A1 | OWED-ANDROID-BIOMETRIC-KEY | Biometric owner sign-in on a real phone |
| A2 | OWED-ANDROID-BIOMETRIC-REENROLL, OWED-ANDROID-BIOMETRIC-WEAK | Changed and weak biometrics |
| A3 | none | The replica upgrade from schema 7 to 8 on a device |
| A4 | none | The Android sharing, comments and marks screens |
| D1 | none | Desktop sharing, comments and the replica upgrade from 6 to 7 |
| G1 | OWED-GOOGLE-GUEST-TESTING | A guest sign-in while the client is still in Testing |
| G2 | OWED-GOOGLE-GUEST-PUBLISHED | A guest sign-in on the published client |
| G3 | OWED-GOOGLE-OWNER-PUBLISHED | Gmail re-consent after publishing |
| G4 | OWED-GOOGLE-INVITE-SEND | A real invite email |
| B1 | none | Browser, theme and screen reader passes |

## Guided owner script

Record counts, words, versions and timings only. Never record a title, note text, comment text, an email address, a link, a token or a password. A Fail is a defect to fix and rerun.

**Common setup.** A Hub built from a tree that includes Milestone 1085, set up with [Turning sharing on](../savesphere/SHARING_SETUP.md). Use throwaway items.

Run G1 first if you want it: it needs the client before step 10 of the setup.

### O1. A guest and a public link from outside (OWED-SHARE-OUTSIDE, cannot be waived)

The guest is a second Google account on a device that is **not** on your network (cellular data is enough).

- [ ] Share a notebook with the **Editor** preset. Include one note that links to another note you do not include. Create the invite. Expect your password to be asked for unless you typed it in the last 5 minutes.
- [ ] On the outside device, open the link and sign in with the invited account. Expect the shared items only, and the unshared link to read "Private item".
- [ ] The guest edits a note while you have it open. Expect both sides to see each other's text and you to see the guest in "who is here".
- [ ] The guest comments; you reply. Expect both to see both, and the guest's activity on your Sharing screen and bell.
- [ ] **Remove guest.** Expect their open editor to close within a few seconds and a reload to show nothing shared.
- [ ] Create a public link to one note with a password. On the outside device, expect a password prompt, the note, no comments or history, and nothing else.
- [ ] Create a second public link with the shortest expiry (1 day). Open it, wait past the expiry, reload. Expect "This link is not available".
- [ ] Revoke the first link and reload. Expect "This link is not available".
- [ ] Send back: ingress used (tunnel or direct), browsers, pass or fail per line, seconds from removal to closure.

**Result: OWED.**

### E1. Elevated device-agent spec

- [ ] In an Administrator terminal at the repository root: `npx vitest run --config vitest.electron.config.mts apps/device-agent/src/hub/hub-integration.spec.ts`. Expect every test to pass, including the reverse-proxy pin step.

Passed 2026-12-30: 3 of 3, Windows 11, repository at Milestone 1085.

**Result: PASSED.**

### E2. Elevated Hub browser suites

- [ ] In an Administrator terminal: `npm run build:hub-web`, `npm run hub:compile`, then `npm run test:e2e:hub -- 50-backup-transfer 70-platform`. Expect all steps to pass. Two things on the machine stop it: an installed Hub service that is running (restore refuses; stop it first with `dude-devtools-hub service stop`), and less than 5% of the drive free (the upload steps of `70-platform` are refused). On 2026-12-30 `50-backup-transfer` passed 6 of 6 with the installed service stopped; `70-platform` passed steps 1 and 2 and stopped at step 3 for the second reason.

**Result: OWED.**

### A1. Phone owner sign-in (OWED-ANDROID-BIOMETRIC-KEY)

- [ ] On a paired phone: Settings > **Owner sign-in**, type the password. Then use Sharing after closing the app and after a reboot. Expect a biometric prompt and no password.
- [ ] Try it against both a pinned (LAN) Hub and a public-certificate Hub.
- [ ] On the Hub web under Devices, revoke the phone's sign-in. Expect the phone to ask for the password.
- [ ] From `apps/mobile/android`, run the module JVM tests for `dude-devtools-hub` and `dude-devtools-secure-screen`; after `npm run mobile:prebuild` and a release build, run `node --test tests/mobile-native-privacy.test.mjs` with `DUDE_REQUIRE_MERGED_RELEASE_MANIFEST=1`. Expect `USE_BIOMETRIC` in the permission set.

**Result: OWED.**

### A2. Changed and weak biometrics (OWED-ANDROID-BIOMETRIC-REENROLL, OWED-ANDROID-BIOMETRIC-WEAK)

- [ ] Add a fingerprint; then remove all; then remove the screen lock. Expect the password to be asked each time, with no crash.
- [ ] On a phone with face unlock only, expect a clear refusal and nothing stored.

**Result: OWED.**

### A3. Android replica upgrade

- [ ] Install a build from before Milestone 1080, sync, make an edit offline, then install the current build over it. Expect the app to open, the edit to push, comments and pins to arrive after one sync, and nothing lost.

**Result: OWED.**

### A4. Android sharing screens

- [ ] From the Share screen of an item and of a notebook: create a share, invite, share the link, create a public link, revoke both.
- [ ] On the Sharing screen: pause, resume, sign a guest out, remove a guest.
- [ ] Unlock with biometrics only (no password in the last 5 minutes), then resume sharing and save a wider share. Expect the password to be asked, the form kept and the change made after it; pausing and removing ask nothing.
- [ ] Comment offline, then sync; the comment appears on the web.
- [ ] Repeat one screen with TalkBack and at font scale 1.5. Expect every control named and nothing clipped.

**Result: OWED.**

### D1. Desktop sharing and comments

- [ ] Upgrade an installed desktop that has a replica. Expect it to open and sync.
- [ ] Sign in as owner under Settings > Environment & Hub, then create a share, a public link and pause and resume. Expect the invite link to be shown.
- [ ] More than 5 minutes after the last password entry, widen a share and resume sharing. Expect the password prompt, then the change; narrowing, stopping and pausing ask nothing.
- [ ] Comment offline, reconnect and sync; the comment appears on the web.

**Result: OWED.**

### G1 to G4. Real Google

- [ ] **G1 (OWED-GOOGLE-GUEST-TESTING).** With the client in Testing and Gmail scopes linked, a guest account that is not a test user signs in. Record success or the refusal.
- [ ] **G2 (OWED-GOOGLE-GUEST-PUBLISHED).** With the client In production, a guest signs in. Expect no unverified-app screen. Record a personal and, if you can, a Workspace account.
- [ ] **G3 (OWED-GOOGLE-OWNER-PUBLISHED).** Link Gmail again through the unverified-app screen; it still works on day 8.
- [ ] **G4 (OWED-GOOGLE-INVITE-SEND).** Email an invite from Gmail, and from Microsoft 365 if you use it. Expect it to arrive outside spam and the link to redeem.

**Result: OWED.**

### B1. Browser, theme and screen reader passes

- [ ] In Chrome or Edge, Firefox and a phone browser: the share dialog, Sharing screen, guest pages, note, canvas and PDF editors (with pen and touch), comments, and the public page.
- [ ] Load `/shared`, `/s/` and `/savesphere/sharing` directly from the address bar.
- [ ] Dark, light and high-contrast themes; keyboard only; a screen reader on the share dialog, a guest note and a comment thread.
- [ ] A public link's JPEG, PNG and WebP photos (from a phone) show the right way up and carry no location; shared audio and video play.

**Result: OWED.**

## Agent-run passes (Milestone 1114)

Run 2027-01-01 under [PD-293](PHASE32SS6_PLAN.md#pd-293--the-owners-passes), with nothing built or tested on the owner's PC. Evidence is CI logs and job results, PageSpeed Insights and a browser on the public site. "Partial" means the pass stays **OWED**; only what is named was checked. The phase documents that define these ids were not edited.

**CI runs used** (all on `master`, workflow `CI`):

| Run | Commit | What it is evidence for |
|---|---|---|
| [53104544009](https://github.com/arahman200165/DUDE-DevTools/actions/runs/53104544009) | `b077fb6d` | Every job that ran passed. `mobile-build`, `mobile-native` (no Android change) and `sync-e2e` (manual only) were skipped |
| [53101346328](https://github.com/arahman200165/DUDE-DevTools/actions/runs/53101346328) | `385b966c` | `mobile-build` and all eight `mobile-native` shards passed (the run failed on `hub-e2e`, fixed by `b077fb6d`) |
| [53083434381](https://github.com/arahman200165/DUDE-DevTools/actions/runs/53083434381) | `f7057cd1` | Every job passed, Android included |

Figures from `53104544009`: Hub suite on Linux 7,301 passed, 49 skipped; Electron suite on Windows 3,388 passed, 16 skipped; Hub browser suites 402 passed; Pages build initial total 1,393.7 kB (ceiling 1,467.6 kB) and prefetched `app` group 1,458.2 kB (budget 1,600 kB), with no ink, PDF, canvas, formula, query, Yjs or Tiptap module in the entry closure.

### Passed

| Pass | Verdict | Evidence |
|---|---|---|
| 32-SS1 S17, first green CI runs of the new jobs | **Passed** | `53083434381`: `hub-s3`, `backup-scale`, `docker-smoke` with the platform step, `hub-e2e`, `hub-service`, and `mobile-native` on API 29 and 36 (shard 1 runs `--tunnel-edge`). `53104544009` repeats the non-Android jobs; `70-platform` passed 8 of 8 on Linux there |
| 32-SS4 H3 (OWED-HUB-INTEGRATION) and 32-SS5 H7, elevated `hub-integration` spec | **Passed** | `53104544009`, `package` job on `windows-latest`: 3 of 3, including the certificate pin rotation |
| 32-DX P3, PageSpeed re-run after Milestone 960 | **Passed** | PageSpeed Insights on `https://dudetools.top`, table below. Layout shift, the only earlier failure (0.82 mobile, 0.323 desktop), is now 0 to 0.01 |

| Page | Form | Performance / Accessibility / Best practices / SEO | FCP | LCP | TBT | CLS | Speed Index |
|---|---|---|---|---|---|---|---|
| `/` | Mobile | 100 / 100 / 100 / 100 | 0.9 s | 0.9 s | 70 ms | 0 | 1.0 s |
| `/` | Desktop | 100 / 100 / 100 / 100 | 0.2 s | 0.5 s | 40 ms | 0 | 0.4 s |
| `/tools/json/` | Mobile | 94 / 96 / 100 / 100 | 0.9 s | 3.2 s | 40 ms | 0.01 | 1.6 s |
| `/tools/json/` | Desktop | 100 / 100 / 100 / 100 | 0.2 s | 0.2 s | 0 ms | 0.002 | 0.6 s |

### Partial (still OWED)

| Pass | Checked | Not run, and why | Who can run it |
|---|---|---|---|
| 32-SS5 H5 (OWED-DOCKER-GLIBC-RECHECK) | `docker-smoke`: image builds, container turns healthy, vector search `ready` and the vector worker works in the image; `check:dockerfiles` passed | `--memory 512m`, an embedding, `base.en` transcription, the SEA start, `check:hub-capabilities`: no CI step | A new CI step, or the owner |
| 32-SS4 H2 (OWED-DOCKER-SEA-OCR) | Image builds and the container starts | Image size, OCR in the container, OCR in the packaged Hub, the hostile image: no CI step | A new CI step, or the owner |
| 32-SS1 S16, Docker parity | Step 1: the platform smoke passed; tunnel and power `unavailable`, vector `ready` | Step 2 (an uploaded blob and the backup surviving a restart) and step 3 (`network tunnel status`) are not in CI | A new CI step, or the owner |
| 32-SS1 S18, vector availability | Linux image: vector `ready`. `hub-service`: the installed Windows Hub loads `vec0.dll` and its vector worker works | The named command `check:hub-capabilities -- --require-vector` is not run by CI | The owner, or a new CI step |
| 32-SS4 A0 (OWED-MERGED-MANIFEST), 32-SS5 A1 step 1, SS6 A1 step 4 | `53101346328` `mobile-build`: the merged release manifest test ran with the require flag, and the `dude-devtools-hub` JVM tests passed | The ink, PDF, scanner, alarms and secure-screen Gradle suites and the WebView freshness checks: no CI step | A new CI step, or the owner |
| 32-SS4 B1 (OWED-BROWSER-NAV) | `/app` loads from the address bar on the public site; `/savesphere` and an item canvas path show the landing page, as Pages has no Hub; budgets passed in CI; `80-sharing` loads a note path directly on a Hub | Canvas and PDF routes with data, lazy-load network checks on a Hub, offline reload: needs a running Hub and build, not allowed on this PC | The owner |
| 32-SS5 B1, browser passes with data | Bundle budgets, as above | Every panel walk, themes, keyboard, screen reader, offline: needs a Hub with data and a person | The owner |
| 32-SS2 V10, production build and hard navigation | Budgets and the entry closure in CI; Pages shows the not-available behavior; a Hub note path loads directly in `80-sharing` | The Hub-web `/savesphere` hard load and the offline step | The owner |
| SS6 B1, browser and accessibility | `80-sharing` (Chromium, Linux) loads `/shared` and a public link directly | `/savesphere/sharing` direct load, Firefox, phone browser, themes, keyboard, screen reader, photo orientation, media playback. `/shared`, `/s/` and `/savesphere/sharing` on the public site show the landing page (no Hub) | The owner |
| SS6 E2, elevated `e2e/hub` 50 and 70 | On Linux, `50-backup-transfer` 6 of 6 and `70-platform` 8 of 8 | `70-platform` on elevated Windows: CI runs these suites on Linux only | The owner |

### Not run

| Pass | Reason | Who can run it |
|---|---|---|
| 32-SS5 H2 (OWED-ORT-TELEMETRY), the telemetry capture | No CI step runs the embedding in the image or captures traffic, and an image build and model download are not allowed on this PC. Until it passes, the Linux and Docker build is not described as "nothing leaves the host" | A new CI job (model run with `--network none`, and a capture), or the owner |
| 32-SS5 H1 (OWED-HUB-SERVICE-ACCOUNT-SIDECARS), 32-SS4 H1 (OWED-SERVICE-ACCOUNT) | Temporary elevated services and heavy model runs on the owner's PC | The owner |
| 32-SS5 H3 (OWED-REF-HOST-RETIME), M4; H4 (OWED-RECORDINGS-REAL); H6 (OWED-MODEL-LICENCE) | Needs the reference host, real recordings or a real corpus; the licence record is a decision | The owner |
| 32-SS5 G1 (OWED-GRAPH-DEVICE-FPS), 32-SS4 F1, I1 (OWED-CANVAS-FPS) | Needs a physical display and input method | The owner |
| `sync-e2e`, the two-desktop drills | Runs only when the workflow is started by hand, which changes GitHub state and was not asked for | The owner, or an agent the owner asks: `gh workflow run ci.yml --ref master` |
| SS6 O1, the link-expiry step | Needs the owner's Hub, link and outside device. The wait has now elapsed or is about to (link made 2026-12-31, 1 day) | The owner |
| 32-DX P7, WinGet catalog install | [PR #502751](https://github.com/microsoft/winget-pkgs/pull/502751) merged on 2027-01-01, so the step is unblocked; the install changes the owner's PC | The owner |
| 32-SS3 L8 | Needs a running container or Linux host with `yt-dlp` | The owner |
| Every other owed pass (devices, installed desktop, real Google, mail and AI accounts, real exports and third-party apps, outreach) | Needs hardware, accounts or data that only the owner has | The owner |

## Known limits

Recorded in the as-built notes; none is a gate failure by itself.

**What sharing discloses**
- A guest who views or downloads a file gets the original, metadata and location included. Public links strip only JPEG, PNG and WebP; PDF, audio and video are served as stored.
- Version history includes text deleted before sharing. Target IDs are disclosed, and they reveal when an item was created.
- With a tunnel, Cloudflare can read the traffic. The share screens say so.
- A comment quote keeps text later deleted; only the owner and history-capable guests still see it.

**Guests**
- Sign-in is Google only; guests get no notifications and have no link picker. A typed `[[Title]]` never resolves.
- Unsent edits are lost on reload, refusal or ended access.
- Limits: 25 guests, 200 shares, 200 live public links, and per-guest write, upload and storage quotas.
- Developer tools state belongs to the browser, not the guest, and stays after sign-out.
- Many addresses together can delay guest sign-in or use up a link's password attempts for 15 minutes.

**Owner surfaces**
- Presence does not show an owner on desktop or Android, and public visitors are neither shown nor told.
- No filing warning for AI auto-apply, mail and import filing, restoring from the trash, or a change that only makes an item match a shared view.
- Comments are not searched and not in exports (export work is Milestones 1086 and 1087).
- "Treat as mine" for one passage has no button. Export and import do not carry guest provenance.
- Desktop: marks are as fresh as the last sync; a very slow invite mail loses the link (revoke and invite again).
- Android: no invite-mail setup, preset or link editing, new anchored comments, or comments and marks on the canvas and PDF screens.
- The Hub cannot verify that a biometric was used.

**Open observations**
- Six desktop `sync-integration` failures seen once at the gate did not recur; the cause is unknown. A repeat is a defect to trace.
- A browser still running the previous service worker shows the owner app at `/shared` until it updates.

## Results

| Pass | Status | Date | Machine and versions | Evidence (counts and words only) |
|---|---|---|---|---|
| O1 OWED-SHARE-OUTSIDE (cannot be waived) | OWED (1-day link expiry only) | 2026-12-31 | Windows 11, Hub 2.0.1459, Cloudflare Tunnel, phone on mobile data, Google client in Testing | Invite and sign-in, shared notebook only, "Private item", co-editing and presence, comments and activity, guest removal (about 3 s), password link, revoke: all passed. The phone needed a private tab (service worker defect, fixed at 67e14fc5). The expiry step runs after 2027-01-01 |
| E1 Elevated `hub-integration` | PASSED | 2026-12-30 | Windows 11 | 3 of 3 |
| E2 Elevated `e2e/hub` 50 and 70 | OWED (`70-platform` only) | 2026-12-30 | Windows 11 | `50-backup-transfer` 6 of 6; `70-platform` stopped at step 3, too little free disk |
| A1 to A4 Android | OWED | | | |
| D1 Desktop | OWED | | | |
| G1 to G4 Google | OWED | | | |
| B1 Browser and accessibility | OWED | | | |
| **Milestone 1085 sharing gate passed** | NOT PASSED | | | |

## Commands

Run from the repository root.

| Purpose | Command |
|---|---|
| Regressions | `npm run lint`, `npm test`, `npm run test:hub`, `npm run test:electron`, `npm run test:packages`, `npm run test:high-consequence` |
| Android | `npm run test:mobile`, `npm run check:mobile` |
| Generated, inventory, images, names | `npm run check:generated`, `npm run check:inventory`, `npm run check:dockerfiles`, `npm run check:names` |
| Builds and budgets | `npm run build`, `npm run build:hub-web`, `npm run hub:compile` |
| Sharing drill | `npm run test:e2e:hub -- 80-sharing` |
