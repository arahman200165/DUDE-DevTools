# 32-SS5 spike 1004: Android alarms and notifications (results)

Date: 2026-12-13. Throwaway Kotlin app in this folder (`app/`, three installable permission tiers, no AndroidX, no dependency, no Expo). `apps/mobile` was only read. Nothing was run on a physical device (the owner's phone was attached; no command in this spike ever targeted it: every `adb` call uses `-s emulator-5554` or `-s emulator-5556`). Every number below comes from a capture in `results/` (paths in the Basis column).

## 0. Summary

| # | Proof | Verdict | Basis |
|---|---|---|---|
| 1a | Inexact `setAndAllowWhileIdle` from a local data file fires with the app in the background and its process dead | **PASS** (API 35 and 36) | `results/api35/p1_fire.txt` scenario a1: process dead (`pidof` empty), launcher on top, alarm fired and the system started a new process; **45.1 s late** for a 60 s delay (window `+44s940ms`, fired at the end of the window). API 36 (`results/api36/p1_fire.txt`): 45.2 s. Also `p1b_edge.txt` e1 (33.7 s late for 45 s). Inexact means "up to 75 % of the remaining delay late", not "a few seconds". |
| 1b | Exact path (`setExactAndAllowWhileIdle`) once `canScheduleExactAlarms()` is true | **PASS**, but the grant is the owner's | b1: `exactAllowReason=permission`, window 0, **142 ms late** (API 35), **329 ms** (API 36). Default on a fresh install of a target-36 app that declares `SCHEDULE_EXACT_ALARM`: **denied** (`canScheduleExactAlarms=false`, appop `No operations. Default mode: default`) on API 35 and 36 (`p1a_defaults.txt`). `appops set <pkg> SCHEDULE_EXACT_ALARM allow` flips it to true; the app receives `ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED` and can reschedule. A tier that declares `USE_EXACT_ALARM` instead gets it **granted at install** (`USE_EXACT_ALARM: granted=true`, `canScheduleExactAlarms=true`). |
| 1c | `setAlarmClock` as a permission-free exact route | **FAIL as an idea** | c1 (`p1_fire.txt`): without the exact permission `setAlarmClock` throws `SecurityException: Caller ...inexact needs to hold android.permission.SCHEDULE_EXACT_ALARM or android.permission.USE_EXACT_ALARM`. It is not a back door and would also show an alarm-clock icon. d1: `setExactAndAllowWhileIdle` without the permission throws the same exception; no alarm is registered (0 entries). The scheduler must always check `canScheduleExactAlarms()` first. |
| 2 | Doze (`dumpsys deviceidle force-idle`, screen off, unplugged) | **PASS on the emulator**, real Doze OWED-LIVE-PASS | `p2_doze.txt`. Deep state `IDLE` confirmed in every run. Exact: fired **136 ms** late (API 35), **143 ms** (API 36). Inexact `setAndAllowWhileIdle`: fired **45.0 s** late (API 35) and **45.1 s** (API 36), i.e. at the end of its window, still inside Doze. Control (plain `set()`): deferred (`device_idle=+14m59s484ms`), did not fire in 150 s of Doze, fired **101 s** after leaving idle: so Doze really was in force. Quotas read from `dumpsys alarm`: `allow_while_idle_quota=72`/hour, `allow_while_idle_compat_quota=7`/hour. A burst of more than a handful of inexact reminders in one hour is the thing a real device could defer; not exercised here. |
| 3 | Reboot: boot receiver reschedules, no network I/O | **PASS** (API 35 with PIN and without; API 36 with PIN), see section 3 | Alarms were 0 right after boot; after unlock `BOOT_COMPLETED` arrived, the receiver re-read the data file, rescheduled the future alarms and posted one content-free notification for the reminder that came due while the device was off; the rescheduled `r1-mid` fired **34 ms** late (API 35) / 18 ms (API 36). `LOCKED_BOOT_COMPLETED` arrives **before** unlock but the data file is **not readable then** (`FileNotFoundException`, `isUserUnlocked=false`): the plan must use `BOOT_COMPLETED` only. |
| 4 | Force-stop | **PASS (behaviour confirmed, as documented)**, OEM behaviour OWED-LIVE-PASS | See section 4. |
| 5 | Notification: runtime permission in context, content-free, private, denied path | **PASS** | See section 5. |
| 6 | Minimal permission set; PD-096 untouched | **PASS** | See section 6. |

Coverage: API 35 ran every proof. API 36 ran proofs 1 (a1, b1, defaults), 2 (exact, inexact), 3 (PIN round), 5 and 6; the other API 36 combinations were not run (time box). API 34 and the physical device were not run. Both emulators were stopped at the end.

## 1. Environment and reproduce

- Host: Windows 11, Node 24, JDK 17 toolchain via Gradle (Kotlin 2.1.20, AGP 8.12.0, Gradle 9.3.1 wrapper copied from `apps/mobile/android`), compileSdk 36, minSdk 29, targetSdk 36 (as `apps/mobile`).
- AVDs (existing SS4 AVDs, cold boot `-no-snapshot`, headless): `ss4pdf_ps35` = Android 15 / API 35 x86_64, `user/release-keys` image (no root); `ss4pdf_api36` = Android 16 / API 36 x86_64, `userdebug`. No API 34 image is installed: API 34 behaviour is **not tested** here (the exact-alarm default of "denied for apps targeting 33+" is documented for 34, observed on 35 and 36).
- Build: `./gradlew :app:assembleInexactDebug :app:assembleExactDebug :app:assembleUseexactDebug` (from this folder, `JAVA_HOME` unset). Tiers: `inexact` (POST_NOTIFICATIONS, RECEIVE_BOOT_COMPLETED), `exact` (+ SCHEDULE_EXACT_ALARM), `useexact` (+ USE_EXACT_ALARM). Package `top.dudetools.spike.alarms.<tier>`.
- Run (from `scripts/`, `SER=emulator-5554 TAG=api35`): `p1a_defaults.sh`, `p1_fire.sh`, `p1b_edge.sh`, `p2_doze.sh exact|inexact|plain`, `p3_reboot.sh r1|r2`, `p4_forcestop.sh`, `p5_notification.sh`, `p6_perms_network.sh`. Evidence lands in `results/<tag>/`; `lib.sh` holds the helpers (`MSYS_NO_PATHCONV=1` is needed under Git Bash).
- Method: `seed` writes `files/reminders.json` (a stand-in for synced reminders; each row carries a **title** containing `SECRET-TITLE` so a leak would be visible), the app schedules from that file, `am kill` makes the process dead (alarms survive; `force-stop` would cancel them), the alarm receiver logs `FIRE ... lateMs=` and posts the notification.
- Harness pitfalls found (so nobody repeats them): `am start` of a running standard activity does not deliver new extras (use `--activity-clear-task`); `uiautomator dump` leaves a stale file when it fails (delete first); a package rebooted within ~30 s of its first launch stays in the `stopped` state and receives **no** boot broadcast (`results/api35/p3_attempt1_stopped_state.txt`), so wait ~40 s after launching before a reboot test.

## 2. Proofs 1 and 2: alarms with the process dead, and Doze

| Scenario (60 s delay unless noted) | API 35 | API 36 | Basis |
|---|---|---|---|
| a1 inexact `setAndAllowWhileIdle`, no exact permission, process dead | 45,082 ms late | 45,222 ms late | `p1_fire.txt`; alarm entry `window=+44s940ms flags=0x20` |
| b1 exact `setExactAndAllowWhileIdle`, permission allowed | 142 ms | 329 ms | `exactAllowReason=permission`, `window=0` |
| e1 `auto` mode with the exact permission denied: falls back to inexact | 33,740 ms (45 s delay) | not run | `p1b_edge.txt` |
| c1 / d1 exact or alarm-clock without the permission | `SecurityException`, nothing scheduled | same code path | `p1_fire.txt`, `p1b_edge.txt` |
| Doze, exact | 136 ms | 143 ms | `p2_doze.txt` |
| Doze, inexact | 45,032 ms | 45,094 ms | `p2_doze.txt` |
| Doze, plain `set()` control | not fired in 150 s; fired 101,320 ms late after leaving idle | not run | `p2_doze.txt` |

What it means for PD-260: the **inexact fallback is genuinely usable** (a reminder arrives up to 75 % of the lead time late, which is at most about 45 s for a 60 s lead; for a lead of 8 hours the heuristic window is far wider, so an inexact reminder "at 09:00" can land well after 09:00). Say that to the owner in the settings text; exact is the only way to promise a minute. Both paths survive Doze through `...AllowWhileIdle`; a plain `set()` does not.

## 3. Proof 3: reboot, boot receiver, LOCKED_BOOT_COMPLETED

Round 1 had a PIN (credential-encrypted storage sealed until the first unlock); round 2 had none. Three reminders were seeded (due in 90 s, 300 s, 1 h), the device was rebooted while the first was due during the reboot.

Findings (round 1 = `results/api35/p3_round1_pin.txt`, API 36 = `results/api36/p3_reboot.txt`):

- Right after boot, before unlock: user state `RUNNING_LOCKED`, **0 alarms** registered for the app (AlarmManager state is lost on reboot).
- `LOCKED_BOOT_COMPLETED` was delivered to a direct-boot-aware receiver with `isUserUnlocked=false` and reading `files/reminders.json` **failed** (`FileNotFoundException`): credential-encrypted storage is not readable then, so a locked-boot receiver cannot reschedule from the data file (it would need a device-protected copy, which would put reminder data in storage that is readable before the owner unlocks: not recommended).
- `BOOT_COMPLETED` was **not** delivered while the device was locked (0 `BOOT-RECEIVER` lines after 20 s); it arrived within about 6 s of typing the PIN with `isUserUnlocked=true`. The receiver read the file, scheduled the two future reminders (`setExactAndAllowWhileIdle`) and found one **overdue-and-unfired** reminder, for which it posted one content-free notification ("1 reminder is due", ids only). The rescheduled mid reminder then fired 34 ms late (API 35) / 18 ms (API 36).
- The receiver can be `android:exported="false"`: the system's `BOOT_COMPLETED`, `MY_PACKAGE_REPLACED` and `SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED` still reached it, so the merged manifest need not gain an exported component (matters for the `mobile-native-privacy` exported-six assertion).
- The same receiver also handles `MY_PACKAGE_REPLACED`, `TIME_SET`, `TIMEZONE_CHANGED` and the exact-alarm permission-state broadcast (all system-sent). A time or time-zone change is a real reason to reschedule local-time reminders.
- A package in the `stopped` state (never launched, or force-stopped) gets **no** boot broadcast: the first attempt (reboot 20 s after the first launch, before Android persisted the launched flag) shows `stopped=true notLaunched=true` and silence at boot (`p3_attempt1_stopped_state.txt`). On both AVDs the system also delivered `LOCKED_BOOT_COMPLETED` and `BOOT_COMPLETED` to the app on the **first launch after install and after a force-stop** (so the boot receiver must be idempotent: it is).
- **No network I/O**: the spike declares no `INTERNET` permission (section 6), contains no network API, and a process with the app's uid fails to open a socket (`nc: socket ...: Operation not permitted`, exit 1) where the shell uid succeeds (exit 0); `dumpsys netstats --uid` has no entries for the app's uid (`results/api36/p6_perms_network.txt`, `results/api35/p6_perms_network.txt`).

- **Round 2, no PIN** (`results/api35/p3_reboot.txt`, second half): storage is unlocked at boot, so `LOCKED_BOOT_COMPLETED` already saw `isUserUnlocked=true` and read the data file (`ceRead=268 bytes`); `BOOT_COMPLETED` followed 4 s later, rescheduled all 3 reminders, and `r2-mid` fired 13 ms late. The reminder that was only 0.3 s in the future at reschedule time fired **4.6 s** late (`min_futurity=+5s` in `dumpsys alarm`: an alarm scheduled less than about 5 s ahead is delivered about 5 s later), which is harmless for reminders but explains a small late fire right after boot.

## 4. Proof 4: force-stop and swipe-away

See `results/api35/p4_forcestop.txt`.

- F1: `am force-stop` removed the app's alarms (1 alarm before, 0 after; the extra line counted by the script is another package) and the reminder **did not fire** when due; opening the app showed it as `[FIRED]`/overdue in the in-app list and the app-start path posted the catch-up notification ("1 reminder is due") and rescheduled. So the plan must say: **a force-stopped app delivers nothing until it is opened again**, and the in-app overdue state is the safety net (already in PD-260: "never as a lost one").
- F2: force-stop, then the app was opened again before the due time: the alarm was re-registered and fired on time with the process dead (159 ms late).
- F3: swiping the app out of Recents (`KEYCODE_APP_SWITCH` plus a swipe) killed the process (pid gone, 10 recents entries for the package before, 0 after) and **kept** the alarm registered; it fired 116 ms late with the process dead. (AOSP only: see the OEM caveat.)
- **OEM caveat, OWED-LIVE-PASS:** Samsung One UI ("Sleeping apps", "Deep sleeping apps", "Put unused apps to sleep") and other vendors' battery optimizers can force-stop or restrict an app the owner has not opened for days, and some treat a Recents swipe as force-stop. That is outside AOSP and cannot be tested on an emulator. The owner pass is in section 7.

## 5. Proof 5: the notification

API 36 (`results/api36/p5_notification.txt`); the API 35 run (`results/api35/p5_notification.txt`, record-only extract `p5_notification_record_only.txt`) gave identical results (dialog, `granted=true`, `2 reminders are due`, `vis=0`, 0 leaks, `DEEPLINK opened ids=n1,n2`, denied path with the in-app state). On API 35 the script's crash counter printed 24: all are `FATAL EXCEPTION` lines from `com.google.android.gms` (Play services on the emulator image, `NetworkCapability 37 out of range`), none from the spike package (`p5_C.crashes.txt`, 0 lines contain `top.dudetools`);

- **Permission in context:** a fresh install has `POST_NOTIFICATIONS: granted=false`; opening the reminders screen with the request extra shows the system dialog "Allow SS5 alarms spike to send you notifications?" with Allow / Don't allow; tapping Allow gave `granted=true` and `onRequestPermissionsResult=0`. (Target 33+ apps get the dialog only when they ask; the plan's "requested in context" is the right shape.)
- **Content-free:** two reminders (`SECRET-TITLE-n1 buy medication`, `...n2...`, present in `reminders.json`) came due together and produced **one** notification with `android.title=DUDE-DevTools`, `android.text=2 reminders are due`, `number=2`, public version title `Reminders`. `dumpsys notification --noredact` for the app contains neither `SECRET-TITLE`, `medication` nor `n1 buy` (3 PASS lines). The notification is on the app's own channel (importance 3).
- **Lock screen:** the notification's `vis=0`, which is `VISIBILITY_PRIVATE`, with a content-free public version (`Reminders`); the channel's `mLockscreenVisibility` read `-1000` (no override) in the dump even though the code sets it, so the per-notification visibility is what is enforced. Content-free text means `PRIVATE` plus a public version costs nothing; `SECRET` would hide the reminder entirely and is not recommended.
- **Deep link by ID:** the content intent is a `startActivity` PendingIntent to `dudetools-reminder://open?ids=n1,n2` (IDs only). Opening the shade and tapping the notification started the activity with exactly that data and logged `DEEPLINK opened ids=n1,n2`.
- **Denied path:** with `pm revoke ... POST_NOTIFICATIONS` (this kills the process; the two alarms stayed registered), the alarm fired, the receiver logged `NOTIFY skipped: POST_NOTIFICATIONS granted=false`, **0 crashes** in logcat, the process stayed alive, there were 0 notification records, and the in-app screen showed `NOTIFICATIONS OFF - reminders are shown here only`, `OVERDUE COUNT: 1` and `[FIRED] dn1 ...`. This is the in-app overdue state PD-260 asks for.

## 6. Proof 6: permission set and delta

Spike manifests (`results/manifest/permissions-*.txt`, from `aapt2 dump permissions`; the APKs have no AndroidX, so these are also the merged manifests):

| Tier | Permissions |
|---|---|
| inexact | `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED` |
| exact (owner-granted) | + `SCHEDULE_EXACT_ALARM` |
| useexact | + `USE_EXACT_ALARM` instead (granted at install) |
| All | no `INTERNET`, no `FOREGROUND_SERVICE*`, no `WAKE_LOCK`, no storage, no `ACCESS_NETWORK_STATE` (the OS view `dumpsys package` lists exactly the declared ones; `p6_perms_network.txt`) |

Delta against `apps/mobile` (current merged release set, from `tests/mobile-native-privacy.test.mjs` `EXPECTED_RELEASE_PERMISSIONS` and `plugins/with-android-privacy.cjs` `allowedPermissions`: `ACCESS_NETWORK_STATE`, `CAMERA`, `INTERNET`, `RECEIVE_BOOT_COMPLETED`, `VIBRATE`, `WAKE_LOCK`, plus the own-package `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`):

| Permission | In `apps/mobile` today | Needed by inexact tier | Needed by exact tier | Delta to add |
|---|---|---|---|---|
| `RECEIVE_BOOT_COMPLETED` | **yes** (merged from WorkManager, PD-186) | yes | yes | **none**; it is already accepted, but the reason must now also name the reminder boot receiver |
| `POST_NOTIFICATIONS` | no | yes | yes | **add** |
| `SCHEDULE_EXACT_ALARM` | no | no | yes | **add only if the exact tier ships** |
| `USE_EXACT_ALARM` | no | no | no | **do not add** (see recommendation) |
| `WAKE_LOCK` | yes (WorkManager) | no (AlarmManager holds the wakelock around `onReceive`) | no | none; nothing new |
| `FOREGROUND_SERVICE`, `INTERNET` | stripped / present for the foreground Hub client | no | no | none; the boot receiver does no network I/O |

`apps/mobile` already declares a non-exported WorkManager `RescheduleReceiver` for `BOOT_COMPLETED` (disabled by default) and a `ForceStopRunnable` receiver, so a second boot receiver is a new component but not a new permission.

**Privacy test impact (read-only analysis of `tests/mobile-native-privacy.test.mjs` and `plugins/with-android-privacy.cjs`):**

- `with-android-privacy.cjs` `allowedPermissions` and the test at "privacy plugin strips every blocked permission ... allows only the vetted set" (a sorted `deepEqual`) need `android.permission.POST_NOTIFICATIONS` added (and `android.permission.SCHEDULE_EXACT_ALARM` only for the exact tier), with the comment stating the decision and spike 1004.
- `EXPECTED_RELEASE_PERMISSIONS` in the merged-release-manifest test needs the same additions. That test is skipped when no merged release manifest exists, so the change is only enforced after `npm run mobile:prebuild` and `./gradlew :app:processReleaseManifestForPackage`.
- `EXPECTED_RELEASE_EXPORTED` (the exact six exported components) does **not** change if the reminder `AlarmReceiver` and boot receiver are `exported="false"` (proved above); every new component must state `android:exported` explicitly (the test requires it). The test's "no foreground service" and "no debug/spike component" assertions keep holding; the spike receivers must not be copied with their names containing `Spike`.
- A new local module or plugin must not use `android.permission.*` literals in a way the capture-plugin assertion rejects; add the permissions only in `with-android-privacy.cjs` (the single allowlist), and give any new module test the same "declares no permission itself" assertion the SS4 modules have.
- `SECURITY.md`/`SECURITY_ARCHITECTURE` get the recorded decision (PD-260 already says so).

## 7. Recommended amendments and owed passes

Recommended amendments (bullets for the plan; not applied):

- **PD-260 (Android):** ship the **inexact tier by default**: `POST_NOTIFICATIONS` (requested in context) + the already-present `RECEIVE_BOOT_COMPLETED`; schedule with `setAndAllowWhileIdle`; offer exact timing only as an owner opt-in that opens the system "Alarms & reminders" screen and, when `canScheduleExactAlarms()` becomes true (listen for `ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED`), reschedules with `setExactAndAllowWhileIdle`. Declare `SCHEDULE_EXACT_ALARM` only if that opt-in ships; **never declare `USE_EXACT_ALARM`** (it auto-grants the capability but Google Play restricts it to apps whose core function is an alarm clock, timer or calendar; a task and reminder app that declares it is a store-policy risk; this is policy knowledge, not something the emulator can show, so confirm against the current Play policy text before any Play submission). Always check `canScheduleExactAlarms()` first (SDK 31+; `minSdk` is 29, so guard the call), because exact and `setAlarmClock` throw `SecurityException` without it.
- **PD-260 (Android):** state that inexact means late by up to about three quarters of the lead time (45 s for a 60 s lead in the capture; wider for long leads), and that the exact tier is the only way to promise the minute. Say in the settings text which tier is active.
- **PD-260 (Android):** the boot receiver listens to `BOOT_COMPLETED` only (not `LOCKED_BOOT_COMPLETED`: credential-encrypted storage is sealed then), plus `MY_PACKAGE_REPLACED`, `TIME_SET`, `TIMEZONE_CHANGED` and the exact-alarm permission-state change; it re-reads the local replica, reschedules future reminders, posts one content-free notification for reminders that came due while the device was off, does **no** network I/O, and is `exported="false"`. Reschedule also on every app start and after each foreground sync (already the plan).
- **PD-260 (honesty):** a force-stopped app (or one the OEM put to sleep) delivers nothing until opened again; the in-app overdue state and the bell are the safety net. The settings text should say so.
- **PD-260 (notification shape):** `setVisibility(PRIVATE)` plus a content-free public version, one notification id replaced by a count, a content intent that deep-links by ID, a channel of default importance; when `POST_NOTIFICATIONS` is denied the receiver logs and the app shows the overdue state. A `notification-permission-denied` audit event is a client-to-Hub event the app would only be able to send foreground: keep it a local counter, not a background send.
- **PD-248:** reminder instants are absolute UTC; reschedule on `TIMEZONE_CHANGED` and `TIME_SET` (recomputing local-time reminders), which the spike's boot receiver already subscribes to.
- **PD-263:** Android permissions row becomes: `POST_NOTIFICATIONS` (new), `SCHEDULE_EXACT_ALARM` (new, optional, only if the exact opt-in ships), `RECEIVE_BOOT_COMPLETED` (already present via WorkManager, now also used by the reminder receiver); no `USE_EXACT_ALARM`, no `FOREGROUND_SERVICE`, no new `WAKE_LOCK`; update `allowedPermissions` and `EXPECTED_RELEASE_PERMISSIONS` as listed in section 6.
- **PD-096:** unchanged. The reminder receivers read local files and call `AlarmManager`/`NotificationManager` only.

Owed live passes (the owner's physical Android device; none were run):

1. **OEM battery optimization (Samsung One UI):** schedule a reminder 10 minutes out, close the app from Recents, lock the phone, and confirm it arrives; repeat with the app under "Sleeping apps"/"Deep sleeping apps" and after a day unopened. Record which of Recents swipe, "force stop" and the unused-app sleeping take the alarms away.
2. **Real Doze:** leave the phone on a desk overnight with an exact and an inexact reminder, and note the real delivery time of each (the emulator `force-idle` is not the real maintenance-window schedule).
3. **Exact toggle:** grant and revoke "Alarms & reminders" in Settings and confirm the app reschedules on grant and that exact reminders are gone after a revoke.
4. **Reboot with the real lock screen** (PIN and biometrics): confirm nothing fires before the first unlock and the overdue notification appears after it.
5. **Lock-screen look:** confirm the private notification shows only the generic text on the real lock screen.
6. **Notification permission dialog** on the owner's Android version, including the "Don't allow" path.
