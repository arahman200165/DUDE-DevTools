import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AI_EGRESS_ALLOWLIST, AI_MODEL_DOWNLOAD_HOSTS } from '../egress.js';
import { createTranscriptionModelAssets } from './transcribe-model-assets.js';
import { TRANSCRIBE_MODEL_NAMES, TRANSCRIPTION_MODELS, defaultTranscriptionModel, transcribeProcessorVersion } from './transcribe-constants.js';

const dirs: string[] = [];
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(path.join(os.tmpdir(), 'dude-tmodel-')); dirs.push(d); return d; };
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

describe('the pinned models', () => {
  it('are the three the spike measured, commit-pinned on the whisper.cpp model repository, with its SHA-256 and sizes', () => {
    expect(TRANSCRIBE_MODEL_NAMES).toEqual(['base.en-q5_1', 'base.en', 'small.en']);
    expect(Object.values(TRANSCRIPTION_MODELS).map((m) => [m.name, m.bytes, m.sha256])).toEqual([
      ['base.en-q5_1', 59_721_011, '4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f'],
      ['base.en', 147_964_211, 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002'],
      ['small.en', 487_614_201, 'c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d'],
    ]);
    for (const m of Object.values(TRANSCRIPTION_MODELS)) expect(m.url).toMatch(/^https:\/\/huggingface\.co\/ggerganov\/whisper\.cpp\/resolve\/[0-9a-f]{40}\/ggml-/);
    expect(TRANSCRIPTION_MODELS['small.en'].nativeOnly).toBe(true);
    expect(TRANSCRIPTION_MODELS['base.en'].nativeOnly).toBe(false);
  });

  it('defaults to the quantized model in a container and base.en natively; the version carries the build and the model', () => {
    expect(defaultTranscriptionModel('container')).toBe('base.en-q5_1');
    expect(defaultTranscriptionModel('native')).toBe('base.en');
    expect(transcribeProcessorVersion('base.en')).toBe('b5907-base.en');
    for (const n of TRANSCRIBE_MODEL_NAMES) expect(transcribeProcessorVersion(n).length).toBeLessThanOrEqual(32);
    expect(new Set(TRANSCRIBE_MODEL_NAMES.map(transcribeProcessorVersion)).size).toBe(3);
  });

  const spike = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..', 'docs', 'delivery', 'spikes', 'ss5', 'transcription', 'models');
  it.skipIf(!existsSync(path.join(spike, 'ggml-base.en-q5_1.bin')))('match the real files of the spike when they are present locally (the verified status is `ready`)', async () => {
    const assets = createTranscriptionModelAssets({ dir: spike });
    expect((await assets.status('base.en-q5_1')).state).toBe('ready');
    expect(await assets.pathOf('base.en-q5_1')).toBe(path.join(spike, 'ggml-base.en-q5_1.bin'));
    const hash = createHash('sha256');
    for await (const c of createReadStream(path.join(spike, 'ggml-base.en-q5_1.bin'))) hash.update(c as Buffer);
    expect(hash.digest('hex')).toBe(TRANSCRIPTION_MODELS['base.en-q5_1'].sha256);
  }, 60_000);
});

describe('the install', () => {
  const BYTES = Buffer.from('pretend whisper model '.repeat(50));
  const spec = { file: 'ggml-base.en.bin', url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/rev/ggml-base.en.bin', sha256: sha(BYTES), bytes: BYTES.length };
  const fetchOf = (body: Buffer): { fetch: (url: string) => Promise<Response>; urls: string[] } => {
    const urls: string[] = [];
    return {
      urls,
      fetch: async (url: string) => {
        urls.push(url);
        return new URL(url).hostname === 'huggingface.co'
          ? new Response(null, { status: 302, headers: { location: 'https://cdn-lfs.hf.co/x?s=1' } })
          : new Response(body as unknown as BodyInit, { status: 200, headers: { 'content-length': String(body.length) } });
      },
    };
  };

  it('is not-installed until the file verifies; downloads through the named model hosts and is then ready', async () => {
    const dir = tmp();
    const f = fetchOf(BYTES);
    const assets = createTranscriptionModelAssets({ dir, fetch: f.fetch, models: { 'base.en': spec } });
    expect((await assets.status('base.en')).state).toBe('not-installed');
    expect(await assets.pathOf('base.en')).toBeUndefined();
    const done = await assets.install('base.en');
    expect(done.state).toBe('ready');
    expect(await assets.pathOf('base.en')).toBe(path.join(dir, 'ggml-base.en.bin'));
    expect(f.urls.map((u) => new URL(u).hostname).every((h) => AI_MODEL_DOWNLOAD_HOSTS.includes(h))).toBe(true);
    expect((await assets.status('small.en')).state).toBe('not-installed'); // the others are untouched
  });

  it('refuses a corrupt download (hash-mismatch), keeps nothing and reports the closed code', async () => {
    const dir = tmp();
    const bad = Buffer.concat([BYTES.subarray(0, BYTES.length - 1), Buffer.from('!')]);
    const assets = createTranscriptionModelAssets({ dir, fetch: fetchOf(bad).fetch, models: { 'base.en': spec } });
    await expect(assets.install('base.en')).rejects.toMatchObject({ code: 'hash-mismatch' });
    expect(await assets.status('base.en')).toMatchObject({ state: 'not-installed', lastError: 'hash-mismatch' });
    expect(existsSync(path.join(dir, 'ggml-base.en.bin'))).toBe(false);
    expect(existsSync(path.join(dir, 'ggml-base.en.bin.part'))).toBe(false);
  });

  it('reports a file that is there but is not the pinned one as corrupt, and never hands its path out', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'ggml-base.en.bin'), 'tampered');
    const assets = createTranscriptionModelAssets({ dir, models: { 'base.en': spec } });
    expect((await assets.status('base.en')).state).toBe('corrupt');
    expect(await assets.pathOf('base.en')).toBeUndefined();
  });

  it('refuses a redirect to a host outside the named model hosts and leaves the AI egress allowlist unchanged', async () => {
    const dir = tmp();
    const evil = async (): Promise<Response> => new Response(null, { status: 302, headers: { location: 'https://evil.example/model.bin' } });
    const assets = createTranscriptionModelAssets({ dir, fetch: evil, models: { 'base.en': spec } });
    await expect(assets.install('base.en')).rejects.toMatchObject({ code: 'host-not-allowed' });
    expect(AI_EGRESS_ALLOWLIST).toEqual(['api.anthropic.com:443']);
  });
});
