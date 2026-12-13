cd /tmp && mkdir -p sv && cd sv && echo '{"name":"x","private":true}' > package.json && npm install --ignore-scripts --no-audit --no-fund sqlite-vec-linux-x64@0.1.9 >/dev/null 2>&1
ldd node_modules/sqlite-vec-linux-x64/vec0.so 2>&1 | head -8
node -e "try{process.dlopen({exports:{}}, '/tmp/sv/node_modules/sqlite-vec-linux-x64/vec0.so')}catch(e){console.log(e.message)}"
apk add --no-cache gcompat 2>&1 | tail -1
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(':memory:',{allowExtension:true});try{db.loadExtension('/tmp/sv/node_modules/sqlite-vec-linux-x64/vec0.so');console.log('gcompat loaded',db.prepare('select vec_version() v').get().v)}catch(e){console.log('gcompat FAIL',e.message)}"
