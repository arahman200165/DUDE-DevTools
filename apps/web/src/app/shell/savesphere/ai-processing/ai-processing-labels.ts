import type { SaveSphereAiKindStatus } from '@dude-devtools/contracts/hub';

/** Human labels for the AI job kinds (32-SS5, Milestone 1027). A kind this client does not know reads as its id, never blank. */
const KIND_LABELS: Readonly<Record<string, string>> = {
  'ai.embed': 'Embeddings',
  'ai.transcribe': 'Transcription',
  'ai.organize': 'Organization',
  'ai.summarize': 'Summaries',
  'ai.recognize-cloud': 'Cloud text recognition',
  'ai.resurface-rank': 'Resurfacing rank',
};

export const kindLabel = (kind: string): string => KIND_LABELS[kind] ?? kind;

/** Short plain sentences for the closed failure codes of the pipeline. A code not listed reads as the code itself. */
const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  'no-provider': 'No provider is set for this task.',
  'task-disabled': 'The task is turned off.',
  vault: 'Vault items are never processed.',
  'never-cloud': 'This item is marked to never leave the Hub.',
  'spend-cap': 'The monthly spending cap was reached.',
  'circuit-open': 'The provider failed repeatedly, so work is paused for a while.',
  timeout: 'The provider took too long to answer.',
  'provider-error': 'The provider reported an error.',
  'provider-refused': 'The provider refused the request.',
  'invalid-response': 'The provider sent an answer that could not be used.',
  'unsupported-slot': 'The provider cannot do this task.',
  'input-too-large': 'The item was too large to process.',
  aborted: 'The work was cancelled.',
  'engine-missing': 'The engine is not installed yet.',
  'model-not-installed': 'The embedding model is not installed on this Hub.',
  'not-found': 'The item no longer exists.',
  'malformed-job': 'The job could not be read and was dropped.',
  'sidecar-missing': 'The transcription program is not installed beside this Hub.',
  'needs-audio-extraction': 'The Hub cannot read this audio format. Convert it from the item page: your browser extracts the audio and sends it back as WAV.',
  'too-large': 'The recording is longer than 4 hours or larger than 200 MB.',
  cancelled: 'The transcription was cancelled.',
};

/** The closed refusals of cloud recognition (the slot's `CLOUD_REFUSALS`, the contract's `SAVESPHERE_CLOUD_REFUSALS`; a spec holds the three lists equal): why a page was not sent. */
export const CLOUD_REFUSAL_LABELS: Readonly<Record<string, string>> = {
  'no-provider': 'Cloud recognition is not set up: choose a cloud provider, turn the task on and add its key.',
  vault: 'Vault items are never sent.',
  'never-cloud': 'This item is marked to never leave the Hub.',
  'page-cap': 'The monthly cloud page limit is reached.',
  'unsupported-kind': 'The provider cannot read this kind of page.',
  'spend-cap': 'The monthly spending cap is zero or too low for this page.',
};
export const cloudRefusalLabel = (code: string): string => CLOUD_REFUSAL_LABELS[code] ?? code;

export const errorMessage = (code: string): string => ERROR_MESSAGES[code] ?? code;

export const TASK_STATE_LABELS: Readonly<Record<SaveSphereAiKindStatus['taskState'], string>> = { enabled: 'Enabled', disabled: 'Disabled', paused: 'Paused' };
export const taskStateLabel = (state: string): string => (TASK_STATE_LABELS as Readonly<Record<string, string>>)[state] ?? state;

const BACKFILL_LABELS: Readonly<Record<string, string>> = { idle: 'Idle', running: 'Running', done: 'Done', failed: 'Failed' };

/** One line for a kind's backfill, or '' when there is none: `Running: 120 scanned, 8 queued`. */
export function backfillSummary(backfill: SaveSphereAiKindStatus['backfill']): string {
  if (backfill === null) return '';
  return `${BACKFILL_LABELS[backfill.state] ?? backfill.state}: ${backfill.scanned} scanned, ${backfill.queued} queued`;
}

/** `processor@version` for a row, or the "not installed" / "none" wording when there is no processor. */
export const processorLabel = (processor: string | null, engine: 'ready' | 'missing'): string => (engine === 'missing' ? 'Not installed yet' : (processor ?? 'None'));

export const artifactKindLabel = (kind: string): string =>
  ({ embedding: 'Embedding', transcript: 'Transcript', summary: 'Summary', proposal: 'Organization proposal', thread: 'Thread' } as Readonly<Record<string, string>>)[kind] ?? kind;

/** The sentence for a failed status or action call: `unavailable` (the Hub answers 409 while the pipeline is not there) has its own, anything else the shared Hub-error text. */
export const UNAVAILABLE_MESSAGE = 'AI processing is not available on this Hub.';
export const isUnavailableCode = (code: string): boolean => code === 'unavailable' || code === 'conflict';

/** A local, minute-precision time for an ISO instant; the input unchanged when it does not parse. */
export function formatWhen(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const MODEL_STATE_LABELS: Readonly<Record<string, string>> = { 'not-installed': 'Not installed', downloading: 'Downloading…', ready: 'Installed', corrupt: 'Damaged: install again' };
export const modelStateLabel = (state: string): string => MODEL_STATE_LABELS[state] ?? state;

/** Why a transcription model cannot be chosen on this Hub. */
export const refusalLabel = (refusal: string): string => (refusal === 'container' ? 'Cannot run in a container' : refusal === 'low-memory' ? 'Needs 3 GiB or more of memory' : refusal);

/** `142 MB` for a model size (decimal megabytes, as the download is announced). */
export const formatBytes = (bytes: number): string => (bytes >= 1_000_000 ? `${Math.round(bytes / 1_000_000)} MB` : `${Math.max(0, Math.round(bytes / 1000))} kB`);
