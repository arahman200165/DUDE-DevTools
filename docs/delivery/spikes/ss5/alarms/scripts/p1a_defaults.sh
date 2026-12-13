#!/usr/bin/env bash
# Proof 1/6 prerequisite: what do SCHEDULE_EXACT_ALARM and USE_EXACT_ALARM do by default on a FRESH install of each tier?
source "$(dirname "$0")/lib.sh"
O="$OUT/p1a_defaults.txt"; : > "$O"
say() { echo "$@" | tee -a "$O"; }
say "device: $(sh getprop ro.product.model | tr -d '\r') sdk=$(sh getprop ro.build.version.sdk | tr -d '\r') release=$(sh getprop ro.build.version.release | tr -d '\r') fingerprint=$(sh getprop ro.build.fingerprint | tr -d '\r')"
for t in inexact exact useexact; do
  say; say "=== tier $t (fresh install) ==="
  install_tier $t | tee -a "$O"
  p=$(pkg $t)
  say "--- install-time permission state (dumpsys package) ---"
  sh dumpsys package "$p" | grep -E "android.permission.(POST_NOTIFICATIONS|RECEIVE_BOOT_COMPLETED|SCHEDULE_EXACT_ALARM|USE_EXACT_ALARM)(: granted| *$)" | sed 's/^ */  /' | tee -a "$O"
  say "--- appops ---"
  for op in SCHEDULE_EXACT_ALARM; do say "  $op: $(sh appops get "$p" $op | tr -d '\r' | tr '\n' ' ')"; done
  start_app $t --es mode auto >/dev/null; sleep 2
  say "--- app's own view ---"
  ui_text "p1a_ui_${t}_default" | grep -E "canSchedule|notifications enabled" | tee -a "$O"
  if [ $t = exact ]; then
    sh appops set "$p" SCHEDULE_EXACT_ALARM allow; sleep 1
    say "--- after: appops set SCHEDULE_EXACT_ALARM allow (simulates the Settings toggle) ---"
    say "  SCHEDULE_EXACT_ALARM: $(sh appops get "$p" SCHEDULE_EXACT_ALARM | tr -d '\r')"
    start_app $t >/dev/null; sleep 5
    ui_text "p1a_ui_${t}_allowed" | grep -E "canSchedule" | tee -a "$O"
    sh appops set "$p" SCHEDULE_EXACT_ALARM deny; sleep 1
    say "--- after: appops set SCHEDULE_EXACT_ALARM deny ---"
    say "  SCHEDULE_EXACT_ALARM: $(sh appops get "$p" SCHEDULE_EXACT_ALARM | tr -d '\r')"
    start_app $t >/dev/null; sleep 5
    ui_text "p1a_ui_${t}_denied" | grep -E "canSchedule" | tee -a "$O"
    sh appops set "$p" SCHEDULE_EXACT_ALARM default
  fi
done
echo; echo "saved $O"
