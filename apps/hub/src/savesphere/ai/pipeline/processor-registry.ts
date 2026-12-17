import { createHash } from 'node:crypto';
import type { Db } from '@dude-devtools/sqlite-store';
import type { Broker } from '@dude-devtools/savesphere-ai';
import { AiJobFailure } from './failures.js';
import { AI_JOB_KINDS, isAiJobKind } from './job-kinds.js';
import type { AiJobKind } from './job-kinds.js';
import type { AiArtifacts } from './artifacts.js';
import type { AiSource } from './source.js';

/**
 * Processors and versions (32-SS5, Milestone 1027; PD-254). A processor is the code that turns one item (or block, or recording) into one derived artifact for ONE job kind. It has a stable `name` (what
 * `derived_artifacts.processor` holds, so renaming one orphans every artifact it made) and a `version` (`processor_version`, at most 32 characters): changing the version is how the owner's data is re-made, and it is
 * LAZY. Nothing re-runs when a processor is registered: the backfill (`pipeline.ts`) finds the items whose newest artifact is from another version and queues them in bounded, resumable batches, and the old artifact stays
 * until its replacement is recorded (`artifacts.ts`). The identity of a run is (item or block, content hash, processor name, version) (the queue idempotency key and the `derived_artifacts` unique index).
 *
 * **How a later milestone plugs in.** Build the real processor and register it ONCE at start, beside the Hub's AI wiring (`createHubAiPipeline(...).processors.register(...)`, or the `registerAiProcessor` it returns):
 *
 *     pipeline.registerAiProcessor({ kind: 'ai.embed', name: 'embed.bge-small', version: '1.5-int8', run: async (job) => { ... } });
 *
 * The job payload the queue carries is `{ itemId, contentHash, processor: '<name>@<version>', blockId?, attachmentId? }` (`AiJobPayload`); `run` receives it parsed as `job.target`, the broker (`job.ai`, the ONLY path to a
 * provider), the capped source readers (`job.source`) and the artifact writer (`job.artifacts`). It returns what it did; it throws an `AiError` (mapped to the closed code, transient ones retried) or an `AiJobFailure`.
 * Registering a processor for a kind REPLACES the one there (the fail-closed stub until its milestone), so there is exactly one active processor per kind.
 */
export interface AiProvenance {
  /** The processor's stable name. */
  name: string;
  /** The processor's version. */
  version: string;
  /** The provider id the broker resolved (`anthropic`, a local server's id, `local` for an on-host engine such as whisper.cpp). */
  provider: string;
  /** The model id the call used (for an engine, its model file or id). */
  model: string;
  /** ISO-8601 UTC. */
  at: string;
}

/** What a job is about. `contentHash` is the SHA-256 of the input: an item's text (the hash of its block hashes), a block's text, or an attachment's bytes. */
export interface AiTarget {
  itemId: string;
  contentHash: string;
  /** Set for a block-level job (`ai.embed`). */
  blockId?: string;
  /** Set for a recording (`ai.transcribe`) or an image or PDF (`ai.recognize-cloud`). */
  attachmentId?: string;
  /** `ai.recognize-cloud` only: the 1-based page of a PDF, or 0 for a single image. */
  page?: number;
  /** `ai.recognize-cloud` only: which broker slot reads the page (`vision-ocr` for printed text, `handwriting`). Absent means `vision-ocr`. */
  mode?: 'vision-ocr' | 'handwriting';
}

export interface AiProcessorRun {
  readonly kind: AiJobKind;
  readonly target: AiTarget;
  readonly signal: AbortSignal;
  readonly now: () => number;
  /** The broker: the only way to reach a provider. */
  readonly ai: { readonly broker: Broker };
  /** The item's text and attachments, capped (`input-too-large` with the closed code when a cap is passed). */
  readonly source: AiSource;
  readonly artifacts: AiArtifacts;
  readonly processor: { readonly name: string; readonly version: string };
  readonly db: Db;
}

export type AiProcessorOutcome =
  | { outcome: 'recorded'; artifactId: string; summary?: string }
  | { outcome: 'unchanged'; summary?: string }
  | { outcome: 'skipped'; reason: string; summary?: string }
  /** The call was refused (a cap, no provider): the job is FINAL and not retried; the owner changes the cause and asks again. Reported in the kind's status (`refused`). */
  | { outcome: 'refused'; code: string; summary?: string };

export interface AiProcessor {
  readonly kind: AiJobKind;
  /** `^[a-z][a-z0-9._-]{0,63}$`. */
  readonly name: string;
  /** 1 to 32 characters. */
  readonly version: string;
  /**
   * A placeholder that fails closed with `engine-missing` until its milestone supplies the engine. The triggers and the backfill never enqueue work for a stub (nothing could run), so an owner who turns the task on
   * sees "engine missing" in the Processing panel and not a queue of failed jobs; an explicit enqueue still fails the job closed, non-retryable.
   */
  readonly stub?: boolean;
  /** The units of work an item has for this kind, when the default (one text target; one per audio or video attachment for `ai.transcribe`) is wrong. */
  targets?(db: Db, itemId: string): AiTarget[];
  /** Whether the work for `target` is already done by THIS processor version; the default looks for an `ok` or `failed` artifact of the kind with this name, version and source hash. */
  isCurrent?(db: Db, target: AiTarget): boolean;
  run(job: AiProcessorRun): Promise<AiProcessorOutcome>;
}

export const PROCESSOR_NAME_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/u;
export const PROCESSOR_VERSION_MAX = 32;

export interface AiProcessorRegistry {
  /** Registers (or replaces) the active processor of `processor.kind`. Throws for an invalid kind, name or version. */
  register(processor: AiProcessor): void;
  get(kind: AiJobKind): AiProcessor | undefined;
  list(): readonly AiProcessor[];
  /** `name@version` of the active processor of a kind, or undefined. */
  identity(kind: AiJobKind): string | undefined;
}

export const processorIdentity = (name: string, version: string): string => `${name}@${version}`;

export function createAiProcessorRegistry(initial: readonly AiProcessor[] = []): AiProcessorRegistry {
  const byKind = new Map<AiJobKind, AiProcessor>();
  const registry: AiProcessorRegistry = {
    register(processor) {
      if (!isAiJobKind(processor.kind)) throw new Error('The AI processor kind is not one of the closed AI job kinds.');
      if (!PROCESSOR_NAME_PATTERN.test(processor.name)) throw new Error('The AI processor name is not valid.');
      if (processor.version.length < 1 || processor.version.length > PROCESSOR_VERSION_MAX) throw new Error('The AI processor version must be 1 to 32 characters.');
      byKind.set(processor.kind, processor);
    },
    get: (kind) => byKind.get(kind),
    list: () => AI_JOB_KINDS.flatMap((kind) => { const p = byKind.get(kind); return p === undefined ? [] : [p]; }),
    identity: (kind) => { const p = byKind.get(kind); return p === undefined ? undefined : processorIdentity(p.name, p.version); },
  };
  for (const processor of initial) registry.register(processor);
  return registry;
}

/** The provenance of one artifact: the processor, the provider and model the broker resolved, and the time. */
export function buildProvenance(processor: { name: string; version: string }, call: { provider: string; model: string }, at: number): AiProvenance {
  return { name: processor.name, version: processor.version, provider: call.provider, model: call.model, at: new Date(at).toISOString() };
}

/** A hash of the provenance's provider and model, for `derived_artifacts.params_hash` (visible when a model changes; not part of the identity). */
export const provenanceHash = (provenance: Pick<AiProvenance, 'provider' | 'model'>): string => createHash('sha256').update(`${provenance.provider}\n${provenance.model}`).digest('hex').slice(0, 16);

/**
 * The fail-closed placeholder of a kind whose engine arrives in a later milestone (embed 1028, transcribe 1030, recognize-cloud 1031, organize 1032, resurface-rank later). Every run throws the non-retryable
 * `engine-missing`; the name carries `.none` and the version `0`, so a real processor under any name or version is a different identity.
 */
export function createStubProcessor(kind: AiJobKind): AiProcessor {
  return {
    kind, name: `${kind.slice(3)}.none`, version: '0', stub: true,
    run: () => Promise.reject(new AiJobFailure('engine-missing')),
  };
}
