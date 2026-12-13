set -e
apk add --no-cache build-base curl sqlite-dev >/dev/null 2>&1
mkdir -p /tmp/b && cd /tmp/b
curl -fsSL -o amal.tar.gz https://github.com/asg017/sqlite-vec/releases/download/v0.1.9/sqlite-vec-0.1.9-amalgamation.tar.gz
sha256sum amal.tar.gz; tar xzf amal.tar.gz; ls
sed -i '/^typedef u_int/d' sqlite-vec.c  # musl has no u_int8_t BSD typedefs; <stdint.h> already provides the types
gcc -fPIC -shared -O3 -I. sqlite-vec.c -o vec0.so -lm 2>&1 | tail -5
ls -l vec0.so; sha256sum vec0.so
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(':memory:',{allowExtension:true});db.loadExtension('/tmp/b/vec0.so');console.log('musl-built vec0 loaded',db.prepare('select vec_version() v').get().v);db.exec('create virtual table t using vec0(e float[4])');db.prepare('insert into t(rowid,e) values (1,?)').run(new Uint8Array(new Float32Array([1,0,0,0]).buffer));console.log(JSON.stringify(db.prepare('select rowid,distance from t where e match ? and k=1').all(new Uint8Array(new Float32Array([1,0,0,0]).buffer))))"
