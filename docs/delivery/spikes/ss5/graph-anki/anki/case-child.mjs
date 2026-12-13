// node --max-old-space-size=256 case-child.mjs <package> <stagingDir> <sandboxRoot> [limitsJson]
// Runs ONE package through stage + preview + commit(sink) + discard in a child process, with every filesystem write call traced (fs and fs/promises are wrapped BEFORE the parser is imported).
// Prints one JSON line. Native SQLite I/O is not visible to the trace: the parent also diffs the sandbox tree.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { performance } from 'node:perf_hooks';

const [file, stagingDir, sandbox, limitsJson] = process.argv.slice(2);
const staging = path.resolve(stagingDir); const writes = [];
const rec = (op, ...ps) => { for (const p of ps) if (typeof p === 'string' || p instanceof URL || Buffer.isBuffer(p)) writes.push([op, path.resolve(String(p))]); };
const wrapSync = (mod, name, paths = [0]) => { const o = mod[name]; if (!o) return; mod[name] = function (...a) { rec(name, ...paths.map((i) => a[i])); return o.apply(this, a); }; };
for (const n of ['writeFileSync', 'appendFileSync', 'createWriteStream', 'mkdirSync', 'rmSync', 'unlinkSync', 'rmdirSync', 'truncateSync', 'mkdtempSync']) wrapSync(fs, n);
for (const n of ['renameSync', 'copyFileSync', 'symlinkSync', 'linkSync']) wrapSync(fs, n, [0, 1]);
const oOpen = fs.openSync; fs.openSync = function (p, flags = 'r', ...r) { if (typeof flags === 'string' ? /[wa+]/.test(flags) : (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0) rec('open-write:' + flags, p); return oOpen.call(this, p, flags, ...r); };
for (const n of ['writeFile', 'appendFile', 'mkdir', 'rm', 'unlink', 'rmdir', 'truncate']) wrapSync(fsp, n);
for (const n of ['rename', 'copyFile', 'symlink', 'link']) wrapSync(fsp, n, [0, 1]);
const oOpenP = fsp.open; fsp.open = function (p, flags = 'r', ...r) { if (/[wa+]/.test(String(flags))) rec('fsp.open-write:' + flags, p); return oOpenP.call(this, p, flags, ...r); };
syncBuiltinESMExports();

const { stageApkg, ApkgRefused } = await import('./parser.mjs');
const limits = limitsJson ? JSON.parse(limitsJson) : {};
const t0 = performance.now(); let out; const sunk = { items: 0, media: 0, mediaBytes: 0, calledBeforeCommit: false };
const listStaging = () => { const all = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else all.push(path.relative(staging, p).replace(/\\/g, '/')); } }; try { walk(staging); } catch { /* none */ } return all; };
try {
  const staged = await stageApkg(file, staging, { limits });
  const tStage = performance.now() - t0; const preview = staged.preview(); const files = listStaging();
  const sink = { item() { sunk.items++; }, async media(_i, stream) { sunk.media++; for await (const c of stream) sunk.mediaBytes += c.length; } };
  const tc = performance.now(); await staged.commit(sink); const tCommit = performance.now() - tc; staged.discard();
  out = { outcome: 'ok', stageMs: +tStage.toFixed(1), commitMs: +tCommit.toFixed(1), summary: { ...preview, sample: undefined }, stagingFiles: files.length, stagingFileSample: files.filter((f) => !/^media\/\d+\.bin$/.test(f)).slice(0, 12), sunk };
} catch (e) {
  out = { outcome: e instanceof ApkgRefused ? 'refused' : 'CRASH', reason: e?.reason ?? null, message: e instanceof ApkgRefused ? e.message : String(e?.stack ?? e).slice(0, 400), stageMs: +(performance.now() - t0).toFixed(1), peakStagedBytes: e?.peakStagedBytes ?? null };
}
const inside = (p) => p === staging || p.startsWith(staging + path.sep);
out.writeCalls = writes.length; out.writesOutsideStaging = writes.filter(([, p]) => !inside(p)).map(([op, p]) => `${op} ${path.relative(sandbox, p)}`).slice(0, 20);
out.stagingExistsAfter = fs.existsSync(staging);
out.protoPolluted = Object.keys(Object.prototype).length !== 0 || ({}).polluted !== undefined || Array.prototype.polluted !== undefined;
const ru = process.resourceUsage(); out.maxRssMB = +(ru.maxRSS / 1024).toFixed(0); out.heapUsedMB = +(process.memoryUsage().heapUsed / 1048576).toFixed(0);
console.log('RESULT ' + JSON.stringify(out));
