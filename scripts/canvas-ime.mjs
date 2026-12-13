#!/usr/bin/env node
// The IME compositing proof against the REAL canvas text element (32-SS4, Milestone 995; the Milestone 966 spike's T1 to T5 and `RemoteUpdateHold`, PD-233).
//
//   node scripts/canvas-ime.mjs [--headed] [--runs 9] [--raw-runs 14] [--no-write]
//
// Chromium is driven through CDP (`Input.imeSetComposition`, `Input.insertText`), which exercises Chromium's text-input path but NOT an OS IME: Microsoft Pinyin and Japanese IME on Windows and Samsung Keyboard
// and Gboard on Android stay OWED-LIVE-PASS. The page (`scripts/canvas-bench/ime-entry.ts`) mounts two replicas of one canvas text element in real `CanvasStore`s, each with the real canvas text editor
// (`createCanvasTextEditor`); replica A composes, replica B is remote. With the hold ON, A's inbound updates go through the real `RemoteUpdateHold`. The gate is T3 (a remote insert exactly at the composing
// caret) passing in every one of `--runs` (default 9) runs with the hold, plus T1, T2, T4 and T5 once each; the same T3 without the hold is run `--raw-runs` times as the control (the spike saw 8 of 14 fail).
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const require = createRequire(path.join(root, 'package.json'));
const esbuild = require('esbuild');
const { chromium } = require('playwright');
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const headed = args.includes('--headed');
const runs = Number(flag('--runs', '9'));
const rawRuns = Number(flag('--raw-runs', '14'));

const cache = path.join(root, 'node_modules', '.cache', 'canvas-bench');
mkdirSync(cache, { recursive: true });
const built = await esbuild.build({
  entryPoints: [path.join(here, 'canvas-bench', 'ime-entry.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'chrome120',
  write: false,
  legalComments: 'none',
  alias: { yjs: path.join(root, 'node_modules', 'yjs', 'dist', 'yjs.mjs') },
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});
const js = built.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const htmlPath = path.join(cache, 'ime.html');
writeFileSync(htmlPath, readFileSync(path.join(here, 'canvas-bench', 'ime.html'), 'utf8').replace('/*IME*/', () => js));

const browser = await chromium.launch({ headless: !headed, args: ['--window-position=0,0'] });
const tab = await (await browser.newContext({ viewport: { width: 900, height: 500 } })).newPage();
tab.on('pageerror', (e) => console.log('pageerror', e.message));
const cdp = await tab.context().newCDPSession(tab);
await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
await tab.goto(pathToFileURL(htmlPath).href);
await tab.waitForFunction(() => window.__ime);

const call = (f, ...a) => tab.evaluate(([f, a]) => { const v = window.__ime[f]; return typeof v === 'function' ? v(...a) : v; }, [f, a]);
const ime = (text) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
const commit = (text) => cdp.send('Input.insertText', { text });
const SETTLE = 450; // the hold's 120 ms settle plus y-tiptap's own turn
const results = [];
const rec = (mode, name, ok, detail) => {
  results.push({ mode, name, ok, detail });
  console.log(`[${mode}] ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + JSON.stringify(detail)}`);
  return ok;
};
const start = async (hold) => {
  await call('setup', hold);
  await call('focusEnd');
  await tab.waitForTimeout(150);
};

async function t1(mode) {
  await start(mode === 'hold');
  await ime('ni');
  const mid = { composing: await call('isComposing'), dom: await call('domA') };
  await ime('你');
  await commit('你好');
  await tab.waitForTimeout(SETTLE);
  const d = { mid, textA: await call('textA'), textB: await call('textB'), composing: await call('isComposing') };
  return rec(mode, 'T1 composition then commit; the peer converges', d.textA === 'hello world你好' && d.textB === d.textA && !d.composing && mid.composing && mid.dom.includes('ni'), d);
}
async function t2(mode) {
  await start(mode === 'hold');
  await call('holdRelay', true);
  await ime('ni');
  await call('remoteInsertB', 1, 'REMOTE ');
  await call('flush');
  await tab.waitForTimeout(50);
  const mid = { composing: await call('isComposing'), dom: await call('domA'), holding: await call('holding') };
  await ime('你好');
  await commit('你好');
  await call('holdRelay', false);
  await tab.waitForTimeout(SETTLE);
  const d = { mid, textA: await call('textA'), textB: await call('textB') };
  const once = (d.textA.match(/你好/g) || []).length === 1;
  return rec(mode, 'T2 a remote prefix insert lands mid-composition; the composition survives and the text converges', mid.composing && d.textA === d.textB && d.textA.includes('REMOTE') && once && !d.textA.includes('ni'), d);
}
async function t3(mode, i) {
  await start(mode === 'hold');
  await call('holdRelay', true);
  await ime('ni');
  await call('remoteInsertB', 12, '!!!');
  await call('flush');
  await tab.waitForTimeout(50);
  const mid = { composing: await call('isComposing'), dom: await call('domA'), holding: await call('holding') };
  await ime('你');
  await commit('你');
  await call('holdRelay', false);
  await tab.waitForTimeout(SETTLE);
  const d = { mid, textA: await call('textA'), textB: await call('textB'), flushes: await call('holdFlushes') };
  // exactly one copy of the composed text, the remote insert kept once, no preedit residue, both replicas equal
  const ok = mid.composing && d.textA === d.textB && (d.textA.match(/!!!/g) || []).length === 1 && (d.textA.match(/你/g) || []).length === 1 && !d.textA.includes('ni') && (await call('equal'));
  return rec(mode, `T3 a remote insert exactly at the composing caret (run ${i})`, ok, d);
}
async function t4(mode) {
  await start(mode === 'hold');
  await call('focusAt', 6);
  await tab.waitForTimeout(150);
  await call('holdRelay', true);
  await ime('zhong');
  await call('remoteInsertB', 12, ' END');
  await call('flush');
  await tab.waitForTimeout(50);
  const mid = { composing: await call('isComposing'), dom: await call('domA') };
  await ime('中');
  await commit('中');
  await call('holdRelay', false);
  await tab.waitForTimeout(SETTLE);
  const d = { mid, textA: await call('textA'), textB: await call('textB') };
  return rec(mode, 'T4 composition mid-text while a remote edit lands later in the same paragraph', d.textA === d.textB && d.textA.includes('中') && d.textA.includes('END') && !d.textA.includes('zhong') && mid.composing, d);
}
async function t5(mode) {
  await start(mode === 'hold');
  await ime('ab');
  await ime('');
  await tab.waitForTimeout(60);
  const d = { textA: await call('textA'), textB: await call('textB'), composing: await call('isComposing') };
  return rec(mode, 'T5 a cancelled composition leaves no residue', d.textA === 'hello world' && d.textB === 'hello world', d);
}

let gate = true;
for (const f of [t1, t2, t4, t5]) gate = (await f('hold')) && gate;
let holdPass = 0;
for (let i = 1; i <= runs; i++) if (await t3('hold', i)) holdPass++;
let rawPass = 0;
for (let i = 1; i <= rawRuns; i++) {
  const before = results.length;
  if (await t3('raw', i)) rawPass++;
  // the raw control is allowed to fail: it is the reason the hold exists
  void before;
}
await browser.close();
const summary = { when: new Date().toISOString(), chromium: browser.version?.() ?? '', headed, holdT3: `${holdPass}/${runs}`, rawT3: `${rawPass}/${rawRuns}`, gate: gate && holdPass === runs };
console.log(`\nT3 with RemoteUpdateHold: ${summary.holdT3}; without (control): ${summary.rawT3}`);
if (!args.includes('--no-write')) {
  const dir = path.join(root, 'docs', 'delivery', 'spikes', 'ss4', 'canvas', 'results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'm995-canvas-ime.json'), JSON.stringify({ ...summary, results }, null, 2));
  console.log('wrote docs/delivery/spikes/ss4/canvas/results/m995-canvas-ime.json');
}
console.log(summary.gate ? 'IME GATE PASS' : 'IME GATE FAILED');
process.exit(summary.gate ? 0 : 2);
