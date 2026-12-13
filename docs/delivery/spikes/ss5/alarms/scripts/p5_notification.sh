#!/usr/bin/env bash
# PROOF 5: the notification. (A) POST_NOTIFICATIONS requested in context (system dialog, Allow). (B) content-free payload, lock-screen visibility, deep link by ID.
# (C) denied path: no crash, in-app overdue state.
source "$(dirname "$0")/lib.sh"
O="$OUT/p5_notification.txt"; : > "$O"
say() { echo "$@" | tee -a "$O"; }
t=exact; p="$(pkg exact)"
wake() { sh svc power stayon true; sh input keyevent KEYCODE_WAKEUP; sh wm dismiss-keyguard; }
wake

say "=== A: request POST_NOTIFICATIONS in context (fresh install: not granted) ==="
install_tier $t >/dev/null; sh appops set "$p" SCHEDULE_EXACT_ALARM allow
say "before: $(sh dumpsys package $p | grep -E 'POST_NOTIFICATIONS: granted' | sed 's/^ *//' | cut -c1-70)"
start_app $t --ez requestNotif true >/dev/null; sleep 3
say "system dialog on screen:"; ui_text p5_dialog | grep -E "^(Allow|Don.t allow|Allow notifications|Allow .* to send you notifications\?)" | sed 's/^/  /' | tee -a "$O"
tap_text "Allow" p5_dialog2 | tee -a "$O"; sleep 2
say "after tapping Allow: $(sh dumpsys package $p | grep -E 'POST_NOTIFICATIONS: granted' | sed 's/^ *//' | cut -c1-70)"
sh logcat -d -s SS5ALARM:I | grep "POST_NOTIFICATIONS result" | sed 's/^[0-9-]* //' | cut -c1-160 | tee -a "$O"

say; say "=== B: two reminders due together -> ONE content-free notification (count + deep link by ID) ==="
sh logcat -c
start_app $t --es mode exact --es seed "n1:40,n2:40" >/dev/null; sleep 2
say "the data file DOES contain titles (so the test is meaningful): $(sh run-as $p cat files/reminders.json | cut -c1-330)"
kill_background $t | tee -a "$O"
wait_log "NOTIFY posted" 120 | sed 's/^[0-9-]* //' | cut -c1-200 | tee -a "$O"
sleep 2
notif_dump $t p5_notification_dump.txt | tee -a "$O"
say "--- extracted from dumpsys notification --noredact ---"
grep -E "pkg=|android.title|android.text|android.subText|android.bigText|android.infoText|android.summaryText|number=|vis=|publicVersion|importance|category=|contentIntent|lockscreenVisibility|mLockscreenVisibility" "$OUT/p5_notification_dump.txt" | sed 's/^ */  /' | cut -c1-260 | sort -u | tee -a "$O"
say "--- content assertions ---"
for needle in "SECRET-TITLE" "medication" "n1 buy" ; do
  if grep -qi "$needle" "$OUT/p5_notification_dump.txt"; then say "FAIL: notification dump contains '$needle'"; else say "PASS: notification dump does not contain '$needle'"; fi
done
grep -q "1 reminder is due\|2 reminders are due" "$OUT/p5_notification_dump.txt" && say "PASS: text is the content-free count string"
say "--- deep link: open the shade and tap the notification ---"
sh cmd statusbar expand-notifications; sleep 2
tap_text "2 reminders are due" p5_shade | tee -a "$O"; sleep 3
sh logcat -d -s SS5ALARM:I | grep -E "DEEPLINK|ACTIVITY start" | sed 's/^[0-9-]* //' | cut -c1-200 | tee -a "$O"
ui_text p5_after_tap | head -12 | tee -a "$O"
sh cmd statusbar collapse
save_log p5_B

say; say "=== C: denied path: revoke POST_NOTIFICATIONS, alarm fires, no crash, app shows overdue ==="
install_tier $t >/dev/null; sh appops set "$p" SCHEDULE_EXACT_ALARM allow
sh pm grant "$p" android.permission.POST_NOTIFICATIONS
start_app $t --es mode exact --es seed "dn1:40" >/dev/null; sleep 2
sh pm revoke "$p" android.permission.POST_NOTIFICATIONS; sleep 2
say "after pm revoke: $(sh dumpsys package $p | grep -E 'POST_NOTIFICATIONS: granted' | sed 's/^ *//' | cut -c1-70); pid='$(pid_of $t)' (revoking a runtime permission kills the process; alarms stay)"
say "alarms after revoke: $(alarm_entries $t 30 | grep -c 'Alarm{')"
sh logcat -c; home
wait_log "FIRE id=dn1" 120 | sed 's/^[0-9-]* //' | cut -c1-220 | tee -a "$O"
sleep 2; sh logcat -d -s SS5ALARM:I | grep NOTIFY | sed 's/^[0-9-]* //' | cut -c1-260 | tee -a "$O"
say "crashes in logcat: $(sh logcat -d | grep -cE 'FATAL EXCEPTION|AndroidRuntime: Process: top.dudetools')"
say "app process alive after the alarm: pid='$(pid_of $t)'"
say "notification records for the app: $(sh dumpsys notification --noredact | grep -c "NotificationRecord(.*pkg=$p")"
start_app $t >/dev/null; sleep 3
say "--- in-app state ---"; ui_text p5_denied_ui | tee -a "$O"
save_log p5_C
echo; echo "saved $O"
