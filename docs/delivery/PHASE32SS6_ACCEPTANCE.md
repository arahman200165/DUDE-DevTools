# Phase 32-SS6 implementation and acceptance evidence

**Status: Half 1 (sharing) is built, Milestones 1048 to 1085, and the Milestone 1085 sharing gate passed on 2027-01-01** with the owner's OWED-SHARE-OUTSIDE pass. The phase is BUILT under [PD-294](PHASE32SS6_PLAN.md#pd-294--closure-and-release). Half 2 (wrap-up) is built through Milestone 1116, with the as-built docs of 1118; the owner's Session 1 and 4 results are recorded below (2027-01-01, partial, with [findings](OWNER_IMPROVEMENTS.md)); the other sessions, the fixes (1117) and the declaration (1118) are open. SaveSphere is not declared released.

**Not yet run:** a real guest, a real Google account, an outside network, a real Cloudflare Tunnel or public-mode Hub for sharing, a physical Android device or emulator, and the desktop sharing screens in Electron against a real Hub. The only run against a real compiled Hub in a browser is the Milestone 1084 drill, with a fake Google provider on one machine.

That paragraph describes the automated evidence. The owner passes run since are in [Owner sessions](#owner-sessions-milestone-1115) and [Results](#results).

The decisions are [PD-268 to PD-295](PHASE32SS6_PLAN.md#decisions), the per-milestone record is [Deviations and implementation notes](PHASE32SS6_PLAN.md#deviations-and-implementation-notes), and the owner's setup steps are in [Turning sharing on](../savesphere/SHARING_SETUP.md). Every open owner pass of the whole program is grouped in [Owner sessions](#owner-sessions-milestone-1115).

## Summary: what is left for the owner

Nine sessions, about **29 hours** of hands-on time in all (a rough estimate, not measured), plus some overnight and multi-day waits. Do them in this order. Session 0 takes ten minutes and holds the one pass that cannot be waived.

| Session | Time | What you need | Blocks the release? | If you waive it, SaveSphere ships with |
|---|---|---|---|---|
| [0. Close the sharing gate](#session-0-close-the-sharing-gate) | 10 min | The Hub, the link made on 2026-12-31, the phone | Yes, cannot be waived | Not possible |
| [1. Update this PC and protect the data](#session-1-update-this-pc-and-protect-the-data) | 4 h | This PC (installed Hub and desktop), a second drive, one S3-type bucket | Yes, unless waived | Upgrade, backup, vault move and desktop vault unproven on real data |
| [2. Phone](#session-2-phone) | 5 h and one night | Galaxy S25 Ultra, USB cable, a Hub reachable by the phone | Yes, unless waived | Nothing on Android ever seen running on a real phone |
| [3. Second computer](#session-3-second-computer) | 3 h | A second Windows machine | Yes, unless waived | Restore after losing this PC, and two-desktop merge, unproven |
| [4. Real accounts and keys](#session-4-real-accounts-and-provider-keys) | 4 h and 8 days of waiting | Domain, Google, Microsoft, Cloudflare, an Anthropic key, a local model | Yes, unless waived | Sign-in, mail and AI proven against fakes only |
| [5. Pen, tablet and display](#session-5-pen-tablet-and-physical-display) | 2.5 h | Galaxy Tab, Windows pen device, a local physical screen | Yes, unless waived | Pen input and frame rates unmeasured |
| [6. Screen walk on this PC](#session-6-screen-walk-on-this-pc) | 4 h | Browsers, the desktop app, a screen reader | Yes, unless waived (some items may slip) | Layouts, themes, keyboard and screen reader never looked at |
| [7. Your own exports and judgement](#session-7-your-own-exports-third-party-apps-and-judgement) | 4 h | Real exports, Anki, Acrobat, recordings, your notes | Yes, for each importer you intend to claim | Importers, citation quality and transcription unproven on real data |
| [8. Heavy runs, leftovers and decisions](#session-8-heavy-runs-leftovers-and-decisions) | 2.5 h | Administrator terminal, Docker, preferably a second machine | Yes, unless waived (S16 and L8 may slip) | Packaged and Docker limits unmeasured |

**Waiving.** Everything except OWED-SHARE-OUTSIDE may be waived. A waiver is only yours: add a dated entry under [Dated scope entries (PD-140)](PHASE32SS_PLAN.md#dated-scope-entries-pd-140) naming the pass ids, why, and the consequence you accept (the last column above, narrowed to what you skip), then mark the row Waived with that date. A waived pass is not a passed pass: the release notes must not claim that capability as tested. A whole session may be waived in one entry if it names every id.

**Already done** (do not redo): E1; O1 except the one-day expiry step; 32-SS1 S17; the elevated `hub-integration` spec (32-SS4 H3, 32-SS5 H7); 32-SS2 V11; 32-SS5 H2 (the telemetry capture); 32-DX P1 to P6. Partial results are listed in [Agent-run passes](#agent-run-passes-milestone-1114).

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
| Track D (1085) | Fixes from the gate run (widening access through sharing now needs the password, Android link copies marked sensitive, a phone allowlist entry removed, stale specs). Final run: `test:packages` 8,620 passed; `test:hub` 7,257 passed, 15 skipped; web 11,673 passed; `test:electron` 3,305 passed, 4 skipped, 1 failed (needs an elevated terminal); the sharing browser drill 8 of 8. **OWED-SHARE-OUTSIDE was open then; passed 2027-01-01** | [1085](PHASE32SS6_PLAN.md#milestone-1085---sharing-gate) |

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

## Owner sessions (Milestone 1115)

Each step is an action and what you should see. Tick it when it passes. A result that differs is a Fail: note it in words and it is fixed in Milestone 1117. Record counts, versions and timings only, never content, addresses, links, keys or passwords. A step that names an older id (for example "SS1 S11") is that script, read with the corrections below; fill that document's Results row too.

Labels and routes were checked against the source at Milestone 1115, not by running the apps.

### Corrections to the older scripts

| Where they say | Read instead |
|---|---|
| `dude-hub`, `DUDE-Hub-Setup.exe`, `%ProgramData%\DUDE\Hub`, "DUDE Hub backups" | `dude-devtools-hub`, `DUDE-DevTools-Hub-Setup.exe`, `%ProgramData%\DUDE-DevTools\Hub`, "DUDE-DevTools Hub backups" |
| SS1 S11 step 8: no blob cleanup command | `dude-devtools-hub blobs cleanup` (preview), then `--confirm <token>` (files unused for 7 days) |
| SS2 V8: no export or import screens; V1: a search hit does not scroll | Screens are in Settings > SaveSphere > Import and export (Hub web and desktop; Android has none by decision) |
| SS2 V6 step 13: screenshots show the vault | The vault screens are now screenshot-protected (blank) |
| SS4 A1: Android has no "New canvas"; W3: the desktop only views PDFs | Android has **New canvas**; the desktop annotates and exports annotated copies |
| SS5 A3: Android hands off to the browser | Android has a native **Ask**; the decision is made. Test Ask in the app instead (Session 2) |
| SS5 G1, K2: graph and deck export are Hub web only | Desktop has both graphs and deck export; Android has the global graph |
| SS5 owner decisions: summaries 409, no unpin, no thread export, no desktop Ask, no vault move, no audit route, inherited gaps | All built (Milestones 1088 to 1113). Only related-items speed, citation limits, waivers and the release label remain |

### Session 0: close the sharing gate

Do this before updating the Hub.

- [x] **O1 expiry.** On the outside phone (mobile data), reload the one-day public link created on 2026-12-31. Expect "This link is not available". Record it in the O1 row, then mark **Milestone 1085 sharing gate passed**.
- [ ] If the link is lost: in the Hub web open SaveSphere > **Sharing** and confirm the link is listed as ended; or make a new one-day link on a throwaway note and repeat after a day.

### Session 1: update this PC and protect the data

Most likely to lose data, so first. Use throwaway notes. Covers SS1 S1, S2, S9, S11, S14, S19 and S20 (optional), SS2 V7, SS5 D1 to D3, SS6 D1, and what Milestones 1086 to 1105 left unrun on a real Hub or desktop.

**Get the build** (no local build is needed):

- [x] **Back up first.** With the Hub you have now: `dude-devtools-hub backup destination add --folder <second drive folder> --label "Second drive"`, then `dude-devtools-hub backup run`. Expect the destination listed and verified.
  - *2027-01-01:* Passed: second-drive backup and restore drill.
- [ ] **Push `master`** (this also publishes the public site; it is your call). Wait for the CI run to be green (its `ort-telemetry` job covers SS5 H2, already passed). Download `DUDE-DevTools-Setup-<version>.exe`, `DUDE-DevTools-Hub-Setup.exe` and the APK from the draft release, and check them against `SHA256SUMS.txt`.
  - *2027-01-01:* Partial: Hub and desktop 2.0.1542 installed. The `SHA256SUMS.txt` check was not recorded; the APK is Session 2.
- [x] **Two-desktop drills.** Passed 2027-01-01 on `13f58789` ([record](#two-desktop-drills-2027-01-01)). Nothing to do.

**Upgrade:**

- [x] **Desktop only.** Run the desktop setup and leave **Update the Hub too** off. Start the app. Expect it to open with your data, sync, and show a notice with **Update Hub**.
  - *2027-01-01:* Passed. The desktop had no local SaveSphere copy, so a replica upgrade was not exercised. Found: item 2 of [owner improvements](OWNER_IMPROVEMENTS.md).
- [ ] **Hub.** Press **Update Hub** and approve the administrator prompt. Expect success, `dude-devtools-hub provision status` all `ready` (including `vector`), and your notes, vault and sharing list intact. If the update reports exit 4, follow [Restore steps](../WINDOWS_SETUP.md#restoring-a-pre-upgrade-copy) and record a Fail.
  - *2027-01-01:* Partial: Update Hub succeeded (item 3: a brief connection-refused flash). `provision status` was not recorded.
- [x] **No orphan tunnel.** `dude-devtools-hub service stop`: `tasklist` shows no `cloudflared.exe`. Start it again; `network tunnel status` reads ready.
  - *2027-01-01:* Passed.

**Backups and wizard (SS1 S1, S2, S11, S14):**

- [ ] SS1 S1 step 4 (`check:hub-service`, Administrator terminal, installed Hub stopped): CI runs the staged version, so run it only on a second machine or waive. Check S1 steps 1 to 3 on the installed Hub: every component `ready`.
- [ ] SS1 S9: run the anonymous `curl` probes against your domain (expect 401 or 403 on every listed route, 200 only on the public ones), then stop the service and reload a tab that was signed in. Expect "Your DUDE-DevTools Hub is offline" with a Retry button.
  - *2027-01-01:* Partial: 7 private routes answered 401 and 3 public routes 200; the offline page showed in Chrome. Edge and Firefox were not tried.
- [x] `dude-devtools-hub backup run`, then `backup drill`. Expect `passed` for every destination.
  - *2027-01-01:* Passed, and the drill passed again after the passphrase change.
- [ ] Desktop: Settings > Environment & Hub > **Set up this Hub's platform** > Start. Expect one administrator prompt; in the Backups step **Add the bucket** (R2, S3 or B2) works and a run verifies. No secret appears on any command line.
  - *2027-01-01:* Not run: no cloud bucket was added.
- [ ] In the same wizard: **Turn the tunnel off…**, preview, confirm; then turn it on again. Apply the power change, then **Put the earlier power settings back…**. Expect each to preview first and to take effect.
  - *2027-01-01:* Partial: the power change and putting it back previewed and applied (owner report, partly at setup). Tunnel off and on was not recorded.
- [ ] Settings > Environment & Hub > **Platform**: stop the tunnel from Cloudflare's side (or block `cloudflared`) for a while. Expect one "The Hub tunnel is down" notification and a `tunnel` job.
  - *2027-01-01:* Not run.
- [ ] SS1 S11 steps 6, 7 and 10 (failure notification, retention, new passphrase). S19 and S20 (Google Drive, OneDrive) are optional.
  - *2027-01-01:* Partial: the passphrase change (step 10) passed for both destinations; refusal of the old passphrase was not checked. Steps 6 and 7 not run.

**Vault and transfer (Milestones 1086 to 1090, SS2 V7):**

- [x] Hub web: create the vault (`/savesphere/vault` > **Set up the vault**), print the recovery key. Make a throwaway note with text, a tag, a comment and one attached file; share it with nobody.
  - *2027-01-01:* Passed.
- [x] Open the note, press **Move to vault**, unlock, read the preview, tick the box, press **Move to vault**. Expect the note gone from the library and search; in the vault a secure note (press **Show** to read) and the file under **Files**; downloading the file gives identical bytes; the vault is locked again.
  - *2027-01-01:* Passed. Found: items 6 to 8.
- [ ] In the vault item, **Add files** with a file over 100 MiB, download it, then delete it (preview, confirm, password). Expect identical bytes and no partial file left after a cancelled download.
  - *2027-01-01:* Partial **Fail**: add, identical download and delete passed; a download stopped by locking left a 0 byte file (item 10, and item 9: no cancel).
- [x] Settings > SaveSphere > Import and export: **Export to the DUDE-DevTools format** with the vault included: **Review the export**, **Build the package**, **Save to this PC...**. Expect a saved file; it holds no vault text in the clear. Keep it for Session 3. Also export a single notebook.
  - *2027-01-01:* Passed, full and single-notebook, vault sealed. Found: item 11 (no single-notebook export on desktop).
- [x] Note history: type a name and press **Save version**. Expect it listed and kept.
  - *2027-01-01:* Passed.

**Desktop (SS6 D1, SS5 D1 to D3):**

- [ ] Settings > Environment & Hub > **Sign in as the environment owner**. Then run [D1](#d1-desktop-sharing-and-comments).
  - *2027-01-01:* Partial: see [D1](#d1-desktop-sharing-and-comments).
- [ ] SS5 D1 (desktop vault: unlock, locks, wrong passwords, offline). Also search the vault and restore an older revision. Add, download and delete a vault file: expect the same results as on the web.
  - *2027-01-01:* **Fail**, blocked: the desktop has no way into the vault screen (item 14).
- [ ] SS5 D2 (purge: typed `PURGE 3`, expiry, counts). SS5 D3 (toast; set one date-only task: it counts from 09:00; restart the Agent: no repeat).
  - *2027-01-01:* Partial: item-by-item permanent delete passed and the web trash was empty. Typed bulk purge not exercised (items are eligible after 30 days). The toast for a date-only task appeared; no repeat after an Agent restart was not checked.
- [ ] Desktop parity, signed in: **Ask** a question; make a notebook and a link offline; add a file to a note; create a type and a view; convert a checklist line to a task (Ctrl+Shift+Enter); review a flashcard and save a deck; open **Graph**; highlight a PDF offline and **Export annotated copy**; **New canvas**. Expect each to work, sync, and show on the Hub web.
  - *2027-01-01:* Partial: offline notebook and link, file attach, new type and view, task conversion, flashcard review, Graph, PDF highlight and annotated copy, and new canvas passed and showed on the web. **Ask** not run (no AI provider); saving a deck not recorded.

### Session 2: phone

Install the APK from Session 1 over the old build (this is the replica upgrade). Covers SS6 A1 to A4, SS2 V6, SS3 L1, SS4 A1 to A7, SS5 A1 to A5, SS1 S5.

- [ ] **Upgrade** ([A3](#a3-android-replica-upgrade)) and SS3 L1 boot check. Expect the app to open with nothing lost. Pair through the tunnel address (SS1 S5): expect "Public certificate authority".
- [ ] **Owner sign-in and sharing:** [A1](#a1-phone-owner-sign-in-owed-android-biometric-key) (skip the Gradle step), [A2](#a2-changed-and-weak-biometrics-owed-android-biometric-reenroll-owed-android-biometric-weak), [A4](#a4-android-sharing-screens). A2 removes fingerprints and the screen lock, so do it last if that is inconvenient.
- [ ] **Home screen:** open **Capture, Inbox, Resurfaced, Graph, Ask, Sharing**, the structure buttons and **Vault** in turn. Expect every screen to open.
- [ ] **Ask:** ask a question, reopen the thread, summarize a note, open related items. Expect an answer with citations; a vault item is never cited (airplane mode: a plain offline message).
- [ ] **New features:** dismiss and snooze a resurfaced item and undo; remove a pin; set a relation; make an offline edit and see **Waiting to sync (1)** clear after reconnecting; **New canvas** offline; select ink and **Convert to text** then undo; turn **Work device** on and capture (expect it labeled work); pan and pinch the Graph (expect a screenshot to be blank).
- [ ] **Vault:** open a vault item, add a file, save it to a folder, delete one. Expect identical bytes; leaving the app for over 2 minutes locks it; SS5 A2 (blank screenshot and recents).
- [ ] **Notifications:** Notification settings: change the quiet window, then check it on the Hub web. Turn on reminder and review alerts and run SS5 A1 (includes one night). A date-only task is announced at 09:00.
- [ ] **Capture:** SS3 L1 share sheet, widget, tile and closed-app upload. SS2 V6 steps 2 to 9 and 11 (search, editor, offline merge).
- [ ] **Ink, PDF, scanner, canvas:** SS4 A1 to A6, then A7 (frame rate). SS5 A4 and A5 (large library timing, structure screens, TalkBack, font scale 1.5).
- [ ] **Maestro** (optional, phone on USB): the `live` flows named in SS2 V6, SS3 L1, SS5 A2, and `live/savesphere-parity`.

### Session 3: second computer

Covers SS1 S12, S13 and S2 step 3, SS2 V5 and V8, SS5 H3 if this machine is the reference host.

- [ ] SS2 V5: enroll the second desktop to the Hub and do the offline merge, conflict copy and wipe steps. Expect no lost edit.
- [ ] SS1 S13 steps 1 to 5: grant a standby and pull. Expect only encrypted files in the folder; **Stop letting this computer pull…** in the wizard ends it.
- [ ] SS1 S12: stop this PC's Hub (a real second-machine test must not run both), restore the backup on the second machine from the folder, then from the bucket (`backup restore --kind s3 ... --credentials-stdin`). Expect sign-in with the old password, a new instance, sharing **paused**, vault files present and readable after the recovery key. Then restart this PC's Hub and record that you retired the test restore.
- [ ] SS1 S2 step 3 (wizard as a standard user). If this is the reference host, SS5 H3 (benchmarks); otherwise H3 is waived or run on that host.
- [ ] On the restored or a fresh Hub, import the Session 1 package: Settings > SaveSphere > Import and export > **Import a DUDE-DevTools package** > **Choose package file...** > **Upload and review** > **Start the import**. Expect the same item counts, files, comments and (with the passphrase) vault items.
- [ ] SS1 S13 step 6 (promotion from the standby folder), optional after S12.

### Session 4: real accounts and provider keys

Covers SS6 G1 to G4, SS1 S3 (rest), S4, S6, S7, S8, S10, SS3 L2 and L3, SS5 M1 and M2. Publishing the Google client needs a finished Branding page, which asks for a privacy policy page the site does not have: record it if Google refuses.

- [ ] SS6 **G1** first (client still in Testing). Then publish the client and run **G2**, **G3** (check again on day 8) and **G4** ([script](#g1-to-g4-real-google)).
  - *2027-01-01:* Partial: G1, G2 (personal account) and G4 (Gmail) passed and the client is In production. G3 started; check on 2027-01-09.
- [ ] SS1 S6 (link, sign in, refused account, unlink) and S7 (Google blocked in the hosts file: password sign-in still works; remove the lines after).
  - *2027-01-01:* Partial: S7 passed (`hosts` restored byte for byte); owner Google sign-in works and a non-owner is refused (item 16). Unlink not recorded.
- [ ] SS1 S3 steps 5 to 7 (phone reachability, `www` redirect, forged header), S4, S10 (large resumable upload). S8 (direct public mode) needs a port forward: waive it if you will only ever use the tunnel.
  - *2027-01-01:* Partial: "Verify from this browser" over mobile data reported verified (address kind not checked); `www` answers 308; a forged header was served like any request (audit log not checked); a 110 MiB upload through the tunnel read back byte for byte, interruption not tried. S4 and S8 not run.
  - *2027-01-01:* Agent-run, view only, in the owner's browser: the phone sessions show public addresses, not loopback; the forged address does not appear in sessions, security alerts or the loaded audit entries.
- [ ] SS3 L2 (Cloudflare `save@`) and L3 for each mail service you use.
  - *2027-01-01:* Partial: L3 Gmail basic pass (one labelled thread captured; later replies, label removal and Workspace not checked). L2 `save@` and Microsoft mail not run.
- [ ] SS5 M1 (email digest) and M2 (local model and Anthropic, cap of a few dollars). Expect costs in the ledger at **SaveSphere > AI settings** and a refused call over the cap. Also record one cloud handwriting and one scan result.
  - *2027-01-01:* Partial: M1 passed with Gmail (counts only). M2 not run: no Anthropic key or local model, so cloud handwriting and scan results are open too.

### Session 5: pen, tablet and physical display

- [ ] SS4 T1 (Galaxy Tab), W1 to W4 (Windows pen; on W3 also annotate in the desktop app), F1 (display frame rate), I1 (input methods), and SS5 G1 (graph frame rate, Hub web and desktop). Expect each script's pass criterion.

### Session 6: screen walk on this PC

Covers SS6 B1, SS2 V1 to V4, V9, V10, SS3 L4 to L6, SS4 B1, SS5 B1.

- [ ] SS2 V1 to V4 (list, editor, history and purge, panels and read cache).
- [ ] SS1 S15 (the Platform panel in light, dark and high contrast, narrow width, screen reader; view only).
- [ ] Direct loads, typed in the address bar on the Hub web: `/savesphere` and under it `inbox`, `capture`, `agenda`, `reminders`, `journal`, `review`, `resurfaced`, `graph`, `ask`, `ai`, `processing`, `sharing` and `vault`, a note, a canvas, a PDF; `/shared` and a public link. Expect each to render. Reload one offline after a visit.
  - *2027-01-01:* Partial, agent-run on Hub 2.0.1542: `/savesphere` with inbox, capture, agenda, reminders, journal, review, resurfaced, graph, ask, ai, processing, sharing and vault, and `/shared`, each rendered. A note, canvas, PDF, public link and the offline reload were not tried.
- [ ] New in this phase: set a column width and reload; **Insert today's tasks** in the journal; quick-add "monthly on the 15th"; bulk **Set property** previews before writing; a `$x$` formula and a code block highlight; backlinks show the passage; resume an unfinished upload; **Export thread** on Ask; a rollup over items that link here (Tasks through "Project") counts correctly and shows "Private" to a guest; an M4A or Opus recording transcribes; the show or hide button on password fields works.
- [ ] Share dialog, Sharing screen, guest pages and a comment thread in Chrome or Edge, Firefox and the phone browser ([B1](#b1-browser-theme-and-screen-reader-passes)), including photo orientation and media playback.
- [ ] Every new screen in dark, light, high contrast and forced colors, keyboard only, and a screen reader on the share dialog, Ask and the bell (SS2 V9; may slip).
- [ ] Desktop: SS3 L4 (watched folders, start at login), L5 (mirror and external editor; expect task, journal, card, person and event items not mirrored), L6 panels; quick capture follows the app's colors.

### Session 7: your own exports, third-party apps and judgement

- [ ] SS3 R1 to R10, one importer at a time, each with a re-run that changes nothing. OneNote may run for hours unattended.
- [ ] SS4 S1 (Samsung Notes export) and V1 (Acrobat, Edge, Samsung Notes on an annotated copy).
- [ ] SS5 K1 and K2 (real Anki decks, Anki desktop and AnkiDroid).
- [ ] SS5 M3 (20 questions plus adversarial ones: give a verdict), M4 (search on your real library: p95 under 200 ms keyword, 1 s hybrid, and whether results below the new 0.5 similarity floor are missed or noise; related items target 1.5 s).
- [ ] SS5 H4 (real recordings).

### Session 8: heavy runs, leftovers and decisions

Several of these build images or run benchmarks, which writes a lot to disk. Run them on the second machine, ask for CI steps instead, or waive.

- [ ] **E2** in an Administrator terminal, Hub service stopped, over 5% of the drive free: [script](#e2-elevated-hub-browser-suites). Expect `70-platform` 8 of 8.
- [ ] SS1 S16 and S18; SS4 A0 (the Gradle suites and WebView checks CI does not run, plus the `dude-devtools-secure-screen` tests of SS6 A1), H1 and H2; SS5 H1 and H5; SS3 L7 and L8. H1 creates temporary services; SS3 L8 needs Linux.
- [ ] SS5 H6: record the embedding model licence choice (a decision, no run).
- [ ] **32-DX P7:** PR 502751 has merged. On a machine or VM without the app: `winget install arahman200165.DUDE-DevTools`. Expect the published version to install and start.
- [ ] **Outreach** ([OUTREACH.md](OUTREACH.md)): post or skip. It does not gate SaveSphere.
- [ ] **Decisions:** accept or change related-items speed and the citation check's limits; record every waiver; choose the release label. Note for the record, not gates: an Android export screen stays unbuilt, the Hub update keeps no old binaries, and six desktop sync failures seen once have not recurred.

### Where every open id is

| Phase | Ids | Session |
|---|---|---|
| 32-SS6 | O1: 0; D1: 1; A1 to A4: 2; G1 to G4: 4; B1: 6; E2: 8 | 0 to 8 |
| 32-SS1 | S1, S2, S9, S11, S14, S19, S20: 1; S5: 2; S12, S13: 3; S3, S4, S6, S7, S8, S10: 4; S15: 6; S16, S18: 8 | 1 to 8 |
| 32-SS2 | V7: 1; V6: 2; V5, V8: 3; V1 to V4, V9, V10: 6 | 1 to 6 |
| 32-SS3 | L1: 2; L2, L3: 4; L4 to L6: 6; R1 to R10: 7; L7, L8: 8 | 2 to 8 |
| 32-SS4 | A1 to A7: 2; T1, W1 to W4, F1, I1: 5; B1: 6; S1, V1: 7; A0, H1, H2: 8 | 2 to 8 |
| 32-SS5 | D1 to D3: 1 (H2 passed); A1 to A5: 2; H3: 3; M1, M2: 4; G1: 5; B1: 6; K1, K2, M3, M4, H4: 7; H1, H5, H6: 8 | 1 to 8 |
| 32-DX | P7, outreach: 8 | 8 |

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
- [x] Create a second public link with the shortest expiry (1 day). Open it, wait past the expiry, reload. Expect "This link is not available".
- [ ] Revoke the first link and reload. Expect "This link is not available".
- [ ] Send back: ingress used (tunnel or direct), browsers, pass or fail per line, seconds from removal to closure.

**Result: PASSED 2027-01-01** (run 2026-12-31, the expiry step 2027-01-01; see [Results](#results)).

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
  - *2027-01-01:* Not exercised: no replica existed before the upgrade.
- [ ] Sign in as owner under Settings > Environment & Hub, then create a share, a public link and pause and resume. Expect the invite link to be shown.
  - *2027-01-01:* Partial: public link, pause and resume passed; an invite link was not recorded.
- [ ] More than 5 minutes after the last password entry, widen a share and resume sharing. Expect the password prompt, then the change; narrowing, stopping and pausing ask nothing.
  - *2027-01-01:* Partial: the password prompt appeared; narrowing and stopping were not recorded.
- [x] Comment offline, reconnect and sync; the comment appears on the web.
  - *2027-01-01:* Passed.

**Result: OWED (partial, 2027-01-01).**

### G1 to G4. Real Google

- [x] **G1 (OWED-GOOGLE-GUEST-TESTING).** With the client in Testing and Gmail scopes linked, a guest account that is not a test user signs in. Record success or the refusal.
  - *2027-01-01:* Passed.
- [x] **G2 (OWED-GOOGLE-GUEST-PUBLISHED).** With the client In production, a guest signs in. Expect no unverified-app screen. Record a personal and, if you can, a Workspace account.
  - *2027-01-01:* Passed with a personal account; no Workspace account tried.
- [ ] **G3 (OWED-GOOGLE-OWNER-PUBLISHED).** Link Gmail again through the unverified-app screen; it still works on day 8.
  - *2027-01-01:* Started: Gmail linked again through the unverified-app screen. Due 2027-01-09.
- [x] **G4 (OWED-GOOGLE-INVITE-SEND).** Email an invite from Gmail, and from Microsoft 365 if you use it. Expect it to arrive outside spam and the link to redeem.
  - *2027-01-01:* Passed with Gmail; Microsoft 365 is not used.

**Result: G1, G2 and G4 PASSED (2027-01-01); G3 OWED until 2027-01-09.**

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
| 32-SS5 H2 (OWED-ORT-TELEMETRY), added at Milestone 1118 | **Passed** | [53118895010](https://github.com/arahman200165/DUDE-DevTools/actions/runs/53118895010) (`552f3b9a`), job `ort-telemetry`: success, so the capture saw its positive control and no packet from the embed worker or the 180 s lingering run. Earlier captures saw traffic, until the Hub set `ORT_DISABLE_TELEMETRY=1`. The run as a whole failed on `backup-scale` (a search budget), a different job |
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
| 32-SS5 H1 (OWED-HUB-SERVICE-ACCOUNT-SIDECARS), 32-SS4 H1 (OWED-SERVICE-ACCOUNT) | Temporary elevated services and heavy model runs on the owner's PC | The owner |
| 32-SS5 H3 (OWED-REF-HOST-RETIME), M4; H4 (OWED-RECORDINGS-REAL); H6 (OWED-MODEL-LICENCE) | Needs the reference host, real recordings or a real corpus; the licence record is a decision | The owner |
| 32-SS5 G1 (OWED-GRAPH-DEVICE-FPS), 32-SS4 F1, I1 (OWED-CANVAS-FPS) | Needs a physical display and input method | The owner |
| SS6 O1, the link-expiry step | Needs the owner's Hub, link and outside device. The wait has now elapsed or is about to (link made 2026-12-31, 1 day) | The owner |
| 32-DX P7, WinGet catalog install | [PR #502751](https://github.com/microsoft/winget-pkgs/pull/502751) merged on 2027-01-01, so the step is unblocked; the install changes the owner's PC | The owner |
| 32-SS3 L8 | Needs a running container or Linux host with `yt-dlp` | The owner |
| Every other owed pass (devices, installed desktop, real Google, mail and AI accounts, real exports and third-party apps, outreach) | Needs hardware, accounts or data that only the owner has | The owner |

### Two-desktop drills (2027-01-01)

Run [53173026054](https://github.com/arahman200165/DUDE-DevTools/actions/runs/53173026054) (manual, `13f58789`): every job passed and `sync-e2e` ran all 32 tests in the five `e2e/sync` files, the first time the suite passed. One Android shard dropped its adb connection during setup and passed on the second attempt. Draft release `v2.0.1541`.

The suite had never run before. Fixes needed, all to tests or CI and none to the product's behaviour: one export in `savesphere-srs` that Playwright could not parse; the job did not build `windows-sys.exe`, so no desktop could pair; a replica feed read without `feedVersion`; two wrong expectations in the parity drill (a title shown twice in the graph, a secure note body hidden until Reveal); and the restore drill not waiting out the Hub's credential rate limit. Two real desktops over a network are still owed (Session 3).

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

One row per SS6 pass. Rows of the earlier phases are filled in their own documents.

| Pass | Status | Date | Machine and versions | Evidence (counts and words only) |
|---|---|---|---|---|
| O1 OWED-SHARE-OUTSIDE (cannot be waived) | PASSED | 2026-12-31, 2027-01-01 | Windows 11, Hub 2.0.1459, Cloudflare Tunnel, phone on mobile data, Google client in Testing | Invite and sign-in, shared notebook only, "Private item", co-editing and presence, comments and activity, guest removal (about 3 s), password link, revoke: all passed. The phone needed a private tab (service worker defect, fixed at 67e14fc5). Expiry, 2027-01-01 after 1:30 PM on mobile data: the 1-day link showed "This link is not available" |
| E1 Elevated `hub-integration` | PASSED | 2026-12-30 | Windows 11 | 3 of 3 |
| E2 Elevated `e2e/hub` 50 and 70 | OWED (`70-platform` only) | 2026-12-30 | Windows 11 | `50-backup-transfer` 6 of 6; `70-platform` stopped at step 3, too little free disk |
| A1 to A4 Android | OWED | | | |
| D1 Desktop | OWED (partial) | 2027-01-01 | Windows 11, Hub and desktop 2.0.1542 | Public link, pause, resume, password prompt, offline comment and sync passed. Replica upgrade not exercised |
| G1 to G4 Google | G1, G2, G4 PASSED; G3 OWED | 2027-01-01 | Published client, Gmail | Guest sign-in in Testing and In production, invite email arrived and redeemed. G3 due 2027-01-09 |
| B1 Browser and accessibility | OWED | | | |
| **Milestone 1085 sharing gate passed** | PASSED | 2027-01-01 | Owner, outside network | OWED-SHARE-OUTSIDE complete |

## Commands

Run from the repository root.

| Purpose | Command |
|---|---|
| Regressions | `npm run lint`, `npm test`, `npm run test:hub`, `npm run test:electron`, `npm run test:packages`, `npm run test:high-consequence` |
| Android | `npm run test:mobile`, `npm run check:mobile` |
| Generated, inventory, images, names | `npm run check:generated`, `npm run check:inventory`, `npm run check:dockerfiles`, `npm run check:names` |
| Builds and budgets | `npm run build`, `npm run build:hub-web`, `npm run hub:compile` |
| Sharing drill | `npm run test:e2e:hub -- 80-sharing` |
