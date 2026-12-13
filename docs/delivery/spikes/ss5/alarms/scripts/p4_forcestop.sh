#!/usr/bin/env bash
# PROOF 4: force-stop and swipe-away. `am force-stop` cancels the app's alarms (documented AOSP behaviour); opening the app reschedules them.
# Also: swiping the app out of Recents on AOSP kills the process but keeps the alarms (the common user action), to state the plan honestly.
source "$(dirname "$0")/lib.sh"
O="$OUT/p4_forcestop.txt"; : > "$O"
say() { echo "$@" | tee -a "$O"; }
t=exact; p="$(pkg exact)"
setup() { # id delay
  sh svc power stayon true; sh input keyevent KEYCODE_WAKEUP
  install_tier $t >/dev/null; sh pm grant "$p" android.permission.POST_NOTIFICATIONS; sh appops set "$p" SCHEDULE_EXACT_ALARM allow
  sh logcat -c; start_app $t --es mode exact --es seed "$1:$2" >/dev/null; sleep 2
}
say "=== F1: force-stop BEFORE the due time, then do nothing until after it ==="
setup f1 80
say "alarms before: $(alarm_entries $t 30 | grep -c 'Alarm{')"
sh am force-stop "$p"; sleep 2
say "after am force-stop: alarms=$(alarm_entries $t 30 | grep -c 'Alarm{') pid='$(pid_of $t)'"
say "(waiting 110 s, past the due time)"; sleep 110
say "FIRE lines after the due time: $(sh logcat -d -s SS5ALARM:I | grep -c 'FIRE id=f1') (0 = the reminder was silently lost until the app is opened)"
say "--- now the owner opens the app (the in-app overdue state + catch-up) ---"
start_app $t >/dev/null; sleep 3
ui_text p4_f1_ui | grep -E "OVERDUE|FIRED|PENDING|NOTIFICATIONS" | tee -a "$O"
sh logcat -d -s SS5ALARM:I | grep -E "RESCHEDULE|NOTIFY" | sed 's/^[0-9-]* //' | cut -c1-200 | tee -a "$O"
save_log p4_f1

say; say "=== F2: force-stop, then the app is opened again BEFORE the due time ==="
setup f2 150
sh am force-stop "$p"; sleep 2
say "after force-stop: alarms=$(alarm_entries $t 30 | grep -c 'Alarm{')"
sleep 20
start_app $t --es mode exact >/dev/null; sleep 3
say "after reopening the app: alarms=$(alarm_entries $t 30 | grep -c 'Alarm{')"
home; sleep 1; kill_background $t | tee -a "$O"
wait_log "FIRE id=f2" 200 | sed 's/^[0-9-]* //' | cut -c1-200 | tee -a "$O"
save_log p4_f2

say; say "=== F3: swipe the app away from Recents (AOSP) ==="
setup f3 120
sh wm size | tr -d '\r' | tee -a "$O"
W=$(sh wm size | grep -o '[0-9]*x[0-9]*' | tail -1 | cut -dx -f1); H=$(sh wm size | grep -o '[0-9]*x[0-9]*' | tail -1 | cut -dx -f2)
say "pid before: $(pid_of $t); recents task entries for the app: $(sh dumpsys activity recents | grep -c "$p")"
sh input keyevent KEYCODE_APP_SWITCH; sleep 2
sh input swipe $((W/2)) $((H*55/100)) $((W/2)) $((H/10)) 250; sleep 3
say "after swipe: pid='$(pid_of $t)' recents task entries for the app: $(sh dumpsys activity recents | grep -c "$p") alarms=$(alarm_entries $t 30 | grep -c 'Alarm{')"
home; sleep 1
wait_log "FIRE id=f3" 200 | sed 's/^[0-9-]* //' | cut -c1-200 | tee -a "$O"
save_log p4_f3
echo; echo "saved $O"
