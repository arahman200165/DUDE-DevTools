export HOME=/home/dude
echo "== $(. /etc/os-release; echo $PRETTY_NAME) node $(node -v)"
mkdir -p /tmp/sv && cd /tmp/sv && echo '{"name":"x","private":true}' > package.json
npm install --ignore-scripts --no-audit --no-fund sqlite-vec-linux-x64@0.1.9 2>&1 | tail -1
ls -la node_modules/sqlite-vec-linux-x64/ | tail -3; sha256sum node_modules/sqlite-vec-linux-x64/vec0.so
cat > t.cjs <<'EOT'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:', { allowExtension: true });
try { db.loadExtension('/tmp/sv/node_modules/sqlite-vec-linux-x64/vec0.so'); console.log('vec_version', db.prepare('select vec_version() v').get().v);
  db.exec('create virtual table t using vec0(e float[4])'); db.prepare('insert into t(rowid,e) values (1,?)').run(new Uint8Array(new Float32Array([1,0,0,0]).buffer)); console.log('knn', JSON.stringify(db.prepare('select rowid,distance from t where e match ? and k=1').all(new Uint8Array(new Float32Array([1,0,0,0]).buffer))));
} catch (e) { console.log('FAIL', e.message); }
EOT
node t.cjs
