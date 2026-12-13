#!/usr/bin/env bash
# PROOF 3: reboot. Alarms do not survive a reboot; RECEIVE_BOOT_COMPLETED + a receiver that re-reads the local data file reschedules them.
# Round 1: device has a PIN (credential-encrypted storage sealed until the first unlock): what does LOCKED_BOOT_COMPLETED / BOOT_COMPLETED see?
# Round 2: no PIN (storage unlocked at boot).
source "$(dirname "$0")/lib.sh"
O="$OUT/p3_reboot.txt"; touch "$O"
say() { echo "$@" | tee -a "$O"; }
t=exact; p="$(pkg exact)"
user_state() { sh dumpsys user | grep -m1 -E "State: RUNNING" | tr -d '\r' | sed 's/^ *//'; }
reboot_and_wait() {
  a reboot; sleep 8
  local i=0
  until [ "$(sh getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] || [ $i -ge 300 ]; do sleep 3; i=$((i+3)); done
  say "booted (sys.boot_completed=1) ~$((i+8))s after the reboot command"
}
round() { # label pin(yes|no)
  local label="$1" pin="$2"
  say; say "############ ROUND $label (PIN=$pin) ############"
  sh svc power stayon true; sh input keyevent KEYCODE_WAKEUP
  for o in inexact useexact; do a uninstall "$(pkg $o)" >/dev/null 2>&1; done
  install_tier $t >/dev/null
  sh pm grant "$p" android.permission.POST_NOTIFICATIONS; sh appops set "$p" SCHEDULE_EXACT_ALARM allow
  sh locksettings clear --old 1234 >/dev/null 2>&1
  [ "$pin" = yes ] && say "set PIN: $(sh locksettings set-pin 1234 | tr -d '\r')"
  start_app $t --es mode exact --es seed "${label}-soon:90,${label}-mid:300,${label}-late:3600" >/dev/null; sleep 3
  home
  # package-restrictions (the "launched, not stopped" flag) is persisted lazily: reboot too soon after the first launch loses it and the app stays STOPPED, which gets no boot broadcast (attempt 1)
  sleep 40; say "package state before reboot: $(sh dumpsys package $p | grep -o "stopped=[a-z]* notLaunched=[a-z]*")"
  say "--- before reboot: alarms registered ($(date +%H:%M:%S) host time) ---"
  alarm_entries $t 30 | grep -E "Alarm\{|origWhen" | tee -a "$O"
  say "reminders.json before reboot (credential-encrypted app storage): $(sh run-as "$p" cat files/reminders.json | cut -c1-400)"
  say "reboot now"
  reboot_and_wait
  say "--- immediately after boot, before any unlock ---"
  say "user state: $(user_state)   screen/keyguard: $(sh dumpsys window | grep -m1 -E 'mDreamingLockscreen|isKeyguardShowing' | tr -d '\r' | sed 's/^ *//')"
  say "alarms for the app right after boot: $(alarm_entries $t 30 | grep -c 'Alarm{') (expected 0: AlarmManager state is lost on reboot)"
  save_log "p3_${label}_preunlock"
  sh logcat -d -s SS5ALARM:I | sed 's/^[0-9-]* //' | cut -c1-230 | tee -a "$O"
  if [ "$pin" = yes ]; then
    sleep 20
    say "--- 20 s later, still locked: user state $(user_state); BOOT-RECEIVER lines so far: $(sh logcat -d -s SS5ALARM:I | grep -c BOOT-RECEIVER) ---"
    sh input keyevent KEYCODE_WAKEUP; sleep 1; sh input swipe 540 2000 540 500 300; sleep 1
    sh input text 1234; sleep 1; sh input keyevent 66
    say "typed the PIN at $(date +%H:%M:%S)"
  fi
  wait_log "BOOT-RECEIVER action=android.intent.action.BOOT_COMPLETED" 120 | sed 's/^[0-9-]* //' | cut -c1-230 | tee -a "$O"
  sleep 3
  say "user state: $(user_state)"
  say "--- after unlock: log, alarms re-registered ---"
  save_log "p3_${label}_postunlock"
  sh logcat -d -s SS5ALARM:I | sed 's/^[0-9-]* //' | cut -c1-230 | tee -a "$O"
  alarm_entries $t 40 | grep -E "Alarm\{|origWhen" | tee -a "$O"
  notif_dump $t "p3_${label}_notification.txt" | tee -a "$O"
  grep -E "android.title=|android.text=|number=" "$OUT/p3_${label}_notification.txt" | head -5 | tee -a "$O"
  say "--- waiting for ${label}-mid (rescheduled by the boot receiver) ---"
  wait_log "FIRE id=${label}-mid" 450 | sed 's/^[0-9-]* //' | cut -c1-230 | tee -a "$O"
  save_log "p3_${label}_final"
}
case "${1:-all}" in
  r1) : > "$O"; round r1 yes ;;
  r2) round r2 no ;;
esac
echo "done ${1:-all}"
