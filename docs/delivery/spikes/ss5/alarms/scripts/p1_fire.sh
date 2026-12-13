#!/usr/bin/env bash
# PROOF 1: a local alarm scheduled from a local data file fires with the app NOT in the foreground and its PROCESS DEAD.
# Scenarios: (a) inexact setAndAllowWhileIdle, (b) exact setExactAndAllowWhileIdle after the owner "grants" SCHEDULE_EXACT_ALARM,
# (c) setAlarmClock (needs no permission), (d) exact without the permission (SecurityException?), (e) auto mode with exact denied (fallback).
source "$(dirname "$0")/lib.sh"
O="$OUT/p1_fire.txt"; : > "$O"
say() { echo "$@" | tee -a "$O"; }
scenario() { # name tier appops(allow|deny|none) mode delay_s
  local name="$1" t="$2" ops="$3" mode="$4" delay="$5" p; p="$(pkg "$2")"
  say; say "=== scenario $name: tier=$t SCHEDULE_EXACT_ALARM=$ops mode=$mode delay=${delay}s ==="
  install_tier "$t" >/dev/null
  sh pm grant "$p" android.permission.POST_NOTIFICATIONS
  [ "$ops" != none ] && sh appops set "$p" SCHEDULE_EXACT_ALARM "$ops"
  sh logcat -c
  start_app "$t" --es mode auto --es seed "${name}:${delay}:${mode}" | tee -a "$O"
  sleep 2
  say "--- alarm registered with AlarmManager (dumpsys alarm) ---"; alarm_entries "$t" 12 | tee -a "$O"
  kill_background "$t" | tee -a "$O"
  say "foreground now: $(top_activity)"
  say "--- waiting for the alarm (process is dead) ---"
  wait_log "FIRE id=$name" $((delay + 150)) | tee -a "$O"
  sleep 2
  say "process now: pid='$(pid_of "$t")' (new pid = the alarm restarted the app process)"
  notif_dump "$t" "p1_${name}_notification.txt" | tee -a "$O"
  save_log "p1_${name}"
  grep -E "SCHEDULE|FIRE|NOTIFY" "$OUT/p1_${name}.logcat.txt" | sed 's/^[0-9-]* //' | cut -c1-210 | tee -a "$O"
}
scenario a1 exact none inexact 60
scenario b1 exact allow exact 60
scenario c1 inexact none clock 60
scenario d1 inexact none exact-force 30
scenario e1 exact deny auto 60
echo; echo "saved $O"
