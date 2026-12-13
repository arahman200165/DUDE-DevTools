import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DecodedStrokeSet, RecognitionStroke } from '@dude-devtools/savesphere';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../server/test-helpers.js';
import { createInkEngineRegistry } from './engine.js';
import { fakeEngine } from './recognition-fixture.js';
import {
  InkEngineInputError, InkEngineUnavailableError, WINDOWS_INK_LIMITS, buildRecognizeRequest, createWindowsInkEngine, findRecognizerHelper, parseHelperAnswer, registerWindowsInkEngine,
} from './windows-ink-engine.js';
import type { WindowsInkEngineOptions } from './windows-ink-engine.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'windows-ink-fake-helper.mjs');
const root = tempDir('hub-ink-engine-');
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stroke = (id: string, n = 4, over: Partial<RecognitionStroke> = {}): RecognitionStroke => ({
  id, x: Array.from({ length: n }, (_, i) => i * 3), y: Array.from({ length: n }, (_, i) => i), t: Array.from({ length: n }, (_, i) => i * 8), pressure: Array.from({ length: n }, () => 0.5), startTime: 1_000, ...over,
});
const set = (...strokes: RecognitionStroke[]): DecodedStrokeSet => ({ strokes, width: 600, height: 400 });

/** An engine that runs the fake helper (a node script standing in for dude-recognizer.exe) in `mode`, counting spawns. */
function engineFor(mode: string, over: Partial<WindowsInkEngineOptions> = {}): { engine: ReturnType<typeof createWindowsInkEngine>; spawns: () => number; scratch: string } {
  let spawned = 0;
  const scratch = path.join(root, `scratch-${mode}-${Math.random().toString(16).slice(2, 8)}`);
  const engine = createWindowsInkEngine({
    helperPath: 'C:\\fake\\dude-recognizer.exe', scratchRoot: scratch, platform: 'win32', exists: () => true,
    command: () => ({ file: process.execPath, args: [FAKE, mode] }),
    spawn: (file, args, options) => { spawned += 1; return spawn(file, [...args], options); },
    env: { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', CommonProgramFiles: 'C:\\Program Files\\Common Files', SECRET_TOKEN: 'must-not-leak', PATH: 'x' },
    ...over,
  });
  return { engine, spawns: () => spawned, scratch };
}

const signal = (): AbortSignal => new AbortController().signal;

describe('the Windows ink engine over a fake helper (Milestone 984)', () => {
  it('says ready after the helper\'s startup check and caches the answer', async () => {
    const { engine, spawns } = engineFor('ok');
    expect(engine).toMatchObject({ id: 'windows-ink-recognizer', kind: 'windows-ink', source: 'hub', language: 'en', version: '1' });
    expect(await engine.available()).toBe('ready');
    expect(await engine.available()).toBe('ready');
    expect(spawns()).toBe(1);
    expect(engine.lastUnavailableReason()).toBeUndefined();
  });

  it('is unavailable with the distinct "handwriting language feature missing" reason when the helper finds no recognizer', async () => {
    const { engine } = engineFor('feature-missing');
    expect(await engine.available()).toBe('unavailable');
    expect(engine.lastUnavailableReason()).toBe('handwriting-language-feature-missing');
    await expect(engine.recognize(set(stroke('a')), signal())).rejects.toMatchObject({ name: 'InkEngineUnavailableError', code: 'engine-unavailable', reason: 'helper-unavailable', helperReason: 'handwriting-language-feature-missing' });
  });

  it('recognizes: lines come back with the ids of the strokes they cover, empty strokes are skipped and unknown indexes dropped', async () => {
    const { engine } = engineFor('ok');
    const out = await engine.recognize(set(stroke('a', 4), stroke('empty', 0), stroke('b', 6), stroke('c', 2)), signal());
    expect(out.lines).toEqual([
      { text: 'stroke 0 has 4 points', strokeIds: ['a'] }, // the helper's out-of-range index 999 is dropped
      { text: 'stroke 1 has 6 points', strokeIds: ['b'] }, // the empty stroke was never sent, so the helper's index 1 is the second NON-empty stroke
      { text: 'stroke 2 has 2 points', strokeIds: ['c'] },
    ]);
  });

  it('maps a non-zero exit to "engine unavailable", marks the engine unavailable, and re-checks after the cooldown', async () => {
    let clock = 1_000_000;
    const failing = engineFor('exit1', { now: () => clock, failureCooldownMs: 60_000 });
    await expect(failing.engine.recognize(set(stroke('a')), signal())).rejects.toMatchObject({ name: 'InkEngineUnavailableError', reason: 'helper-exit', code: 'engine-unavailable' });
    expect(await failing.engine.available()).toBe('unavailable');
    expect(failing.spawns()).toBe(1); // the cooldown answer spawned nothing
    expect(failing.engine.lastUnavailableReason()).toBe('helper-exit');
    clock += 61_000;
    expect(await failing.engine.available()).toBe('unavailable');
    expect(failing.spawns()).toBe(2); // checked again, the fake still exits 1
  });

  it('treats an access violation exit (0xC0000005) as "engine unavailable", not as a result', async () => {
    const { engine } = engineFor('access-violation');
    const error = await engine.recognize(set(stroke('a')), signal()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InkEngineUnavailableError);
    expect((error as InkEngineUnavailableError).reason).toBe('helper-exit');
    expect((error as Error).message).toMatch(/^engine-unavailable: /);
    expect(await engine.available()).toBe('unavailable');
  });

  it('kills a helper that outlives the wall-clock', async () => {
    const { engine } = engineFor('hang', { recognizeTimeoutMs: 400, checkTimeoutMs: 400 });
    const started = Date.now();
    await expect(engine.recognize(set(stroke('a')), signal())).rejects.toMatchObject({ reason: 'helper-timeout' });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await engine.available()).toBe('unavailable');
  });

  it('kills a helper whose output is over the cap', async () => {
    const { engine } = engineFor('flood', { outputCapBytes: 1_000 });
    await expect(engine.recognize(set(stroke('a')), signal())).rejects.toMatchObject({ reason: 'helper-output-too-large' });
  });

  it('rejects malformed JSON, the wrong document shape and an answer to another command', async () => {
    for (const mode of ['malformed', 'wrong-shape', 'wrong-command']) {
      const { engine } = engineFor(mode);
      await expect(engine.recognize(set(stroke('a')), signal())).rejects.toMatchObject({ reason: 'helper-output-invalid' });
      expect(await engine.available()).toBe('unavailable');
    }
  });

  it('a missing binary is unavailable without spawning anything, and recognize rejects the same way', async () => {
    const { engine, spawns } = engineFor('ok', { exists: () => false });
    expect(await engine.available()).toBe('unavailable');
    await expect(engine.recognize(set(stroke('a')), signal())).rejects.toMatchObject({ reason: 'helper-missing' });
    expect(spawns()).toBe(0);
  });

  it('is unavailable off Windows without spawning anything', async () => {
    const { engine, spawns } = engineFor('ok', { platform: 'linux' });
    expect(await engine.available()).toBe('unavailable');
    await expect(engine.recognize(set(stroke('a')), signal())).rejects.toMatchObject({ reason: 'platform' });
    expect(spawns()).toBe(0);
  });

  it('gives the helper only the allowlisted environment, with the scratch directory as TEMP, TMP and the working directory, and removes it afterwards', async () => {
    const { engine, scratch } = engineFor('env');
    const out = await engine.recognize(set(stroke('a')), signal());
    const seen = JSON.parse(out.lines[0]?.text ?? '{}') as { keys: string[]; cwd: string; temp: string; tmp: string };
    expect(seen.keys).not.toContain('secret_token');
    // (Windows itself may add a few session variables to any process; the Hub's own secrets and settings are what must not arrive.)
    expect(seen.keys).toEqual(expect.arrayContaining(['systemroot', 'windir', 'commonprogramfiles', 'temp', 'tmp']));
    expect(path.dirname(seen.temp)).toBe(scratch);
    expect(seen.tmp).toBe(seen.temp);
    expect(path.resolve(seen.cwd).toLowerCase()).toBe(path.resolve(seen.temp).toLowerCase());
    await vi.waitFor(() => expect(existsSync(scratch) ? readdirSync(scratch) : []).toEqual([]));
  });

  it('refuses a stroke set the helper would refuse, before any process starts, and leaves the engine\'s availability alone', async () => {
    const { engine, spawns } = engineFor('ok');
    expect(await engine.available()).toBe('ready');
    const before = spawns();
    const tooMany = set(...Array.from({ length: WINDOWS_INK_LIMITS.maxStrokes + 1 }, (_, i) => stroke(`s${i}`, 1)));
    await expect(engine.recognize(tooMany, signal())).rejects.toBeInstanceOf(InkEngineInputError);
    await expect(engine.recognize(set(stroke('nan', 3, { x: [0, Number.NaN, 2] })), signal())).rejects.toBeInstanceOf(InkEngineInputError);
    await expect(engine.recognize(set(stroke('long', WINDOWS_INK_LIMITS.maxPointsPerStroke + 1)), signal())).rejects.toBeInstanceOf(InkEngineInputError);
    await expect(engine.recognize(set(stroke('ragged', 3, { y: [1] })), signal())).rejects.toBeInstanceOf(InkEngineInputError);
    expect(spawns()).toBe(before);
    expect(await engine.available()).toBe('ready');
  });

  it('clamps out-of-range numbers the way the helper expects them', () => {
    const { body, sent } = buildRecognizeRequest(set(stroke('a', 2, { x: [-5e6, 5e6], pressure: [2, -1], t: [-3, 1e9], startTime: -10 })));
    const request = JSON.parse(body) as { v: number; command: string; strokes: Array<{ start: number; x: number[]; pressure: number[]; t: number[] }> };
    expect(request).toMatchObject({ v: 1, command: 'recognize' });
    expect(request.strokes[0]).toMatchObject({ start: 0, x: [-1e6, 1e6], pressure: [1, 0], t: [0, 86_400_000] });
    expect(sent).toEqual([0]);
  });

  it('stops the helper when the run is cancelled', async () => {
    const { engine } = engineFor('hang', { recognizeTimeoutMs: 30_000 });
    const controller = new AbortController();
    const run = engine.recognize(set(stroke('a')), controller.signal);
    setTimeout(() => controller.abort(), 150);
    await expect(run).rejects.toMatchObject({ reason: 'aborted' });
  });

  it('lets the registry fall back to Tesseract once the helper fails a job (the check passed, the recognition crashed)', async () => {
    const windows = engineFor('crash-on-recognize').engine;
    const registry = createInkEngineRegistry([fakeEngine({ id: 'tesseract', kind: 'tesseract' }), windows]);
    expect((await registry.select())?.engine.id).toBe('windows-ink-recognizer');
    expect(await registry.fingerprint()).toBe('tesseract@1.0,windows-ink-recognizer@1');
    await expect(windows.recognize(set(stroke('a')), signal())).rejects.toMatchObject({ code: 'engine-unavailable', reason: 'helper-exit' });
    expect((await registry.select())?.engine.id).toBe('tesseract');
    expect(await registry.fingerprint()).toBe('tesseract@1.0');
  });
});

describe('the helper answer parser', () => {
  const good = { ok: true, command: 'recognize', available: true, recognizer: 'r', lines: [{ text: 'hi', strokeIndexes: [0, 2] }] };
  it('accepts the documented answers', () => {
    expect(parseHelperAnswer(JSON.stringify(good), 'recognize')).toEqual({ available: true, recognizer: 'r', lines: [{ text: 'hi', strokeIndexes: [0, 2] }] });
    expect(parseHelperAnswer(JSON.stringify({ ok: true, command: 'check', available: false, reason: 'handwriting-language-feature-missing' }), 'check')).toEqual({ available: false, reason: 'handwriting-language-feature-missing' });
  });
  it('refuses everything else', () => {
    for (const bad of [
      '', 'null', '[]', '{"ok":false}', JSON.stringify({ ...good, ok: false }), JSON.stringify({ ...good, command: 'check' }), JSON.stringify({ ...good, lines: [{ text: 1, strokeIndexes: [] }] }),
      JSON.stringify({ ...good, lines: [{ text: 'x', strokeIndexes: [-1] }] }), JSON.stringify({ ...good, lines: [{ text: 'x', strokeIndexes: [1.5] }] }), JSON.stringify({ ok: true, command: 'recognize', available: false, reason: 'Bad Reason!' }),
    ]) expect(parseHelperAnswer(bad, 'recognize')).toBeUndefined();
    expect(parseHelperAnswer(JSON.stringify({ ok: true, command: 'check', available: true, recognizer: 'r', lines: [{ text: 'x', strokeIndexes: [] }] }), 'check')).toBeUndefined();
  });
});

describe('locating and registering the helper', () => {
  it('looks beside the executable in the SEA, in build/ from a bundle, and nowhere off Windows', () => {
    const seen: string[] = [];
    const exists = (file: string): boolean => { seen.push(file); return true; };
    expect(findRecognizerHelper({ platform: 'win32', sea: true, execPath: 'C:\\Hub\\dude-devtools-hub.exe', exists })).toBe(path.win32.join('C:\\Hub', 'dude-recognizer.exe'));
    expect(findRecognizerHelper({ platform: 'win32', sea: false, scriptPath: path.win32.join('C:\\repo', 'dist', 'hub', 'index.js'), exists })).toBe(path.win32.resolve('C:\\repo', 'build', 'dude-recognizer.exe'));
    expect(findRecognizerHelper({ platform: 'linux', sea: true, execPath: '/opt/hub', exists })).toBeUndefined();
    expect(findRecognizerHelper({ platform: 'win32', sea: true, execPath: 'C:\\Hub\\x.exe', exists: () => false })).toBeUndefined();
    expect(seen).toHaveLength(2);
  });

  it('registers the engine only when the helper file exists', async () => {
    const registry = createInkEngineRegistry();
    expect(registerWindowsInkEngine(registry, { scratchRoot: path.join(root, 'reg-none'), helperPath: undefined })).toBe(process.platform === 'win32' ? registry.list()[0] : undefined);
    const empty = createInkEngineRegistry();
    // An explicit helper path registers; nothing is looked up.
    mkdirSync(path.join(root, 'reg'), { recursive: true });
    const engine = registerWindowsInkEngine(empty, { scratchRoot: path.join(root, 'reg', 'scratch'), helperPath: path.join(root, 'reg', 'dude-recognizer.exe') });
    expect(engine?.kind).toBe('windows-ink');
    expect(empty.list()).toHaveLength(1);
  });
});

// The real executable: only where it was built (npm run hub:recognizer) and only on Windows. It proves the protocol end to end, not recognition quality (the spike's corpus did that).
const REAL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', 'build', 'dude-recognizer.exe');
describe.skipIf(process.platform !== 'win32' || !existsSync(REAL))('the real dude-recognizer.exe', () => {
  it('answers the startup check and a recognize request in a scrubbed environment', async () => {
    const engine = createWindowsInkEngine({ helperPath: REAL, scratchRoot: path.join(root, 'real') });
    const availability = await engine.available();
    if (availability !== 'ready') {
      expect(engine.lastUnavailableReason()).toMatch(/^(handwriting-language-feature-missing|english-recognizer-missing)$/);
      return;
    }
    // A vertical bar written as one stroke: whatever the recognizer reads (it may read nothing), the answer is well formed.
    const out = await engine.recognize(set(stroke('bar', 30, { x: Array.from({ length: 30 }, () => 100), y: Array.from({ length: 30 }, (_, i) => 50 + i * 3) })), signal());
    expect(Array.isArray(out.lines)).toBe(true);
  }, 60_000);
});
