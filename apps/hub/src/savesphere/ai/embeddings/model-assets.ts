import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { AI_MODEL_DOWNLOAD_HOSTS } from '../egress.js';
import type { BaseFetch } from '../egress.js';
import { EMBEDDING_MODEL_FILES } from './embed-constants.js';
import type { EmbeddingModelFile } from './embed-constants.js';
import type { ModelPaths } from './embed-runner.js';

/**
 * The embedding model files (32-SS5, Milestone 1028; PD-255): the int8 ONNX model (34.0 MB) and its `tokenizer.json` (0.7 MB), an OPT-IN, HASH-PINNED download into the data directory (`data/models/embeddings`), never
 * bundled and never in a backup. The pattern is the Hub's other pinned downloads (cloudflared, sqlite-vec): the URLs are commit-pinned, the expected SHA-256 and size of every file are constants
 * (`embed-constants.ts`, taken from the files the spike ran), and a byte that differs is a refusal.
 *
 * - **Status** is `not-installed` (no file), `downloading` (an install is running), `ready` (both files present with the pinned size and hash) or `corrupt` (a file is there but is not the pinned one). It is derived from
 *   the files, so a restart or a hand-edited file is always reflected; a file is hashed once and the verdict is cached against its size and modification time.
 * - **Install** is owner-confirmed (the route requires step-up) and is the only code that reaches the network for the model. It downloads both files to `.part` files, verifies size and SHA-256 of each as it streams,
 *   and renames them into place only when BOTH verify, so a failed or interrupted install leaves the previous state. Only the pinned URLs are fetched; the redirect targets must be the exact named hosts of
 *   `AI_MODEL_DOWNLOAD_HOSTS` (https, port 443, no credentials, at most four hops); the shared AI egress allowlist (`AI_EGRESS_ALLOWLIST`) is NOT widened and no other request can use these hosts.
 * - **Closed errors** (`ModelAssetError.code`): `download-failed`, `hash-mismatch`, `host-not-allowed`, `too-large`, `busy`, `write-failed`, `aborted`. No URL, header, path or body is ever in one.
 *
 * Not address-pinned (unlike the local-endpoint fetch): the hosts are fixed public names and every byte is verified against the pinned hash, so a hostile answer can only fail the install.
 */
export type EmbeddingModelState = 'not-installed' | 'downloading' | 'ready' | 'corrupt';
export type ModelAssetErrorCode = 'download-failed' | 'hash-mismatch' | 'host-not-allowed' | 'too-large' | 'busy' | 'write-failed' | 'aborted';

export class ModelAssetError extends Error {
  override readonly name = 'ModelAssetError';
  constructor(readonly code: ModelAssetErrorCode) {
    super(`The embedding model download failed (${code}).`);
  }
}

export interface ModelFileStatus { name: string; present: boolean; verified: boolean; bytes: number }
export interface ModelStatus {
  state: EmbeddingModelState;
  /** Bytes of the pinned files in total (what an install downloads). */
  totalBytes: number;
  files: ModelFileStatus[];
  /** The closed code of the last failed install in this process, or null. */
  lastError: ModelAssetErrorCode | null;
}

export interface ModelAssets {
  status(): Promise<ModelStatus>;
  /** The verified file paths, or undefined unless the state is `ready`. */
  paths(): Promise<ModelPaths | undefined>;
  /** Downloads and verifies both files. Throws `ModelAssetError`; resolves with the new status. One install at a time (`busy`). */
  install(options?: { signal?: AbortSignal }): Promise<ModelStatus>;
  installing(): boolean;
}

export interface ModelAssetsOptions {
  /** The model directory (`HubPaths.embeddingModelsDir`). */
  dir: string;
  /** The `fetch` of the download (a spec passes a fake); the default is the platform's. */
  fetch?: BaseFetch;
  files?: readonly EmbeddingModelFile[];
}

const MAX_HOPS = 4;
const HOSTS: ReadonlySet<string> = new Set(AI_MODEL_DOWNLOAD_HOSTS);

function checkDownloadUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ModelAssetError('host-not-allowed'); }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || (url.port !== '' && url.port !== '443') || !HOSTS.has(url.hostname.toLowerCase())) throw new ModelAssetError('host-not-allowed');
  return url;
}

/** One GET that follows redirects by hand, re-checking the host at every hop. */
async function fetchPinned(base: BaseFetch, start: string, signal: AbortSignal | undefined): Promise<Response> {
  let current = checkDownloadUrl(start);
  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    let response: Response;
    try {
      response = await base(current.href, { method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store', headers: { accept: 'application/octet-stream' }, ...(signal === undefined ? {} : { signal }) });
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name === 'AbortError') throw new ModelAssetError('aborted');
      throw new ModelAssetError('download-failed');
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      try { await response.body?.cancel(); } catch { /* best effort */ }
      if (location === null) throw new ModelAssetError('download-failed');
      let next: URL;
      try { next = new URL(location, current); } catch { throw new ModelAssetError('download-failed'); }
      current = checkDownloadUrl(next.href);
      continue;
    }
    if (response.status !== 200 || response.body === null) {
      try { await response.body?.cancel(); } catch { /* best effort */ }
      throw new ModelAssetError('download-failed');
    }
    return response;
  }
  throw new ModelAssetError('download-failed');
}

/** Streams a response to `target` hashing as it goes; the size is bounded by the pinned size and checked at the end. */
async function streamTo(response: Response, target: string, file: EmbeddingModelFile): Promise<void> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > file.bytes) { try { await response.body?.cancel(); } catch { /* best effort */ } throw new ModelAssetError('too-large'); }
  const hash = createHash('sha256');
  let total = 0;
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(target, 'w');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > file.bytes) { try { await reader.cancel(); } catch { /* best effort */ } throw new ModelAssetError('too-large'); }
      hash.update(value);
      await handle.write(value);
    }
  } catch (error) {
    if (error instanceof ModelAssetError) throw error;
    if ((error as { name?: unknown } | null)?.name === 'AbortError') throw new ModelAssetError('aborted');
    throw new ModelAssetError(handle === undefined ? 'write-failed' : 'download-failed');
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
    await handle?.close().catch(() => undefined);
  }
  if (total !== file.bytes || hash.digest('hex') !== file.sha256) throw new ModelAssetError('hash-mismatch');
}

/** Streams a file through SHA-256 (a whisper model is up to 488 MB: never read whole into memory). */
async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export function createModelAssets(options: ModelAssetsOptions): ModelAssets {
  const files = options.files ?? EMBEDDING_MODEL_FILES;
  const base: BaseFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
  const verdicts = new Map<string, { size: number; mtimeMs: number; ok: boolean }>();
  let running = false;
  let lastError: ModelAssetErrorCode | null = null;
  const fileOf = (file: EmbeddingModelFile): string => path.join(options.dir, file.name);

  async function inspect(file: EmbeddingModelFile): Promise<ModelFileStatus> {
    let info;
    try { info = await stat(fileOf(file)); } catch { return { name: file.name, present: false, verified: false, bytes: 0 }; }
    if (!info.isFile()) return { name: file.name, present: true, verified: false, bytes: 0 };
    const cached = verdicts.get(file.name);
    if (cached !== undefined && cached.size === info.size && cached.mtimeMs === info.mtimeMs) return { name: file.name, present: true, verified: cached.ok, bytes: info.size };
    const ok = info.size === file.bytes && (await sha256OfFile(fileOf(file))) === file.sha256;
    verdicts.set(file.name, { size: info.size, mtimeMs: info.mtimeMs, ok });
    return { name: file.name, present: true, verified: ok, bytes: info.size };
  }

  async function status(): Promise<ModelStatus> {
    const inspected = await Promise.all(files.map(inspect));
    const state: EmbeddingModelState = running ? 'downloading' : inspected.every((f) => f.verified) ? 'ready' : inspected.some((f) => f.present) ? 'corrupt' : 'not-installed';
    return { state, totalBytes, files: inspected, lastError };
  }

  async function paths(): Promise<ModelPaths | undefined> {
    if ((await status()).state !== 'ready') return undefined;
    const model = files.find((f) => f.name === 'model_quantized.onnx') as EmbeddingModelFile;
    const tokenizer = files.find((f) => f.name === 'tokenizer.json') as EmbeddingModelFile;
    return { modelPath: fileOf(model), tokenizerPath: fileOf(tokenizer) };
  }

  async function install(installOptions: { signal?: AbortSignal } = {}): Promise<ModelStatus> {
    if (running) throw new ModelAssetError('busy');
    running = true;
    lastError = null;
    const parts = files.map((f) => `${fileOf(f)}.part`);
    try {
      try { await mkdir(options.dir, { recursive: true }); } catch { throw new ModelAssetError('write-failed'); }
      for (const [i, file] of files.entries()) {
        const response = await fetchPinned(base, file.url, installOptions.signal);
        await streamTo(response, parts[i] as string, file);
      }
      // Both verified: only now do they replace what was there.
      try { for (const [i, file] of files.entries()) { await rename(parts[i] as string, fileOf(file)); verdicts.delete(file.name); } } catch { throw new ModelAssetError('write-failed'); }
    } catch (error) {
      lastError = error instanceof ModelAssetError ? error.code : 'download-failed';
      throw error instanceof ModelAssetError ? error : new ModelAssetError('download-failed');
    } finally {
      running = false;
      for (const part of parts) await rm(part, { force: true }).catch(() => undefined);
    }
    return status();
  }

  return { status, paths, install, installing: () => running };
}
