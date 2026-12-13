// Transcribes the WAVs produced by mf-transcode.ps1 (out/mf/*.wav) and reports WER against the baseline PCM transcript (out/formats/pcm16-16k-mono.wav.json).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { measure, MODEL, ROOT, wer, jsonSegments, segText } from './lib.mjs';
const base = segText(jsonSegments(join(ROOT, 'out/formats/pcm16-16k-mono.wav.json')));
for (const f of readdirSync(join(ROOT, 'out/mf')).filter((x) => x.endsWith('.wav'))) {
  const o = join(ROOT, 'out/mf', f);
  const m = measure({ args: ['-m', MODEL('base.en'), '-f', o, '-t', '4', '-oj', '-of', o + '.t'], stdout: o + '.o', stderr: o + '.e', label: f });
  let t; try { t = segText(jsonSegments(o + '.t.json')); } catch { console.log(JSON.stringify({ file: f, exit: m.exitCode, error: 'no transcript' })); continue; }
  console.log(JSON.stringify({ file: f, exit: m.exitCode, werVsBaseline: Number(wer(base, t).wer.toFixed(3)) }));
}
