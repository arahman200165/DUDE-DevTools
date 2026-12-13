#!/usr/bin/env bash
# Shared helpers for the SS5 alarms spike scripts. Usage: SER=emulator-5554 TAG=api35 ./pN_*.sh
# Only ever talks to $SER (never to a physical device that may also be attached).
export MSYS_NO_PATHCONV=1
SDK="${ANDROID_HOME:-/c/Users/arahm/AppData/Local/Android/Sdk}"
export PATH="$PATH:$SDK/platform-tools:$SDK/emulator:$SDK/build-tools/36.0.0"
SER="${SER:-emulator-5554}"
TAG="${TAG:-api35}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -W)"
OUT="$HERE/results/$TAG"
mkdir -p "$OUT"
BASE=top.dudetools.spike.alarms
ACT=top.dudetools.spike.alarms.MainActivity

a() { adb -s "$SER" "$@"; }
sh() { a shell "$@"; }
apk() { echo "$HERE/app/build/outputs/apk/$1/debug/app-$1-debug.apk"; }
pkg() { echo "$BASE.$1"; }

# fresh install of a tier; grants nothing (fresh-install defaults), pm clear state
install_tier() {
  local t="$1"
  a uninstall "$(pkg "$t")" >/dev/null 2>&1
  a install -r "$(apk "$t")" 2>&1 | tail -1
}

now_ms() { sh date +%s%3N | tr -d '\r'; }
ts() { date +%H:%M:%S; }

# start the activity with extra args, e.g. start_app $t --es seed "a:60:exact"
start_app() { local t="$1"; shift; sh am start -W --activity-clear-task -n "$(pkg "$t")/$ACT" "$@" 2>&1 | grep -E "Status|Error|Warning" | tr -d '\r'; }
home() { sh input keyevent KEYCODE_HOME; }
pid_of() { sh pidof "$(pkg "$1")" 2>/dev/null | tr -d '\r'; }
kill_app() { sh am kill "$(pkg "$1")"; }

# wait until logcat has a line matching $1 (extended regex) or $2 seconds pass; prints the matching line(s) or TIMEOUT
wait_log() {
  local pat="$1" max="${2:-120}" i=0
  while [ $i -lt $max ]; do
    if a logcat -d -s SS5ALARM:I | grep -Eq "$pat"; then a logcat -d -s SS5ALARM:I | grep -E "$pat"; return 0; fi
    sleep 3; i=$((i+3))
  done
  echo "TIMEOUT after ${max}s waiting for /$pat/"; return 1
}

save_log() { a logcat -d -s SS5ALARM:I > "$OUT/$1.logcat.txt"; a logcat -d | grep -E "FATAL EXCEPTION|AndroidRuntime" > "$OUT/$1.crashes.txt" || true; }
alarm_dump() { sh dumpsys alarm | grep -F -B1 -A6 "$(pkg "$1")" | grep -E "RTC|ELAPSED|tag=|type|origWhen|window|flags|PendingIntent|$(pkg "$1")" | head -${2:-40}; }
alarm_count() { sh dumpsys alarm | grep -c "Batch\{.*\}\|$(pkg "$1")" >/dev/null; sh dumpsys alarm | grep -E "^\s+(RTC|ELAPSED)(_WAKEUP)? #[0-9]+: Alarm\{.*$(pkg "$1")" | wc -l; }
ui_text() { # dump UI, save xml, print its text attributes (newlines decoded)
  local n=0; sh rm -f /sdcard/ui.xml   # a failed dump leaves a stale file otherwise
  while [ $n -lt 5 ]; do sh uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; sh test -s /sdcard/ui.xml && break; n=$((n+1)); sleep 1; done
  a pull /sdcard/ui.xml "$OUT/$1.xml" >/dev/null 2>&1
  grep -o 'text="[^"]*"' "$OUT/$1.xml" | sed 's/^text="//; s/"$//; s/&#10;/\n/g'
}
wait_boot() { # wait for the device to finish booting
  a wait-for-device; local i=0
  while [ "$(sh getprop sys.boot_completed | tr -d '\r')" != "1" ] && [ $i -lt 240 ]; do sleep 2; i=$((i+2)); done
  echo "sys.boot_completed after ~${i}s of polling"
}

# Content of the posted notification of tier $1 (unredacted), saved to $OUT/$2
notif_dump() {
  local p; p="$(pkg "$1")"
  sh dumpsys notification --noredact | awk -v p="pkg=$p" '/NotificationRecord\(/ { match($0, /^ */); ind = RLENGTH; on = index($0, p) > 0; if (on) { print; next } } on { match($0, /^ */); if (RLENGTH <= ind) on = 0; else print }' > "$OUT/$2"
  wc -l < "$OUT/$2" | tr -d ' ' | sed 's/$/ lines saved/'
}
alarm_entries() { sh dumpsys alarm | grep -A7 "Alarm{.*$(pkg "$1")" | grep -vE "^--$" | head -${2:-24}; }
top_activity() { sh dumpsys activity activities | grep -m1 topResumedActivity | sed 's/^ *//'; }
# Put the app in the background with its process dead (alarms survive am kill; force-stop would cancel them).
kill_background() {
  local t="$1"; home; sleep 2; kill_app "$t"; sleep 2
  local pid; pid="$(pid_of "$t")"
  if [ -n "$pid" ]; then sh run-as "$(pkg "$t")" kill -9 "$pid"; sleep 2; pid="$(pid_of "$t")"; fi
  echo "process after kill: pid='${pid}' (empty = dead)"
}

# Tap the centre of the first UI node whose text attribute equals $1 (uses a fresh uiautomator dump saved as $OUT/$2.xml)
tap_text() {
  ui_text "$2" >/dev/null
  local b; b="$(grep -o "text=\"$1\"[^>]*bounds=\"\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]\"" "$OUT/$2.xml" | head -1 | grep -o 'bounds="[^"]*"' | grep -o '[0-9]*' | tr '\n' ' ')"
  [ -z "$b" ] && { echo "tap_text: '$1' not found"; return 1; }
  set -- $b
  local x=$(( ($1 + $3) / 2 )) y=$(( ($2 + $4) / 2 ))
  sh input tap $x $y; echo "tapped '$1' at $x,$y"
}
