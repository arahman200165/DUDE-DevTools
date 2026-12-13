#!/usr/bin/env bash
# PROOF 1 edge cases: exact without the permission (SecurityException), and auto mode with exact denied (inexact fallback).
source "$(dirname "$0")/lib.sh"
O="$OUT/p1b_edge.txt"; : > "$O"
say() { echo "$@" | tee -a "$O"; }
sh svc power stayon true; sh input keyevent KEYCODE_WAKEUP
say "=== d1: tier=inexact (no exact permission declared), mode=exact-force (setExactAndAllowWhileIdle called anyway) ==="
install_tier inexact >/dev/null; sh logcat -c
start_app inexact --es mode auto --es seed "d1:30:exact-force" >/dev/null; sleep 3
sh logcat -d -s SS5ALARM:I | grep "SCHEDULE(app-start)" | sed 's/^[0-9-]* //' | cut -c1-330 | tee -a "$O"
say "alarms registered: $(alarm_entries inexact 30 | grep -c 'Alarm{')"
say; say "=== e1: tier=exact, permission denied, mode=auto (the PD-260 default: inexact unless exact was granted) ==="
p=$(pkg exact); install_tier exact >/dev/null; sh pm grant "$p" android.permission.POST_NOTIFICATIONS; sh appops set "$p" SCHEDULE_EXACT_ALARM deny; sh logcat -c
start_app exact --es mode auto --es seed "e1:45" >/dev/null; sleep 2
alarm_entries exact 12 | grep -E "Alarm\{|window=|exactAllow" | tee -a "$O"
kill_background exact | tee -a "$O"
wait_log "FIRE id=e1" 120 | sed 's/^[0-9-]* //' | cut -c1-200 | tee -a "$O"
sh logcat -d -s SS5ALARM:I | grep -E "SCHEDULE\(app-start\)|NOTIFY" | sed 's/^[0-9-]* //' | cut -c1-220 | tee -a "$O"
save_log p1b
