#!/usr/bin/env bash
# PROOF 2: Doze. Force deep idle (screen off, unplugged, `dumpsys deviceidle force-idle`) and compare how a reminder alarm behaves.
# Scenarios (each from a fresh install, app process dead, 60 s out): exact (setExactAndAllowWhileIdle, permission allowed), inexact (setAndAllowWhileIdle),
# clock (setAlarmClock), and a CONTROL "plain" (AlarmManager.set, NOT allow-while-idle) that Doze must defer until idle is left.
source "$(dirname "$0")/lib.sh"
O="$OUT/p2_doze.txt"; touch "$O"
say() { echo "$@" | tee -a "$O"; }
MAXWAIT="${MAXWAIT:-900}"
doze_on() {
  sh dumpsys battery unplug >/dev/null; sh svc power stayon false
  sh input keyevent KEYCODE_SLEEP; sleep 2
  sh dumpsys deviceidle enable deep >/dev/null
  say "force-idle: $(sh dumpsys deviceidle force-idle | tr -d '\r' | tr '\n' ' ')"
  say "deviceidle deep state: $(sh dumpsys deviceidle get deep | tr -d '\r') (light: $(sh dumpsys deviceidle get light | tr -d '\r')), screen: $(sh dumpsys power | grep -m1 mWakefulness= | tr -d '\r ')"
}
doze_off() {
  sh dumpsys deviceidle unforce >/dev/null; sh dumpsys battery reset >/dev/null; sh svc power stayon true; sh input keyevent KEYCODE_WAKEUP; sh wm dismiss-keyguard
}
scenario() { # name tier appops mode delay
  local name="$1" t="$2" ops="$3" mode="$4" delay="$5" p; p="$(pkg "$2")"
  say; say "=== Doze scenario $name: tier=$t exact-permission=$ops mode=$mode delay=${delay}s ==="
  doze_off
  install_tier "$t" >/dev/null
  sh pm grant "$p" android.permission.POST_NOTIFICATIONS
  [ "$ops" != none ] && sh appops set "$p" SCHEDULE_EXACT_ALARM "$ops"
  sh logcat -c
  start_app "$t" --es mode auto --es seed "${name}:${delay}:${mode}" >/dev/null; sleep 2
  kill_background "$t" | tee -a "$O"
  doze_on
  say "--- alarm entry while idle ---"; alarm_entries "$t" 9 | tee -a "$O"
  local start; start=$(date +%s); local fired=""
  while [ $(( $(date +%s) - start )) -lt "$MAXWAIT" ]; do
    if sh logcat -d -s SS5ALARM:I | grep -q "FIRE id=$name"; then fired=1; break; fi
    sleep 5
  done
  if [ -n "$fired" ]; then
    say "FIRED while still in Doze ($(sh dumpsys deviceidle get deep | tr -d '\r')) after $(( $(date +%s) - start ))s of waiting:"
  else
    say "NOT fired within ${MAXWAIT}s of Doze (deep=$(sh dumpsys deviceidle get deep | tr -d '\r')). Leaving idle (unforce) to see when it fires:"
    doze_off; sleep 20
  fi
  sh logcat -d -s SS5ALARM:I | grep -E "FIRE|NOTIFY" | sed 's/^[0-9-]* //' | cut -c1-200 | tee -a "$O"
  say "alarm still pending afterwards: $(alarm_entries "$t" 3 | wc -l) lines"
  save_log "p2_${name}"
  doze_off
}
sh dumpsys alarm | grep -E "allow_while_idle|min_futurity|min_interval" | sed 's/^ */  /' | tee -a "$O"
case "${1:-all}" in
  exact)   scenario dz-exact exact allow exact 60 ;;
  inexact) scenario dz-inexact exact none inexact 60 ;;
  plain)   scenario dz-plain exact allow plain 60 ;;
esac
doze_off
echo "done ${1:-all}"
