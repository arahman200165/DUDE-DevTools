import { afterEach, describe, expect, it } from 'vitest';
import { SaveSphereRecognitionStatus } from '@dude-devtools/contracts/hub';
import { Value } from 'typebox/value';
import { openFrameworkFixture } from './framework-fixture.js';
import type { FrameworkFixture } from './framework-fixture.js';
import { fakeEngine } from './recognition-fixture.js';
import { createTesseractEngines, TESSERACT_STATUS_NOTE } from './tesseract-engine.js';
import { windowsInkStatusNote } from './windows-ink-engine.js';

const open: FrameworkFixture[] = [];
const start = (options: Parameters<typeof openFrameworkFixture>[0] = {}): FrameworkFixture => { const h = openFrameworkFixture(options); open.push(h); return h; };
afterEach(() => { while (open.length > 0) open.pop()!.close(); });
const runner = { recognize: async () => ({ ok: false as const, code: 'crashed' as const, retryable: true }), recognizeBatch: async () => [] };

describe('the engine status report (Milestone 985)', () => {
  it('says "Tesseract (default)" is ready and in use, with the language, the model and the limits, and the Settings sentence fits the contract', async () => {
    const tess = createTesseractEngines({ runner });
    const h = start({ ocr: [tess.ocr], ink: [tess.ink] });
    const status = await h.framework.status();
    expect(Value.Check(SaveSphereRecognitionStatus, status)).toBe(true);
    const ocr = status.engines.find((e) => e.id === 'ocr.tesseract')!;
    expect(ocr).toMatchObject({ label: 'Tesseract (default): images, scans and pages', state: 'ready', active: true, version: '7.0.0' });
    expect(ocr.reason).toMatch(/^In use\. English, tessdata_fast, core 7\.0\.0 \(simd-lstm\)/);
    expect(ocr.reason.length).toBeLessThanOrEqual(200);
    expect(TESSERACT_STATUS_NOTE.startsWith(ocr.reason.slice('In use. '.length, 'In use. '.length + 40))).toBe(true);
    expect(status.active).toEqual({ ocr: 'ocr.tesseract', ink: 'ink.tesseract' });
    const ink = status.engines.find((e) => e.id === 'ink.tesseract')!;
    expect(ink).toMatchObject({ state: 'ready', active: true });
    expect(status.activeReason.ocr).toMatch(/default text recognition engine on every Hub host/);
  });

  it('shows the Windows ink recognizer\'s note beside it and Tesseract as the ready fallback when the helper is not usable', async () => {
    const tess = createTesseractEngines({ runner });
    const windows = fakeEngine({ id: 'windows-ink-recognizer', kind: 'windows-ink', availability: 'unavailable', statusNote: () => windowsInkStatusNote({ availability: 'unavailable', reason: 'handwriting-language-feature-missing' }) });
    const h = start({ ocr: [tess.ocr], ink: [windows, tess.ink] });
    const status = await h.framework.status();
    expect(Value.Check(SaveSphereRecognitionStatus, status)).toBe(true);
    const ink = status.engines.find((e) => e.id === 'ink.windows-ink')!;
    expect(ink).toMatchObject({ state: 'unavailable', active: false });
    expect(ink.reason).toContain('Windows has no handwriting recognizer installed');
    expect(status.active.ink).toBe('ink.tesseract');
    expect(status.engines.find((e) => e.id === 'ink.tesseract')?.reason).toMatch(/^In use\./);
  });

  it('reports a Windows ink recognizer that is ready and in use, and Tesseract as ready but not in use', async () => {
    const tess = createTesseractEngines({ runner });
    const windows = fakeEngine({ id: 'windows-ink-recognizer', kind: 'windows-ink', statusNote: () => windowsInkStatusNote({ availability: 'ready' }) });
    const status = await start({ ocr: [tess.ocr], ink: [windows, tess.ink] }).framework.status();
    expect(status.engines.find((e) => e.id === 'ink.windows-ink')).toMatchObject({ state: 'ready', active: true });
    expect(status.engines.find((e) => e.id === 'ink.tesseract')?.reason).toMatch(/^Ready, not in use: a preferred engine is active\./);
  });

  it('says why Tesseract is not usable (a recent worker failure) instead of "in use", and a note that throws never breaks the report', async () => {
    const tess = createTesseractEngines({ runner });
    const h = start({ ocr: [tess.ocr], ink: [fakeEngine({ id: 'broken-note', kind: 'windows-ink', statusNote: () => { throw new Error('boom'); } })] });
    await tess.ocr.recognize({ bytes: new Uint8Array([1]), mediaType: 'image/png', page: 0, language: 'en' }, new AbortController().signal).catch(() => undefined);
    const status = await h.framework.status();
    expect(status.engines.find((e) => e.id === 'ocr.tesseract')).toMatchObject({ state: 'unavailable', active: false });
    expect(status.engines.find((e) => e.id === 'ocr.tesseract')?.reason).toMatch(/failed to start recently/);
    expect(status.activeReason.ocr).toMatch(/No engine is installed/);
    expect(status.engines.find((e) => e.id === 'ink.windows-ink')).toMatchObject({ state: 'ready', active: true, reason: 'In use.' }); // the note that threw is simply left out
  });

  it('words every Windows ink state in fixed sentences with no path, code or stderr', () => {
    expect(windowsInkStatusNote(undefined)).toMatch(/Not checked yet/);
    expect(windowsInkStatusNote({ availability: 'ready' })).toMatch(/English handwriting recognizer was found/);
    for (const reason of ['handwriting-language-feature-missing', 'english-recognizer-missing', 'platform', 'helper-missing', 'helper-timeout', 'helper-exit', 'spawn-failed', 'something-new']) {
      const note = windowsInkStatusNote({ availability: 'unavailable', reason });
      expect(note.length, reason).toBeLessThanOrEqual(160);
      expect(note, reason).not.toMatch(/[A-Za-z]:\\|0x[0-9A-F]+|\.exe/);
    }
  });
});
