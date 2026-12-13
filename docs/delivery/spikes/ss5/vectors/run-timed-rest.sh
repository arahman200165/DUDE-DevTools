#!/bin/sh
# The remaining timed steps, each in its own hold of the machine-wide bench lock.
L="C:/Users/arahm/AppData/Local/Temp/claude/s/302542194472/scratchpad/bench.lock"
locked() { until mkdir "$L" 2>/dev/null; do sleep 5; done; "$@"; rc=$?; rmdir "$L"; return $rc; }
locked node sea/run-sea.mjs --n 40 > out/sea-run.log 2>&1
locked ./docker-scripts/run.sh node:24-alpine alpine-wasm PKG=onnxruntime-web PROVIDER=wasm THREADS=1,2,4 N=24 > /dev/null 2>&1
locked ./docker-scripts/run.sh node:24-slim slim-native PKG=onnxruntime-node PROVIDER=cpu THREADS=1,2,4 N=24 > /dev/null 2>&1
node recall-real.mjs > out/recall-real.log 2>&1
for v in float int8 int8unit bit float-cos; do
  extra="--keep"; [ "$v" = float ] && extra="--keep --vacuum"
  locked node vec-scale.mjs --variant $v $extra > out/scale-$v.log 2>&1
done
locked node fts-fusion.mjs --variant int8 --build > out/hybrid-int8.log 2>&1
locked node fts-fusion.mjs --variant float > out/hybrid-float.log 2>&1
echo done
