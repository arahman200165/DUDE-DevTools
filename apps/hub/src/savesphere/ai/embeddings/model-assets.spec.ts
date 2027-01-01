import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AI_EGRESS_ALLOWLIST, AI_MODEL_DOWNLOAD_HOSTS, AiEgressError, createAllowlistedFetch } from '../egress.js';
import { EMBEDDING_MODEL_FILES } from './embed-constants.js';
import type { EmbeddingModelFile } from './embed-constants.js';
import { createModelAssets, ModelAssetError } from './model-assets.js';

/**
 * Milestone 1028 (PD-255): the opt-in, hash-pinned model download. A corrupt file is refused, the download goes through an injected fetch to the named hosts only (redirects re-checked at every hop), a failed install
 * keeps the previous state, and the shared AI egress allowlist is NOT widened.
 */
const dirs: string[] = [];
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(path.join(os.tmpdir(), 'dude-model-')); dirs.push(d); return d; };
const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');

const MODEL = Buffer.from('pretend onnx model bytes '.repeat(40));
const TOKENIZER = Buffer.from('{"pretend":"tokenizer"}');
const FILES: EmbeddingModelFile[] = [
  { name: 'model_quantized.onnx', url: 'https://huggingface.co/x/y/resolve/rev/onnx/model_quantized.onnx', sha256: sha(MODEL), bytes: MODEL.length },
  { name: 'tokenizer.json', url: 'https://huggingface.co/x/y/resolve/rev/tokenizer.json', sha256: sha(TOKENIZER), bytes: TOKENIZER.length },
];
const BYTES: Record<string, Buffer> = { 'model_quantized.onnx': MODEL, 'tokenizer.json': TOKENIZER };

const ok = (body: Uint8Array, headers: Record<string, string> = {}): Response => new Response(body as BodyInit, { status: 200, headers });
interface Seen { url: string; init: RequestInit | undefined }
/** A fake fetch: the pinned URL redirects once to a CDN host (as Hugging Face does), which serves the bytes. */
function fakeFetch(options: { corrupt?: boolean; redirectTo?: string; extra?: number } = {}) {
  const seen: Seen[] = [];
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    seen.push({ url, init });
    const parsed = new URL(url);
    if (parsed.hostname === 'huggingface.co') return new Response(null, { status: 302, headers: { location: options.redirectTo ?? 'https://cdn-lfs.hf.co/repos/abc/file?sig=1' } });
    // The CDN serves whichever file was asked for last through the redirect (the spec tracks it by call order).
    const wanted = seen.filter((s) => new URL(s.url).hostname === 'huggingface.co').length;
    const file = FILES[wanted - 1] as EmbeddingModelFile;
    let bytes = BYTES[file.name] as Buffer;
    if (options.corrupt) bytes = Buffer.concat([bytes.subarray(0, bytes.length - 1), Buffer.from('!')]);
    if (options.extra) bytes = Buffer.concat([bytes, Buffer.alloc(options.extra, 1)]);
    return ok(bytes, { 'content-length': String(bytes.length) });
  };
  return { fetch, seen };
}

describe('the pinned artifacts', () => {
  it('are commit-pinned https URLs on the model repositories, with SHA-256 and sizes the spike recorded', () => {
    expect(EMBEDDING_MODEL_FILES.map((f) => [f.name, f.bytes, f.sha256])).toEqual([
      ['model_quantized.onnx', 34_014_426, '6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4'],
      ['tokenizer.json', 711_396, 'd241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66'],
    ]);
    for (const f of EMBEDDING_MODEL_FILES) expect(f.url).toMatch(/^https:\/\/huggingface\.co\/(Xenova|BAAI)\/bge-small-en-v1\.5\/resolve\/[0-9a-f]{40}\//);
  });

  const spike = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..', 'docs', 'delivery', 'spikes', 'ss5', 'vectors', 'models', 'bge-small');
  it.skipIf(!existsSync(path.join(spike, 'model_quantized.onnx')))('match the real files of the spike when they are present locally', () => {
    for (const f of EMBEDDING_MODEL_FILES) {
      const bytes = readFileSync(path.join(spike, f.name));
      expect([bytes.length, sha(bytes)], f.name).toEqual([f.bytes, f.sha256]);
    }
  });
});

describe('the egress allowlist is not widened', () => {
  it('keeps the AI allowlist at the Anthropic host only; the model hosts are a separate list the AI fetch never reads', async () => {
    expect([...AI_EGRESS_ALLOWLIST]).toEqual(['api.anthropic.com:443']);
    expect(AI_MODEL_DOWNLOAD_HOSTS).toEqual(expect.arrayContaining(['huggingface.co']));
    for (const host of AI_MODEL_DOWNLOAD_HOSTS) expect(AI_EGRESS_ALLOWLIST).not.toContain(`${host}:443`);
    const aiFetch = createAllowlistedFetch({ fetch: async () => { throw new Error('must not be called'); } });
    for (const host of ['huggingface.co', 'cdn-lfs.hf.co']) {
      await expect(aiFetch(`https://${host}/x`, { method: 'GET', headers: {}, signal: new AbortController().signal } as never)).rejects.toMatchObject({ code: 'host-not-allowed' });
    }
    expect(new AiEgressError('host-not-allowed').code).toBe('host-not-allowed');
  });
});

describe('the model assets', () => {
  it('is not-installed on an empty directory, then installs both files through a CDN redirect and is ready', async () => {
    const dir = tmp();
    const { fetch, seen } = fakeFetch();
    const assets = createModelAssets({ dir, fetch, files: FILES });
    expect(await assets.status()).toMatchObject({ state: 'not-installed', totalBytes: MODEL.length + TOKENIZER.length, lastError: null });
    expect(await assets.paths()).toBeUndefined();
    const status = await assets.install();
    expect(status).toMatchObject({ state: 'ready', files: [{ verified: true }, { verified: true }] });
    expect(readFileSync(path.join(dir, 'model_quantized.onnx'))).toEqual(MODEL);
    expect(await assets.paths()).toEqual({ modelPath: path.join(dir, 'model_quantized.onnx'), tokenizerPath: path.join(dir, 'tokenizer.json') });
    expect(readdirSync(dir).filter((n) => n.endsWith('.part'))).toEqual([]);
    // Only the pinned hosts were reached, over https, without cookies or credentials, redirects handled by hand.
    expect(seen.map((s) => new URL(s.url).hostname)).toEqual(['huggingface.co', 'cdn-lfs.hf.co', 'huggingface.co', 'cdn-lfs.hf.co']);
    for (const s of seen) expect(s.init).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' });
  });

  it('refuses a download whose bytes are not the pinned ones (hash-mismatch), installs nothing and keeps lastError', async () => {
    const dir = tmp();
    const assets = createModelAssets({ dir, fetch: fakeFetch({ corrupt: true }).fetch, files: FILES });
    await expect(assets.install()).rejects.toMatchObject({ code: 'hash-mismatch' });
    expect(readdirSync(dir)).toEqual([]);
    expect(await assets.status()).toMatchObject({ state: 'not-installed', lastError: 'hash-mismatch' });
  });

  it('refuses a response larger than the pinned size (too-large) before it is kept', async () => {
    const dir = tmp();
    const assets = createModelAssets({ dir, fetch: fakeFetch({ extra: 10 }).fetch, files: FILES });
    await expect(assets.install()).rejects.toMatchObject({ code: 'too-large' });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('reports a file that is not the pinned one as corrupt and a re-install replaces it; a corrupt file on disk is never offered as paths', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'model_quantized.onnx'), 'not the model');
    writeFileSync(path.join(dir, 'tokenizer.json'), TOKENIZER);
    const assets = createModelAssets({ dir, fetch: fakeFetch().fetch, files: FILES });
    expect(await assets.status()).toMatchObject({ state: 'corrupt', files: [{ present: true, verified: false }, { present: true, verified: true }] });
    expect(await assets.paths()).toBeUndefined();
    expect((await assets.install()).state).toBe('ready');
    expect(readFileSync(path.join(dir, 'model_quantized.onnx'))).toEqual(MODEL);
  });

  it('a failed install leaves the previous good files in place', async () => {
    const dir = tmp();
    const good = createModelAssets({ dir, fetch: fakeFetch().fetch, files: FILES });
    await good.install();
    // A swapped pin makes the same bytes unacceptable: the download fails and nothing is replaced (the files on disk keep their old verdict only by hash, so they now read as corrupt: the pin moved).
    const moved = createModelAssets({ dir, fetch: fakeFetch({ corrupt: true }).fetch, files: FILES });
    await expect(moved.install()).rejects.toBeInstanceOf(ModelAssetError);
    expect(readFileSync(path.join(dir, 'model_quantized.onnx'))).toEqual(MODEL);
    expect((await moved.status()).state).toBe('ready');
  });

  it('follows redirects only to the named hosts: another host, plain http, a port or credentials are refused at the hop', async () => {
    for (const target of ['https://evil.example/model', 'http://cdn-lfs.hf.co/x', 'https://cdn-lfs.hf.co:8443/x', 'https://user:pw@cdn-lfs.hf.co/x', 'https://huggingface.co.evil.example/x', 'https://127.0.0.1/x']) {
      const { fetch, seen } = fakeFetch({ redirectTo: target });
      const assets = createModelAssets({ dir: tmp(), fetch, files: FILES });
      await expect(assets.install(), target).rejects.toMatchObject({ code: 'host-not-allowed' });
      expect(seen.map((s) => new URL(s.url).hostname), target).toEqual(['huggingface.co']);
      expect((await assets.status()).lastError).toBe('host-not-allowed');
    }
  });

  it('follows a redirect to each CDN host Hugging Face documents for downloads', async () => {
    for (const host of ['us.aws.cdn.hf.co', 'us.gcp.cdn.hf.co', 'transfer.xethub-eu.hf.co']) {
      const assets = createModelAssets({ dir: tmp(), fetch: fakeFetch({ redirectTo: `https://${host}/repos/abc/file?sig=1` }).fetch, files: FILES });
      expect((await assets.install()).state, host).toBe('ready');
    }
  });

  it('refuses a pinned URL that is not on a named host and a non-200 or network failure as download-failed', async () => {
    const bad = createModelAssets({ dir: tmp(), fetch: fakeFetch().fetch, files: [{ ...FILES[0]!, url: 'https://example.com/model' }, FILES[1]!] });
    await expect(bad.install()).rejects.toMatchObject({ code: 'host-not-allowed' });
    const notFound = createModelAssets({ dir: tmp(), fetch: async () => new Response('no', { status: 404 }), files: FILES });
    await expect(notFound.install()).rejects.toMatchObject({ code: 'download-failed' });
    const down = createModelAssets({ dir: tmp(), fetch: async () => { throw new TypeError('ECONNREFUSED 10.0.0.1'); }, files: FILES });
    const error = (await down.install().catch((e: unknown) => e)) as Error;
    expect(error).toMatchObject({ code: 'download-failed' });
    expect(error.message).not.toContain('ECONNREFUSED');
  });

  it('allows one install at a time (busy) and reports downloading meanwhile', async () => {
    const dir = tmp();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = fakeFetch().fetch;
    const assets = createModelAssets({ dir, fetch: async (url, init) => { await gate; return inner(url, init); }, files: FILES });
    const first = assets.install();
    expect(assets.installing()).toBe(true);
    await expect(assets.install()).rejects.toMatchObject({ code: 'busy' });
    expect((await assets.status()).state).toBe('downloading');
    release();
    expect((await first).state).toBe('ready');
    expect(assets.installing()).toBe(false);
    expect(existsSync(path.join(dir, 'tokenizer.json'))).toBe(true);
  });
});
