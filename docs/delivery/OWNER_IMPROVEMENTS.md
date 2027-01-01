# Owner-reported improvements

Running list from the owner sessions. Not yet scheduled.

| # | Date | Improvement |
|---|---|---|
| 1 | 2027-01-01 | Backup actions need UI: adding a folder destination and running a backup required PowerShell commands as Administrator. Restated strongly after the restore drill: depending on command lines at all (service, tunnel, backup, drill) is very poor UX; Hub tasks should be doable in the app. |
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

## Session 1 results so far (2027-01-01, Hub and desktop 2.0.1542)

Pass: second-drive backup and restore drill; desktop upgrade and Update Hub; no orphan tunnel; anonymous route probes (7 private routes 401, 3 public 200); offline page in Chrome (Edge and Firefox not tried); vault create, Move to vault, large file add, download (identical bytes) and delete; full and single-notebook export (vault sealed); named version; public link, pause, resume and the password prompt from the desktop; offline comment and sync.

Noted: a locked download leaves a 0 byte file (item 10). The desktop had no local SaveSphere copy before the upgrade, so "upgrade a desktop that has a replica" was not exercised.
