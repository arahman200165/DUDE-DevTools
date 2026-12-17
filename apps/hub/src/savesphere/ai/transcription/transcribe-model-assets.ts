import { createModelAssets } from '../embeddings/model-assets.js';
import type { BaseFetch } from '../egress.js';
import type { ModelAssets, ModelAssetErrorCode, ModelStatus } from '../embeddings/model-assets.js';
import { TRANSCRIBE_MODEL_NAMES, TRANSCRIPTION_MODELS } from './transcribe-constants.js';
import type { TranscriptionModelName } from './transcribe-constants.js';
import path from 'node:path';

/**
 * The whisper.cpp model files (32-SS5, Milestone 1030; PD-256): the SAME opt-in, hash-pinned, owner-confirmed download as the embedding model (`embeddings/model-assets.ts`, Milestone 1028): one pinned file per model
 * (`ggml-<name>.bin`) in `data/models/transcription`, size and SHA-256 verified as it streams and renamed into place only when it verifies, redirects followed by hand through the one-shot model host list
 * (`AI_MODEL_DOWNLOAD_HOSTS`; `AI_EGRESS_ALLOWLIST` is NOT widened), status derived from the file (`not-installed | downloading | ready | corrupt`) with the verdict cached against size and modification time.
 * The status of a model is independent of the others; installing one never touches another.
 */
export interface TranscriptionModelAssets {
  status(model: TranscriptionModelName): Promise<ModelStatus>;
  /** The verified path of a model, or undefined unless it is `ready`. */
  pathOf(model: TranscriptionModelName): Promise<string | undefined>;
  install(model: TranscriptionModelName, options?: { signal?: AbortSignal }): Promise<ModelStatus>;
  installing(model: TranscriptionModelName): boolean;
  anyInstalling(): boolean;
}

export type { ModelAssetErrorCode, ModelStatus };

export function createTranscriptionModelAssets(options: { dir: string; fetch?: BaseFetch; models?: Partial<Record<TranscriptionModelName, { file: string; url: string; sha256: string; bytes: number }>> }): TranscriptionModelAssets {
  const assets = new Map<TranscriptionModelName, ModelAssets>();
  for (const name of TRANSCRIBE_MODEL_NAMES) {
    const spec = options.models?.[name] ?? TRANSCRIPTION_MODELS[name];
    assets.set(name, createModelAssets({ dir: options.dir, ...(options.fetch === undefined ? {} : { fetch: options.fetch }), files: [{ name: spec.file, url: spec.url, sha256: spec.sha256, bytes: spec.bytes }] }));
  }
  const of = (name: TranscriptionModelName): ModelAssets => assets.get(name) as ModelAssets;
  return {
    status: (name) => of(name).status(),
    async pathOf(name) {
      if ((await of(name).status()).state !== 'ready') return undefined;
      return path.join(options.dir, (options.models?.[name] ?? TRANSCRIPTION_MODELS[name]).file);
    },
    install: (name, installOptions) => of(name).install(installOptions),
    installing: (name) => of(name).installing(),
    anyInstalling: () => [...assets.values()].some((a) => a.installing()),
  };
}
