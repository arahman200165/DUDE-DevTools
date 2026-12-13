#!/bin/sh
# Runs the whole timed embedding matrix, one model+variant per machine-wide bench-lock hold.
L="C:/Users/arahm/AppData/Local/Temp/claude/s/302542194472/scratchpad/bench.lock"
rm -f out/bench-matrix.jsonl
for mv in "bge-small fp32" "bge-small int8" "minilm fp32" "minilm int8"; do
  set -- $mv
  until mkdir "$L" 2>/dev/null; do sleep 5; done
  node bench-matrix.mjs --model $1 --variant $2 > out/bench-$1-$2.log 2>&1
  rmdir "$L"
done
echo done
