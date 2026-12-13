#!/usr/bin/env bash
# Usage: bash with-bench-lock.sh <command> [args...]
# Runs ONE timing-sensitive command in the foreground while holding the machine-wide benchmark lock.
# Waits at most 15 minutes for the lock (then exits 75 without running anything), always releases the
# lock on exit/interrupt, and never leaves a background loop behind.
LOCK="C:/Users/arahm/AppData/Local/Temp/claude/s/302542194472/scratchpad/bench.lock"
deadline=$((SECONDS + 900))
until mkdir "$LOCK" 2>/dev/null; do
  if [ $SECONDS -ge $deadline ]; then echo "with-bench-lock: timed out waiting for the lock" >&2; exit 75; fi
  sleep 5
done
trap 'rmdir "$LOCK" 2>/dev/null' EXIT INT TERM HUP
"$@"
