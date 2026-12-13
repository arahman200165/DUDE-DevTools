// Footprint + old-CPU check: copy the MINIMAL runtime (whisper-cli.exe, whisper.dll, ggml.dll, ggml-base.dll) plus exactly ONE ggml-cpu-<variant>.dll into a
// scratch folder and transcribe the 20 s sample. Shows (a) the minimal file set, (b) that the SSE4.2 and baseline x64 variants run without AVX, (c) what each ISA level costs.
import { mkdirSync, copyFileSync, rmSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { measure, MODEL, ROOT } from './lib.mjs';
const rel = join(ROOT, 'bin/b5907/Release'), core = ['whisper-cli.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll'];
const variants = process.argv.slice(2).length ? process.argv.slice(2) : ['x64', 'sse42', 'sandybridge', 'haswell', 'skylakex'];
let coreBytes = 0; for (const f of core) coreBytes += statSync(join(rel, f)).size;
console.log(JSON.stringify({ coreFiles: core, coreBytes, allCpuDlls: readdirSync(rel).filter((f) => f.startsWith('ggml-cpu-')).map((f) => [f, statSync(join(rel, f)).size]) }));
for (const v of variants) {
  const d = join(ROOT, 'build/variant-' + v); rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true });
  for (const f of [...core, `ggml-cpu-${v}.dll`]) copyFileSync(join(rel, f), join(d, f));
  const m = measure({ exe: join(d, 'whisper-cli.exe'), args: ['-m', MODEL('base.en'), '-f', join(ROOT, 'build/s20.wav'), '-t', '4', '-np'], stdout: d + '/o.txt', stderr: d + '/e.txt', cleanEnv: true, label: v });
  const e = readFileSync(d + '/e.txt', 'utf8'); const sys = (e.match(/system_info: ([^\n]*)/) || [])[1] ?? (e.split('\n').filter((l) => /error|fail|assert/i.test(l))[0] ?? '');
  console.log(JSON.stringify({ variant: v, exit: m.exitCode, wallMs: m.wallMs, peakWorkingSetMB: m.peakWorkingSetMB, cpuLine: sys.slice(sys.indexOf('CPU :')).slice(0, 170) }));
  rmSync(d, { recursive: true, force: true });
}
