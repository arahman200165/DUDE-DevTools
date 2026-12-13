#!/bin/sh
# Runs INSIDE the container as uid 10001. env: PKG (onnxruntime-node | onnxruntime-web), PROVIDER (cpu | wasm), N (blocks, default 24), THREADS (default "1 2 4").
# /spike is the spike folder mounted read-only (models, embeddings, bundle-out/embed.cjs = the esbuild bundle of sea/entry.mjs, the same file the SEA embeds).
export HOME=/home/dude
PKG=${PKG:-onnxruntime-node}; PROVIDER=${PROVIDER:-cpu}; N=${N:-24}; THREADS=${THREADS:-"1 2 4"}
echo "== $(. /etc/os-release; echo $PRETTY_NAME) node $(node -v) arch $(uname -m) uid $(id -u) cgroup memory.max $(cat /sys/fs/cgroup/memory.max)"
mkdir -p /tmp/ort && cd /tmp/ort && echo '{"name":"x","private":true}' > package.json
npm install --ignore-scripts --no-audit --no-fund $PKG@1.31.1 2>&1 | tail -2
du -sh /tmp/ort/node_modules 2>/dev/null
echo "== load test: require('$PKG')"
node -e "const o=require('/tmp/ort/node_modules/$PKG'); console.log('loaded', Object.keys(o).length, 'exports')" 2>&1 | head -6
for variant in fp32 int8; do
  for t in $(echo $THREADS | tr "," " "); do
    echo "== run $variant threads=$t provider=$PROVIDER"
    EXP=/spike/embeddings/bge-small-$variant.f32
    node /spike/bundle-out/embed.cjs --ort-root /tmp/ort --ort-pkg $PKG --provider $PROVIDER --model-dir /spike/models/bge-small --model bge-small --variant $variant --threads $t --n $N --blocks /spike/corpus.json --expect $EXP 2>&1 | tail -3 | cut -c1-400
  done
done
echo "== cgroup: memory.peak $(cat /sys/fs/cgroup/memory.peak 2>/dev/null) bytes; events: $(tr '\n' ' ' < /sys/fs/cgroup/memory.events)"
