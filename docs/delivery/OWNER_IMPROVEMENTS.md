# Owner-reported improvements

Running list from the owner sessions. Not yet scheduled.

| # | Date | Improvement |
|---|---|---|
| 1 | 2027-01-01 | Backup actions need UI: adding a folder destination and running a backup required PowerShell commands as Administrator. Restated strongly after the restore drill: depending on command lines at all (service, tunnel, backup, drill) is very poor UX; Hub tasks should be doable in the app. The passphrase change also needed a token copied between two commands within 60 seconds. |
| 2 | 2027-01-01 | After running the desktop installer over an existing install and reopening, the app asks to do the Hub platform setup from scratch again, although everything is already set up. |
| 3 | 2027-01-01 | Pressing Update Hub flashes a connection-refused (ECONN) error for about 2 seconds while the Hub restarts, before reporting success. |
| 4 | 2027-01-01 | The "Install DUDE-DevTools as an app" banner still appears on the Hub web address when that browser instance is already connected. |
| 5 | 2027-01-01 | Bug: a newly created note does not appear in the list until you navigate away and back. |
| 6 | 2027-01-01 | Bug: after Move to vault, the note stays in the library until the page is refreshed. |
| 7 | 2027-01-01 | The vault UI does not really follow the design principles. |
| 8 | 2027-01-01 | The large Move to vault preview should be expandable, not always visible. |
| 9 | 2027-01-01 | A vault file download has no cancel action. |
| 10 | 2027-01-01 | A vault download stopped by locking leaves an empty (0 byte) file at the chosen path. |
| 11 | 2027-01-01 | Bug: the desktop app's export panel does not offer single-notebook export although a notebook exists. Suspected cause, not verified: the notebook list is loaded once, before the desktop replica is ready. |
| 12 | 2027-01-01 | The desktop app hides SaveSphere until its local copy is turned on under Settings > Sync, and nothing points you there. |
| 13 | 2027-01-01 | Bug: on the desktop app's Settings > Sync page, scrolling down moves the whole window: the sidebar and settings list slide up and a large blank area appears below (window about 1265 × 790). |
| 14 | 2027-01-01 | **Blocker** (bug): the desktop app has no way into its vault screen. The Vault button is gated on a capability the desktop adapter always reports as false, and no other link to `/savesphere/vault` was found. Blocks the desktop vault pass (SS5 D1). |
| 15 | 2027-01-01 | Noticed by Claude, not yet reproduced: a task converted from a checklist line in Note B is titled `test task[ ] test task`. |
| 16 | 2027-01-01 | When a non-owner Google account tries the owner sign-in, the message "Google sign-in did not complete. Use your password instead." does not say the account was refused. |
| 17 | 2027-01-01 | Bug: a browser holding a guest sign-in but no owner session (the owner's phone after the outside test) shows the public marketing landing page at the Hub's root, with no hint to sign in. From reading the code: guest tools mode makes the app behave as the public web build. |
| 18 | 2027-01-01 | The Trash has no multi-select (or select all) for deleting several items permanently. |

## Session 1 results so far (2027-01-01, Hub and desktop 2.0.1542)

Pass: second-drive backup and restore drill; desktop upgrade and Update Hub; no orphan tunnel; anonymous route probes (7 private routes 401, 3 public 200); offline page in Chrome (Edge and Firefox not tried); vault create, Move to vault, large file add, download (identical bytes) and delete; full and single-notebook export (vault sealed); named version; public link, pause, resume and the password prompt from the desktop; offline comment and sync.

Noted: a locked download leaves a 0 byte file (item 10). The desktop had no local SaveSphere copy before the upgrade, so "upgrade a desktop that has a replica" was not exercised.

Later the same day: desktop PDF highlight and annotated copy passed; a notebook and a link made with the Hub stopped both reached the Hub after it restarted (about a minute or two later). A flashcard made and reviewed on the desktop showed as "learning" on the web. A Windows toast appeared for a date-only task due today (no repeat after an Agent restart was not checked). Permanent delete from the trash worked item by item; the trash was empty on the web afterwards (the bulk typed purge was not exercised, since items are only eligible after 30 days). Backup passphrase change passed for both destinations, and the drill passed after it (that the old passphrase is refused was not checked). Power policy: the owner reports both the change and putting it back previewed and applied (partly at setup); the Hub PC is set not to sleep.

## Session 4 results so far (2027-01-01)

- G4 pass (Gmail only, Microsoft 365 not tried): the emailed invite arrived outside spam and its link worked. Allowing Gmail sending failed on the first attempt (no details captured) and worked on the second.
- SS5 M1 pass: the test email digest from Gmail arrived with counts only. The daily digest was left switched on.
- SS1: owner Google sign-in works and a non-owner is refused. `www` was added to the tunnel (route added by Claude on the owner's request) and answers 308 to the bare domain; a forged `X-Forwarded-For` was served like any request (the audit log was not checked).
- SS1 S3: "Verify from this browser" on a phone over mobile data reported verified and recorded (the session's address kind was not checked).
- SS1 S10 (partial): a 110 MiB attachment uploaded through the tunnel from the web app and read back byte for byte. Run by Claude in the owner's browser; interrupting and resuming the upload was not tried. The test file `tunnel-upload-test.bin` is still attached to Note B.
- SS5 M2 not run: the owner has neither an Anthropic API key nor a local model (2027-01-01). Cloud handwriting and scan results are open with it. Needs a dated waiver or a later run.
- SS3 L3 Gmail pass (basic): a labelled thread was captured into the inbox on Poll now (1 saved). Replies added later, label removal and a Workspace account were not checked.
- SS3 L2 (`save@`) and Microsoft mail not run: the owner will not use them for now (2027-01-01). Need a dated waiver.
- SS1 S7 pass: with Google's sign-in hosts blocked on the Hub PC through `hosts`, password sign-in worked. The file was restored byte for byte.
- G2 pass: a personal guest account signed in with the published app and saw no unverified-app screen (no Workspace account tried).
- G1 pass: with the Google client in Testing and Gmail linked, a guest account that is not a test user signed in.
- Client published to In production (privacy page at https://dudetools.top/privacy).
- G3 started: Gmail linked again through the unverified-app screen on 2027-01-01. **Check on 2027-01-09 that it still works.**

Also passed since the Session 1 note: desktop graph, canvas, task conversion, file attach, new notebook, new type and view, all seen on the web.

## Fixes (2027-01-01, Milestone 1118)

All 18 items were worked on. **Fixed in code with targeted specs; none is verified by the owner yet.** They need a new build, and item 1 also needs the Hub updated.

| Items | What changed |
|---|---|
| 1 | New desktop screen: Settings > Environment & Hub > Hub maintenance. Restore and purge stay on the command line |
| 2 | The Hub setup section reads the Hub's real status; finished guided setup no longer reopens after an installer run (a behaviour change) |
| 3, 11, 12, 13 | Update waits for the Hub to answer; the export notebook list reloads; a pointer to turn on the desktop copy; Settings scrolling |
| 4, 16, 17 | No install banner on the Hub web; a refused Google account says so; the Hub root leads to sign-in for a guest-cookie browser |
| 5, 6, 15, 18 | New and moved notes update the list; task titles use the first line; Trash multi-select |
| 7 to 10 | Vault restyle, collapsible move preview, download cancel, no empty or partial files |
| 14 | The desktop Vault button shows. The desktop vault also got fixes found by reading it: locking on close to tray, idle countdown, typing counts as activity, trash and restore |

Causes for items 2 and 3 are partly inferred. Open, noticed while fixing:

- The vault session ends after 15 minutes however much is typed, so a longer unsaved note is lost.
- Fixed: typing on the Hub web vault page now restarts the idle clock, as on desktop.
- A web vault download no longer asks where to save, unless the browser is set to ask (the price of never leaving an empty file).
