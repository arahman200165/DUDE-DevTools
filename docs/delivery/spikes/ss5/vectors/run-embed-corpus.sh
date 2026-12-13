#!/bin/sh
L="C:/Users/arahm/AppData/Local/Temp/claude/s/302542194472/scratchpad/bench.lock"
for mv in "bge-small fp32" "bge-small int8" "minilm fp32" "minilm int8"; do
  set -- $mv
  until mkdir "$L" 2>/dev/null; do sleep 5; done
  node embed-corpus.mjs --model $1 --variant $2 --threads 8 > out/embed-$1-$2.log 2>&1
  rmdir "$L"
done
echo done
