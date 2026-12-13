#!/usr/bin/env bash
# PROOF 3/6: permission set per tier, no INTERNET / FOREGROUND_SERVICE / WAKE_LOCK, no network code, and per-uid network counters of the boot-receiver app.
source "$(dirname "$0")/lib.sh"
O="$OUT/p6_perms_network.txt"; : > "$O"
say() { echo "$@" | tee -a "$O"; }
for t in inexact exact useexact; do
  say "=== $t: aapt2 dump permissions (the APK's merged manifest; no AndroidX, so nothing is merged in) ==="
  aapt2 dump permissions "$(apk $t)" | tee -a "$O"
done
say; say "=== source grep: any network or foreground-service API in the spike code? ==="
n=$(grep -rnE "java\.net|HttpURLConnection|okhttp|Socket|URL\(|ForegroundService|startForeground|WakeLock|WorkManager|FirebaseMessaging" "$HERE/app/src" --include=*.kt --include=*.xml | grep -v "Uri.parse" | wc -l | tr -d ' ')
say "matches: $n (0 expected)"
say; say "=== requested + granted permissions as the OS sees them (installed tier exact) ==="
p="$(pkg exact)"
sh dumpsys package "$p" | sed -n '/requested permissions:/,/User 0:/p' | sed 's/^ */  /' | tee -a "$O"
say; say "=== INTERNET / FOREGROUND / WAKE_LOCK in the OS view: $(sh dumpsys package "$p" | grep -cE 'INTERNET|FOREGROUND_SERVICE|WAKE_LOCK') (0 expected) ==="
uid=$(sh run-as "$p" id -u | tr -d '\r')
say "uid=$uid"
say "--- netstats (dumpsys netstats --uid) lines mentioning the uid: $(sh dumpsys netstats --uid | grep -cE "uid=$uid( |$)") ---"
sh dumpsys netstats --uid | grep -E "uid=$uid( |$)" | head -5 | tee -a "$O"
say "--- can a process with the app's uid open a socket? (no INTERNET permission => no 'inet' group => EACCES) ---"
say "app uid:   $(a shell "run-as $p nc -w 3 1.1.1.1 53 </dev/null 2>&1; echo exit=\$?" | tr '\r\n' '  ')"
say "control (shell uid, has INTERNET): $(a shell "nc -w 3 1.1.1.1 53 </dev/null 2>&1; echo exit=\$?" | tr '\r\n' '  ')"
