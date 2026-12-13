export HOME=/home/dude
PKG=${PKG:-onnxruntime-node}
echo "== $(. /etc/os-release; echo $PRETTY_NAME) node $(node -v) $(uname -m) libc: $(ldd --version 2>&1 | head -1)"
mkdir -p /tmp/ort && cd /tmp/ort && echo '{"name":"x","private":true}' > package.json
npm install --ignore-scripts --no-audit --no-fund $PKG@1.31.1 2>&1 | tail -1
node -e "const o=require('/tmp/ort/node_modules/$PKG'); console.log('loaded ok', Object.keys(o).length)" 2>&1 | head -8
