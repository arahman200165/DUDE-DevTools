// A fake whisper-cli for the specs (Milestone 1030): node fake-whisper.mjs <config.json> <whisper args...>.
// The synthetic audio the specs make has sample value = floor(second) of the ORIGINAL recording, so the first sample of a slice tells the fake which second the slice starts at; it answers with one segment every 5 s whose text
// is `t<absolute second>`, relative to the slice (a WAV slice) or absolute (an `-ot` window of a native file, which also runs past `-d` by 10 s like whisper does).
// config: { log?: path, hang?: { atSecond: n, once?: boolean, flag?: path, grandchild?: path }, loop?: { atSeconds: [n, ...] }, nativeSeconds?: n, fail?: { exit: n }, hangNative?: { offsetMs: n } }
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const [configPath, ...args] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const arg = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const input = arg('-f');
const base = arg('-of');
const offsetMs = Number(arg('-ot') ?? 0);
const durationMs = arg('-d') === undefined ? undefined : Number(arg('-d'));
const buf = readFileSync(input);
const isWav = buf.toString('latin1', 0, 4) === 'RIFF';

let startSecond = 0;
let lengthMs = 0;
if (isWav) {
  startSecond = buf.readInt16LE(44);
  lengthMs = Math.round(((buf.length - 44) / 2 / 16000) * 1000);
} else {
  startSecond = offsetMs / 1000;
  lengthMs = (config.nativeSeconds ?? 60) * 1000;
}
if (config.log) appendFileSync(config.log, `${JSON.stringify({ startSecond, offsetMs, durationMs, wav: isWav, lengthMs })}\n`);
if (config.fail) process.exit(config.fail.exit);

const hangNow = () => {
  if (config.hangNative && !isWav && offsetMs === config.hangNative.offsetMs) return true;
  if (!config.hang || !isWav || startSecond !== config.hang.atSecond) return false;
  if (config.hang.once) { if (existsSync(config.hang.flag)) return false; writeFileSync(config.hang.flag, '1'); }
  return true;
};
if (hangNow()) {
  if (config.hang?.grandchild) {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    writeFileSync(config.hang.grandchild, String(child.pid));
  }
  setInterval(() => {}, 1000);
} else {
  process.stderr.write(`main: processing '${input}' (${Math.round((config.nativeSeconds ?? lengthMs / 1000) * 16000)} samples, ${(config.nativeSeconds ?? lengthMs / 1000).toFixed(1)} sec), 4 threads\n`);
  const segs = [];
  const end = isWav ? lengthMs : Math.min(config.nativeSeconds * 1000, durationMs === undefined ? Infinity : offsetMs + durationMs + 10_000);
  const first = isWav ? 0 : offsetMs;
  const looping = config.loop && isWav && config.loop.atSeconds.includes(startSecond);
  if (looping) {
    segs.push({ offsets: { from: first, to: Math.min(end, first + 28_000) }, text: ' asterisk asterisk asterisk asterisk asterisk asterisk asterisk asterisk asterisk asterisk' });
  } else {
    for (let t = first; t < end; t += 5000) {
      const abs = isWav ? startSecond + t / 1000 : t / 1000;
      segs.push({ offsets: { from: t, to: Math.min(end, t + 5000) }, text: ` t${abs}` });
    }
  }
  writeFileSync(`${base}.json`, JSON.stringify({ transcription: segs }));
}
