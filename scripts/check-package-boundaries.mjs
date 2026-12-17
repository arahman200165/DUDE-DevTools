import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { files, source, imports, resolveImport, hostReasons } from './phase31a-inventory.mjs';
const failures=[];
// Node-only packages: exempt from the portable (no Node built-ins / host globals) rules; never consumed by web or portable packages.
const nodeOnly=new Set(['collab-protocol','sqlite-store','agent-pipe']);
// Browser-only packages: may use document/window (the editor), but never Node built-ins, and only apps/web (and the mobile WebView bundle) may consume them.
const browserOnly=new Set(['savesphere-editor']);
// Browser-only directories inside an otherwise portable package: DOM allowed (never Node built-ins); no other file of the package may import them, so Node code that takes the package never pulls the DOM or pdf.js (Milestone 977).
const browserOnlyDirs=[['savesphere-pdf','src/viewer/'],['savesphere-canvas','src/engine/']];
const inBrowserOnlyDir=(pkg,file)=>browserOnlyDirs.some(([p,d])=>p===pkg&&file.replaceAll('\\','/').includes(`packages/${p}/${d}`));
for(const app of ['web','desktop','collab-relay','device-agent','hub']){
 const manifest=JSON.parse(readFileSync(`apps/${app}/package.json`,'utf8'));
 const declared={...manifest.dependencies,...manifest.devDependencies};
 for(const file of files(`apps/${app}`).filter(f=>f.endsWith('.ts')&&!/[\\/](dist|node_modules)[\\/]/.test(f))){
  for(const imp of imports(source(file))){
   if(app==='web'&&(imp.text==='node:sqlite'||imp.text==='sqlite'))failures.push(`${file}: web must not import ${imp.text}`);
   if(app==='hub'&&imp.text.startsWith('.')&&path.relative('apps/hub',path.resolve(path.dirname(file),imp.text)).startsWith('..'))failures.push(`${file}: hub must not import outside apps/hub (${imp.text})`);
   if(imp.text.startsWith('.')||imp.text.startsWith('node:'))continue;
   const name=imp.text.startsWith('@')?imp.text.split('/').slice(0,2).join('/'):imp.text.split('/')[0];
   if(name!==manifest.name&&!declared[name])failures.push(`${file}: undeclared application dependency ${name}`);
   if(app==='device-agent'&&(name==='electron'||name.startsWith('@angular/')))failures.push(`${file}: device-agent must not import ${imp.text}`);
   if(app==='device-agent'&&!['@dude-devtools/persistence','@dude-devtools/sync','@dude-devtools/contracts','@dude-devtools/domain','@dude-devtools/shared-types','@dude-devtools/sqlite-store','@dude-devtools/agent-pipe','@dude-devtools/api-client','@dude-devtools/savesphere','@dude-devtools/savesphere-formula','@dude-devtools/savesphere-srs','@dude-devtools/device-agent'].includes(name)&&name.startsWith('@dude-devtools/'))failures.push(`${file}: device-agent may only depend on persistence, sync, contracts, domain, shared-types, sqlite-store, agent-pipe, api-client, savesphere, savesphere-formula, savesphere-srs (${imp.text})`);
   if(app==='hub'&&(name==='electron'||name.startsWith('@angular/')||['@dude-devtools/web','@dude-devtools/desktop','@dude-devtools/device-agent'].includes(name)))failures.push(`${file}: hub must not import ${imp.text}`);
   if((app==='web'||app==='device-agent'||app==='desktop')&&name==='@dude-devtools/hub')failures.push(`${file}: ${app} must not import @dude-devtools/hub`);
   if(app==='web'&&(imp.text.startsWith('@dude-devtools/sqlite-store')||imp.text.startsWith('@dude-devtools/agent-pipe')))failures.push(`${file}: web must not import ${imp.text}`);
   if(app==='web'&&(imp.text.startsWith('@dude-devtools/device-agent')))failures.push(`${file}: web must not import ${imp.text}`);
   if(name==='@dude-devtools/collab-doc'&&app!=='hub'&&app!=='web')failures.push(`${file}: only hub and web may import @dude-devtools/collab-doc (${imp.text})`);
   if(name==='@dude-devtools/savesphere-doc'&&app!=='hub'&&app!=='web')failures.push(`${file}: only hub and web may import @dude-devtools/savesphere-doc (${imp.text})`);
   if(name==='@dude-devtools/savesphere-ink'&&app!=='hub'&&app!=='web')failures.push(`${file}: only hub and web may import @dude-devtools/savesphere-ink (${imp.text})`);
   if(name==='@dude-devtools/savesphere-ai'&&app!=='hub'&&app!=='web')failures.push(`${file}: only hub and web may import @dude-devtools/savesphere-ai (${imp.text})`);
   if(name==='@dude-devtools/savesphere-canvas'&&app!=='hub'&&app!=='web')failures.push(`${file}: only hub and web may import @dude-devtools/savesphere-canvas (${imp.text})`);
   if(name==='@dude-devtools/savesphere-pdf'&&app!=='hub'&&app!=='web')failures.push(`${file}: only hub and web may import @dude-devtools/savesphere-pdf (${imp.text})`);
   if(imp.text.startsWith('@dude-devtools/savesphere-pdf/')&&/^@dude-devtools\/savesphere-pdf\/(viewer|\*)(\/|$)/.test(imp.text)&&app!=='web')failures.push(`${file}: only web may import the browser-only @dude-devtools/savesphere-pdf/viewer entry (${imp.text})`);
   if(imp.text.startsWith('@dude-devtools/savesphere-canvas/')&&/^@dude-devtools\/savesphere-canvas\/engine(\/|$)/.test(imp.text)&&app!=='web')failures.push(`${file}: only web may import the browser-only @dude-devtools/savesphere-canvas/engine entry (${imp.text})`);
   if(name==='@cantoo/pdf-lib'&&(app!=='hub'||!file.replaceAll('\\','/').includes('apps/hub/src/savesphere/pdf-export/')))failures.push(`${file}: @cantoo/pdf-lib (the annotated-copy export, Milestone 980) may be imported only by apps/hub/src/savesphere/pdf-export/`);
   if(name==='tesseract.js-core'&&(app!=='hub'||!file.replaceAll('\\','/').includes('apps/hub/src/savesphere/recognition/')))failures.push(`${file}: tesseract.js-core (the Tesseract OCR core, Milestone 985) may be imported only by apps/hub/src/savesphere/recognition/`);
   if(name==='@napi-rs/canvas'&&(app!=='hub'||!file.replaceAll('\\','/').includes('apps/hub/src/savesphere/recognition/')))failures.push(`${file}: @napi-rs/canvas (the native canvas of the PDF page renderer, Milestone 986) may be loaded only by apps/hub/src/savesphere/recognition/`);
   if((name==='onnxruntime-node'||name==='onnxruntime-common'||name==='@huggingface/tokenizers')&&(app!=='hub'||!file.replaceAll('\\','/').includes('apps/hub/src/savesphere/ai/embeddings/')))failures.push(`${file}: ${name} (the local embedding runtime, Milestone 1028) may be loaded only by apps/hub/src/savesphere/ai/embeddings/`);
   if(name==='@dude-devtools/savesphere-editor'&&app!=='web')failures.push(`${file}: only web may import browser-only @dude-devtools/savesphere-editor (${imp.text})`);
  }
 }
}
for(const pkg of readdirSync('packages',{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>entry.name)){
 const manifest=JSON.parse(readFileSync(`packages/${pkg}/package.json`,'utf8'));const declared={...manifest.dependencies,...manifest.devDependencies};
 if(pkg==='savesphere-formula'&&Object.keys(manifest.dependencies??{}).length)failures.push(`packages/savesphere-formula: the formula engine (PD-245) must have no runtime dependencies (${Object.keys(manifest.dependencies).join(', ')})`);
 for(const file of files(`packages/${pkg}/src`).filter(f=>f.endsWith('.ts'))){
  const isTest=file.endsWith('.spec.ts');
  const sf=source(file);
  for(const imp of imports(sf)){
   const s=imp.text;
   if(/^(@angular\/|electron$)/.test(s))failures.push(`${file}: framework import ${s}`);
   if(!isTest&&!nodeOnly.has(pkg)&&(s.startsWith('node:')||['fs','path','os','stream','crypto','buffer','util','events','http','https','net','tls','worker_threads','child_process','module','zlib'].includes(s)))failures.push(`${file}: Node-only import ${s}`);
   if(s.startsWith('.')){const dep=resolveImport(path.resolve(file),s.replace(/\.js$/,'.ts'));if(dep&&dep.includes(path.sep+'apps'+path.sep))failures.push(`${file}: application import ${s}`);}
   else if(!s.startsWith('node:')){const name=s.startsWith('@')?s.split('/').slice(0,2).join('/'):s.split('/')[0];if(name!==manifest.name&&!declared[name])failures.push(`${file}: undeclared dependency ${name}`);}
   if(s.startsWith('.')&&!inBrowserOnlyDir(pkg,file)&&!isTest){const dep=path.resolve(path.dirname(file),s);if(inBrowserOnlyDir(pkg,dep+'/'))failures.push(`${file}: portable code imports the browser-only viewer directory (${s})`);}
   if(s.startsWith('@dude-devtools/hub'))failures.push(`${file}: portable package imports @dude-devtools/hub`);
   if(pkg!=='sqlite-store'&&s.startsWith('@dude-devtools/sqlite-store'))failures.push(`${file}: portable package imports Node-only ${s}`);
   if(pkg!=='agent-pipe'&&s.startsWith('@dude-devtools/agent-pipe'))failures.push(`${file}: portable package imports Node-only ${s}`);
   if(pkg!=='collab-doc'&&s.startsWith('@dude-devtools/collab-doc'))failures.push(`${file}: package imports app-only ${s}`);
   if(pkg!=='savesphere-doc'&&pkg!=='savesphere-editor'&&pkg!=='savesphere-pdf'&&s.startsWith('@dude-devtools/savesphere-doc'))failures.push(`${file}: package imports app-only ${s}`);
   if(pkg!=='savesphere-doc'&&pkg!=='savesphere-editor'&&pkg!=='savesphere-pdf'&&pkg!=='savesphere-canvas'&&s.startsWith('@dude-devtools/savesphere-ink'))failures.push(`${file}: package imports app-only ${s}`);
   if(pkg!=='savesphere-canvas'&&pkg!=='savesphere-editor'&&s.startsWith('@dude-devtools/savesphere-canvas'))failures.push(`${file}: package imports app-only ${s}`);
   if(pkg!=='savesphere-pdf'&&pkg!=='savesphere-editor'&&s.startsWith('@dude-devtools/savesphere-pdf'))failures.push(`${file}: package imports app-only ${s}`);
   if(s==='@cantoo/pdf-lib'||s.startsWith('@cantoo/pdf-lib/'))failures.push(`${file}: a portable package imports the Hub-only @cantoo/pdf-lib`);
   if(s==='tesseract.js-core'||s.startsWith('tesseract.js-core/')||s==='tesseract.js')failures.push(`${file}: a portable package imports the Hub-only Tesseract OCR core`);
   if(s==='@napi-rs/canvas'||s.startsWith('@napi-rs/canvas/'))failures.push(`${file}: a portable package imports the Hub-only native canvas @napi-rs/canvas`);
   if(s==='onnxruntime-node'||s.startsWith('onnxruntime-node/')||s==='onnxruntime-common'||s.startsWith('onnxruntime-common/')||s==='@huggingface/tokenizers'||s.startsWith('@huggingface/tokenizers/'))failures.push(`${file}: a portable package imports the Hub-only embedding runtime ${s}`);
   if(pkg!=='savesphere-editor'&&s.startsWith('@dude-devtools/savesphere-editor'))failures.push(`${file}: package imports browser-only ${s}`);
   if(pkg==='tool-registry'&&/^@dude-devtools\/(tool-engine|collab-protocol|sqlite-store|agent-pipe|web|desktop)/.test(s))failures.push(`${file}: registry imports implementation ${s}`);
  }
  if(!isTest&&!nodeOnly.has(pkg)&&!browserOnly.has(pkg)&&!inBrowserOnlyDir(pkg,file))for(const reason of hostReasons(sf))failures.push(`${file}: ${reason}`);
  if(!isTest&&!nodeOnly.has(pkg)&&!browserOnly.has(pkg)&&!inBrowserOnlyDir(pkg,file)){
   const declared=new Set();
   function collect(n){if((ts.isVariableDeclaration(n)||ts.isParameter(n))&&ts.isIdentifier(n.name))declared.add(n.name.text);ts.forEachChild(n,collect);}collect(sf);
   function visit(n){
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='fetch')failures.push(`${file}: direct request host; use EngineHostPorts`);
    if(ts.isPropertyAccessExpression(n)&&ts.isIdentifier(n.expression)&&['crypto','globalThis','window','self'].includes(n.expression.text)&&!declared.has(n.expression.text))failures.push(`${file}: direct host global ${n.getText(sf)}`);
    if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&['CompressionStream','DecompressionStream','Worker','Blob','DOMParser','OffscreenCanvas'].includes(n.expression.text))failures.push(`${file}: direct host constructor ${n.expression.text}`);
    if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword&&!ts.isStringLiteral(n.arguments[0]))failures.push(`${file}: nonliteral dynamic import`);
    ts.forEachChild(n,visit);
   }visit(sf);
  }
 }
 for(const file of files(`packages/${pkg}/dist`).filter(f=>f.endsWith('.d.ts')||f.endsWith('.js'))){
  for(const imp of imports(source(file)))if(/@angular\/|electron$|(^|\/)apps\//.test(imp.text))failures.push(`${file}: forbidden emitted import ${imp.text}`);
 }
 for(const entry of Object.values(manifest.exports??{}))if(typeof entry==='object'&&entry.types&&!entry.types.includes('*')&&!existsSync(path.join('packages',pkg,entry.types)))failures.push(`@dude-devtools/${pkg}: missing declaration export ${entry.types}`);
}
if(failures.length){console.error(failures.join('\n'));process.exitCode=1;}else console.log('Portable package imports, declarations and dependency boundaries pass.');
