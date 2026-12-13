#!/bin/sh
# Runs the Linux musl whisper-cli in a container with the Hub's runtime base, a 512 MB memory cap (no swap) and records cgroup peak memory.
# usage: sh scripts/docker-run.sh <model> <audio-in-corpus> <threads> <label> [extra whisper args...]
# Run under: bash with-bench-lock.sh sh scripts/docker-run.sh ...  (the wrapper owns the machine-wide lock).
set -e
M="$1"; A="$2"; T="$3"; L="$4"; shift 4
W="$(pwd -W 2>/dev/null || pwd)"; export MSYS_NO_PATHCONV=1
mkdir -p out/docker
CN="ss5-transcription-$L"
S=$(date +%s%N)
set +e
docker run --name "$CN" --memory 512m --memory-swap 512m -v "$W/models:/data/models:ro" -v "$W/corpus:/data/corpus:ro" -v "$W/out/docker:/data/out" \
  ss5-transcription-runtime sh -c "/opt/dude-devtools-hub/whisper/whisper-cli -m /data/models/ggml-$M.bin -f /data/corpus/$A -t $T -oj -of /data/out/$L $* > /data/out/$L.out.txt 2> /data/out/$L.err.txt; echo exit=\$? > /data/out/$L.exit; cat /sys/fs/cgroup/memory.peak > /data/out/$L.peak; cat /sys/fs/cgroup/memory.max > /data/out/$L.max"
RC=$?
E=$(date +%s%N)
set -e
OOM=$(docker inspect -f '{{.State.OOMKilled}}' "$CN"); EC=$(docker inspect -f '{{.State.ExitCode}}' "$CN")
docker rm "$CN" >/dev/null
echo "{\"label\":\"$L\",\"model\":\"$M\",\"audio\":\"$A\",\"threads\":$T,\"dockerExit\":$EC,\"oomKilled\":$OOM,\"wallMs\":$(( (E - S) / 1000000 )),\"cgroupPeakBytes\":\"$(cat out/docker/$L.peak 2>/dev/null)\",\"cgroupMax\":\"$(cat out/docker/$L.max 2>/dev/null)\",\"inner\":\"$(cat out/docker/$L.exit 2>/dev/null)\"}" | tee -a out/docker/results.jsonl
