import type {
  SaveSphereAiProcessingStatus,
  SaveSphereAiProvider,
  SaveSphereAiProviderConfirmation,
  SaveSphereAiSettings,
  SaveSphereAiTask,
} from '@dude-devtools/contracts/hub';
import { SAVESPHERE_AI_CAP_MAX_MICRO_USD, SAVESPHERE_AI_PRICE_MAX_MICRO_USD } from '@dude-devtools/contracts/hub';

/**
 * The pure view model of the AI settings area (32-SS5, Milestone 1033, PD-252, PD-253, PD-264): money in integer micro-USD without floating point, which providers can serve which task, whether a task may be
 * turned on, the two-step local endpoint confirmation as a state machine, and the lifecycle of a write-only key. Nothing here touches Angular, the Hub or the DOM.
 */

/* ---------------------------------------------------------------- money */

const MICRO = 1_000_000;

export type MoneyParse = { ok: true; microUsd: number } | { ok: false; reason: string };

/**
 * Dollars typed by the owner to integer micro-USD, with string arithmetic only (never `x * 1e6`): up to six decimals, no sign, no exponent, no separators. Whole numbers above `maxMicroUsd` are refused.
 * `1e6` and `-1` are refused as input text (an exponent or a sign is not a dollar amount); the number form below accepts a finite non-negative number.
 */
export function parseDollars(text: string, maxMicroUsd: number = SAVESPHERE_AI_CAP_MAX_MICRO_USD): MoneyParse {
  const t = text.trim().replace(/^\$/u, '');
  if (t === '') return { ok: false, reason: 'Enter an amount in dollars.' };
  if (t.startsWith('-')) return { ok: false, reason: 'An amount cannot be negative.' };
  const match = /^(\d{1,13})(?:\.(\d{0,6}))?$/u.exec(t);
  if (match === null) return { ok: false, reason: /^\d+\.\d{7,}$/u.test(t) ? 'Use at most six decimal places.' : 'Enter a plain amount such as 5 or 2.50.' };
  const micro = Number(match[1]) * MICRO + Number((match[2] ?? '').padEnd(6, '0'));
  if (!Number.isSafeInteger(micro)) return { ok: false, reason: 'That amount is too large.' };
  if (micro > maxMicroUsd) return { ok: false, reason: `The most allowed is ${formatUsd(maxMicroUsd)}.` };
  return { ok: true, microUsd: micro };
}

/** A JavaScript number of dollars to micro-USD: rounded through a six-decimal string so `0.1 + 0.2` is 300,000, never 300,000.00000000004. NaN, infinities and negatives are refused. */
export function dollarsToMicroUsd(dollars: number, maxMicroUsd: number = SAVESPHERE_AI_CAP_MAX_MICRO_USD): MoneyParse {
  if (typeof dollars !== 'number' || !Number.isFinite(dollars)) return { ok: false, reason: 'Enter an amount in dollars.' };
  if (dollars < 0) return { ok: false, reason: 'An amount cannot be negative.' };
  if (dollars > maxMicroUsd / MICRO) return { ok: false, reason: `The most allowed is ${formatUsd(maxMicroUsd)}.` };
  return parseDollars(dollars.toFixed(6), maxMicroUsd);
}

/** Micro-USD as dollars: at least two decimals, up to six, no rounding (`1_500_000` is `$1.50`, `24` is `$0.000024`). Integer math only. */
export function formatUsd(microUsd: number): string {
  const whole = Math.trunc(microUsd / MICRO);
  const frac = String(Math.trunc(microUsd % MICRO)).padStart(6, '0').replace(/0+$/u, '').padEnd(2, '0');
  return `$${whole.toLocaleString('en-US')}.${frac}`;
}

/** The dollars of a micro-USD amount as the text a field holds (no symbol, no grouping): `5000000` is `5`, `2500000` is `2.5`. */
export function microUsdToField(microUsd: number): string {
  const whole = Math.trunc(microUsd / MICRO);
  const frac = String(Math.trunc(microUsd % MICRO)).padStart(6, '0').replace(/0+$/u, '');
  return frac === '' ? String(whole) : `${String(whole)}.${frac}`;
}

export const parsePrice = (text: string): MoneyParse => parseDollars(text, SAVESPHERE_AI_PRICE_MAX_MICRO_USD);

/** Month-to-date spend against the cap: a percentage clamped to 0..100 for the meter, and a sentence that does not depend on colour. */
export interface SpendMeter {
  percent: number;
  text: string;
  state: 'no-cap' | 'ok' | 'near' | 'exceeded';
}
export function spendMeter(spentMicroUsd: number, capMicroUsd: number): SpendMeter {
  if (capMicroUsd <= 0) return { percent: 0, state: 'no-cap', text: `${formatUsd(spentMicroUsd)} spent this month. The cap is $0.00, so no cloud call can run.` };
  const percent = Math.min(100, Math.floor((spentMicroUsd * 100) / capMicroUsd));
  const state = spentMicroUsd >= capMicroUsd ? 'exceeded' : percent >= 80 ? 'near' : 'ok';
  const tail = state === 'exceeded' ? ' The cap is reached: cloud calls are refused until next month or until you raise it.' : state === 'near' ? ' You are close to the cap.' : '';
  return { percent, state, text: `${formatUsd(spentMicroUsd)} of ${formatUsd(capMicroUsd)} used this month (${String(percent)}%).${tail}` };
}

/* ---------------------------------------------------------------- tasks and providers */

export const TASK_LABELS: Readonly<Record<SaveSphereAiTask, string>> = {
  organization: 'Organization',
  summaries: 'Summaries',
  copilot: 'Copilot',
  'cloud-recognition': 'Cloud text recognition',
  transcription: 'Transcription',
  embeddings: 'Embeddings (semantic search)',
  'resurface-rank': 'Resurfacing rank',
};

/** The task order of the table. */
export const TASK_ORDER: readonly SaveSphereAiTask[] = ['organization', 'summaries', 'cloud-recognition', 'embeddings', 'transcription', 'copilot', 'resurface-rank'];

export type ProviderSlot = 'chat' | 'embeddings' | 'vision' | 'handwriting' | 'transcription';

/** The slots a task needs (any one of them), as `TASK_SLOTS` of `@dude-devtools/savesphere-ai`; a Hub spec holds the task list equal to the contract's. */
export const TASK_NEEDS: Readonly<Record<SaveSphereAiTask, readonly ProviderSlot[]>> = {
  organization: ['chat'],
  summaries: ['chat'],
  copilot: ['chat'],
  'cloud-recognition': ['vision', 'handwriting'],
  transcription: ['transcription'],
  embeddings: ['embeddings'],
  'resurface-rank': ['embeddings'],
};

/** The slots a provider KIND implements in this build: the local adapter does chat, embeddings and vision; Anthropic does chat, vision and handwriting (PD-253). No adapter implements `transcription` (it runs on the Hub). */
export const KIND_SLOTS: Readonly<Record<SaveSphereAiProvider['kind'], readonly ProviderSlot[]>> = {
  'local-openai': ['chat', 'embeddings', 'vision'],
  anthropic: ['chat', 'vision', 'handwriting'],
};

/** Tasks that run on the Hub itself with no provider: embeddings (the local model) and transcription (whisper.cpp). A provider is optional for them. */
export const LOCAL_ENGINE_TASKS: readonly SaveSphereAiTask[] = ['embeddings', 'transcription', 'resurface-rank'];

export interface Eligibility {
  eligible: boolean;
  /** Why not, in plain words; '' when eligible. */
  reason: string;
}

/** Whether a provider can serve a task: the slot it implements and whether this Hub build has its adapter. */
export function providerEligibility(task: SaveSphereAiTask, provider: Pick<SaveSphereAiProvider, 'kind' | 'adapterReady' | 'label'>): Eligibility {
  if (!provider.adapterReady) return { eligible: false, reason: `${provider.label}: this Hub build has no adapter for it.` };
  const slots = KIND_SLOTS[provider.kind];
  if (!TASK_NEEDS[task].some((slot) => slots.includes(slot))) {
    const kind = provider.kind === 'anthropic' ? 'The Anthropic provider' : 'A local provider';
    return { eligible: false, reason: `${kind} cannot do ${TASK_LABELS[task].toLowerCase()}: it needs ${TASK_NEEDS[task].join(' or ')}.` };
  }
  return { eligible: true, reason: '' };
}

export function eligibleProviders(task: SaveSphereAiTask, providers: readonly SaveSphereAiProvider[]): Array<{ provider: SaveSphereAiProvider; eligibility: Eligibility }> {
  return providers.map((provider) => ({ provider, eligibility: providerEligibility(task, provider) }));
}

export type TaskStatus = 'enabled' | 'disabled' | 'paused' | 'no-provider' | 'later-release';

/** Tasks that run as a Hub service answering a request, not as a queued job (Milestone 1035): the Copilot has no job kind and no processor row, and is switched on like any other chat task. */
export const SERVICE_TASKS: readonly SaveSphereAiTask[] = ['copilot'];

/** The job kind of each task whose processing status row says whether a processor exists; a `SERVICE_TASKS` task (`copilot`) has no job kind. */
const TASK_KIND: Readonly<Partial<Record<SaveSphereAiTask, string>>> = {
  organization: 'ai.organize',
  summaries: 'ai.summarize',
  'cloud-recognition': 'ai.recognize-cloud',
  transcription: 'ai.transcribe',
  embeddings: 'ai.embed',
  'resurface-rank': 'ai.resurface-rank',
};

/**
 * A task with no processor yet (none does now: `resurface-rank` is a Hub service over stored vectors since Milestone 1038) is "later release" and cannot be switched on; the Copilot is a Hub service and is always available to switch on (Milestone 1035). When the
 * processing status is not known no task is marked.
 */
export function hasProcessor(task: SaveSphereAiTask, processing: SaveSphereAiProcessingStatus | null): boolean {
  if (processing === null || SERVICE_TASKS.includes(task)) return true;
  const kind = TASK_KIND[task];
  if (kind === undefined) return false;
  const row = processing.kinds.find((k) => k.kind === kind);
  return row !== undefined && row.processor !== null;
}

export function taskStatus(task: SaveSphereAiTask, settings: SaveSphereAiSettings, processing: SaveSphereAiProcessingStatus | null): TaskStatus {
  if (!hasProcessor(task, processing)) return 'later-release';
  const entry = settings.tasks[task];
  if (!entry.enabled) return 'disabled';
  if (settings.paused) return 'paused';
  const needsProvider = !LOCAL_ENGINE_TASKS.includes(task);
  const provider = entry.providerId === undefined ? undefined : settings.providers.find((p) => p.id === entry.providerId);
  if (needsProvider && (provider === undefined || !provider.adapterReady)) return 'no-provider';
  return 'enabled';
}

export const STATUS_LABELS: Readonly<Record<TaskStatus, string>> = {
  enabled: 'Enabled',
  disabled: 'Disabled',
  paused: 'Paused',
  'no-provider': 'No provider',
  'later-release': 'Coming in a later release',
};

/** Acknowledgements are per task and provider and live only in the open page: `organization|claude`. */
export const ackKey = (task: SaveSphereAiTask, providerId: string): string => `${task}|${providerId}`;

export interface EnableDecision {
  ok: boolean;
  /** Plain reason when blocked; '' otherwise. */
  reason: string;
  /** True when the owner must read the disclosure and tick the acknowledgement first. */
  needsAck: boolean;
}

/**
 * May this task be turned on now? Blocked: a task with no processor; a task that needs a provider and has none, or whose provider cannot serve it; a CLOUD task whose disclosure was not acknowledged. A cloud task with a
 * zero cap is allowed (the Hub says no call will run, and the warning is shown), as the Hub does.
 */
export function canEnableTask(
  task: SaveSphereAiTask,
  settings: SaveSphereAiSettings,
  processing: SaveSphereAiProcessingStatus | null,
  acked: ReadonlySet<string>,
  chosenProviderId: string | undefined = settings.tasks[task].providerId,
): EnableDecision {
  if (!hasProcessor(task, processing)) return { ok: false, needsAck: false, reason: 'This task is coming in a later release.' };
  const provider = chosenProviderId === undefined ? undefined : settings.providers.find((p) => p.id === chosenProviderId);
  if (chosenProviderId !== undefined && provider === undefined) return { ok: false, needsAck: false, reason: 'The chosen provider no longer exists.' };
  if (provider === undefined) {
    return LOCAL_ENGINE_TASKS.includes(task) ? { ok: true, needsAck: false, reason: '' } : { ok: false, needsAck: false, reason: 'Choose a provider first.' };
  }
  const eligibility = providerEligibility(task, provider);
  if (!eligibility.eligible) return { ok: false, needsAck: false, reason: eligibility.reason };
  if (provider.egress === 'cloud' && !acked.has(ackKey(task, provider.id))) return { ok: false, needsAck: true, reason: 'Read what is sent and tick the acknowledgement first.' };
  return { ok: true, needsAck: false, reason: '' };
}

/**
 * Changing the provider of a task. Moving an ENABLED task to a cloud provider whose disclosure was not acknowledged turns the task off in the same update, so nothing is ever sent to a provider the owner has not
 * read about; the owner then turns it on again with the acknowledgement. The model choice is cleared (a model belongs to its provider).
 */
export function planProviderChange(
  task: SaveSphereAiTask,
  settings: SaveSphereAiSettings,
  providerId: string | null,
  acked: ReadonlySet<string>,
): { update: { enabled?: false; providerId: string | null; model: null }; turnedOff: boolean } {
  const provider = providerId === null ? undefined : settings.providers.find((p) => p.id === providerId);
  const enabled = settings.tasks[task].enabled;
  const mustTurnOff = enabled && provider !== undefined && provider.egress === 'cloud' && !acked.has(ackKey(task, provider.id));
  return mustTurnOff ? { update: { enabled: false, providerId, model: null }, turnedOff: true } : { update: { providerId, model: null }, turnedOff: false };
}

/** The disclosure for the egress class of a task's chosen provider; `local` text for a local provider or a Hub-engine task, `cloud` text for a cloud one. */
export function disclosureTextFor(
  entry: { local: string; cloud: string } | undefined,
  provider: Pick<SaveSphereAiProvider, 'egress'> | undefined,
): string {
  if (entry === undefined) return '';
  return provider?.egress === 'cloud' ? entry.cloud : entry.local;
}

/* ---------------------------------------------------------------- the two-step endpoint confirmation */

export interface EndpointRequest {
  id: string;
  label: string;
  baseUrl: string;
  models: string[];
}

export type EndpointFlow =
  | { state: 'idle' }
  | { state: 'submitting'; request: EndpointRequest; confirmToken?: string }
  | { state: 'confirming'; request: EndpointRequest; confirmToken: string; host: string; port: number; plaintext: boolean; expiresAtMs: number }
  | { state: 'added'; providerId: string }
  | { state: 'failed'; request: EndpointRequest; message: string };

export type EndpointEvent =
  | { type: 'submit'; request: EndpointRequest }
  | { type: 'preview'; preview: SaveSphereAiProviderConfirmation }
  | { type: 'confirm' }
  | { type: 'added'; providerId: string }
  | { type: 'failed'; message: string }
  | { type: 'cancel' }
  | { type: 'reset' };

/**
 * The two-step confirmation of a local endpoint outside the private range as a state machine. `submit` sends the first request; the Hub answers either the added provider (`added`) or the preview, which moves to `confirming`,
 * naming the exact host and port. Only `confirm` from `confirming` sends the second request with the single-use token; `cancel` discards the token and everything with it. A token is never reused: any outcome of the
 * second request (success or failure) ends the confirming state, and a failed second request needs a fresh first request, so a spent or expired token can never be sent again.
 */
export function reduceEndpointFlow(state: EndpointFlow, event: EndpointEvent): EndpointFlow {
  switch (event.type) {
    case 'submit':
      return state.state === 'idle' || state.state === 'failed' || state.state === 'added' ? { state: 'submitting', request: event.request } : state;
    case 'preview':
      return state.state === 'submitting' && state.confirmToken === undefined
        ? { state: 'confirming', request: state.request, confirmToken: event.preview.confirmToken, host: event.preview.host, port: event.preview.port, plaintext: event.preview.plaintext, expiresAtMs: Date.parse(event.preview.expiresAt) }
        : state;
    case 'confirm':
      return state.state === 'confirming' ? { state: 'submitting', request: state.request, confirmToken: state.confirmToken } : state;
    case 'added':
      return state.state === 'submitting' ? { state: 'added', providerId: event.providerId } : state;
    case 'failed':
      return state.state === 'submitting' ? { state: 'failed', request: state.request, message: event.message } : state;
    case 'cancel':
      return state.state === 'confirming' || state.state === 'submitting' || state.state === 'failed' ? { state: 'idle' } : state;
    case 'reset':
      return { state: 'idle' };
  }
}

/** The token is single use and lasts 60 seconds; once past `expiresAtMs` the confirm button is disabled and the owner starts again. */
export const endpointConfirmExpired = (state: Extract<EndpointFlow, { state: 'confirming' }>, nowMs: number): boolean => Number.isFinite(state.expiresAtMs) && nowMs >= state.expiresAtMs;

/** The consequence in words, naming the exact host and port (the confirm panel's text). */
export function endpointConsequence(host: string, port: number, plaintext: boolean): string {
  return `Allow this Hub to send your notes' text to ${host} on port ${String(port)}${plaintext ? ', over an unencrypted connection (anyone on the path could read it)' : ''}. It is outside your private network. Nothing is saved until you confirm.`;
}

export const isPreview = (value: unknown): value is SaveSphereAiProviderConfirmation => typeof value === 'object' && value !== null && (value as { status?: unknown }).status === 'confirmation-required';

/** The provider id the add form derives from a label: lower case letters, digits, `-` and `_`, starting with a letter or digit, 48 at most; '' when nothing usable is left. */
export function providerIdFromLabel(label: string, taken: readonly string[]): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40);
  if (base === '') return '';
  if (!taken.includes(base)) return base;
  for (let n = 2; n < 100; n += 1) if (!taken.includes(`${base}-${String(n)}`)) return `${base}-${String(n)}`;
  return '';
}

/* ---------------------------------------------------------------- the write-only key */

export const KEY_MIN = 8;
export const KEY_MAX = 512;
/** The shape the Hub accepts (printable ASCII, no space); the same test the adapter applies before a key reaches a header. */
const KEY_SHAPE = /^[\u0021-\u007e]+$/u;

export type KeyCheck = { ok: true } | { ok: false; reason: string };
/** The reason names no part of the key. */
export function checkKeyShape(key: string): KeyCheck {
  if (key.length < KEY_MIN) return { ok: false, reason: `A key is at least ${String(KEY_MIN)} characters.` };
  if (key.length > KEY_MAX) return { ok: false, reason: `A key is at most ${String(KEY_MAX)} characters.` };
  if (!KEY_SHAPE.test(key)) return { ok: false, reason: 'A key has no spaces or unusual characters. Paste it again without extra text.' };
  return { ok: true };
}

/** The minimal field the key lifecycle needs: anything with a `value`. */
export interface KeyField {
  value: string;
}

/**
 * The key lifecycle: read the field, CLEAR IT AT ONCE (before any request, validation or await), and hand the key on only as a local value to the one call that sends it. The key is never returned in a state object, never
 * put in a signal and never part of an error: a shape failure reports the reason only. Resolves to what the caller shows: only presence.
 */
export async function submitKey(
  field: KeyField,
  send: (key: string) => Promise<{ keyPresent: boolean }>,
): Promise<{ status: 'invalid'; reason: string } | { status: 'sent'; keyPresent: boolean } | { status: 'failed' }> {
  const key = field.value;
  field.value = '';
  const check = checkKeyShape(key);
  if (!check.ok) return { status: 'invalid', reason: check.reason };
  try {
    const result = await send(key);
    return { status: 'sent', keyPresent: result.keyPresent };
  } catch {
    return { status: 'failed' };
  }
}

/** "Key set" or "No key": the only thing ever shown about a key. */
export const keyLabel = (provider: Pick<SaveSphereAiProvider, 'keyPresent'>): string => (provider.keyPresent ? 'Key set' : 'No key');

/* ---------------------------------------------------------------- ledger */

/** The plain-language reasons of the closed refusal codes a disclosure outcome can carry (`refused:<code>`); an unknown code reads as the code. */
const REFUSAL_REASONS: Readonly<Record<string, string>> = {
  'task-disabled': 'The task was off.',
  'no-provider': 'No provider was set for the task.',
  vault: 'The item is in the vault, which is never sent anywhere.',
  'never-cloud': 'The item is marked never send to cloud.',
  'spend-cap': 'The monthly spending cap was zero or would have been exceeded.',
  'circuit-open': 'The provider kept failing, so calls were paused for a while.',
  'unsupported-slot': 'The provider cannot do this kind of work.',
  'input-too-large': 'The input was too large.',
  aborted: 'The call was cancelled.',
};
/** `refused:spend-cap` to a sentence; other outcomes (`ok`, `failed`, ...) read as themselves. */
export function outcomeLabel(outcome: string): string {
  if (!outcome.startsWith('refused:')) return outcome;
  const code = outcome.slice('refused:'.length);
  return `Refused: ${REFUSAL_REASONS[code] ?? code}`;
}

/** The month filter options: the current month and the 23 before it (the Hub keeps 24), as `YYYY-MM`. */
export function monthOptions(current: string, count = 24): string[] {
  const [y, m] = current.split('-').map(Number) as [number, number];
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const index = y * 12 + (m - 1) - i;
    out.push(`${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`);
  }
  return out;
}

export interface LedgerCsvRow {
  at: number;
  month: string;
  task: string;
  providerId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
}

const CSV_HEADER = ['time', 'month', 'task', 'provider', 'model', 'input_tokens', 'output_tokens', 'estimated_cost_usd'] as const;
/** A CSV cell that cannot start a spreadsheet formula and is quoted when it must be. */
const cell = (value: string | number): string => {
  const text = String(value);
  const safe = /^[=+\-@\t\r]/u.test(text) ? `'${text}` : text;
  return /[",\n\r]/u.test(safe) ? `"${safe.replace(/"/gu, '""')}"` : safe;
};
/** The loaded ledger rows as CSV: the closed columns only (no content exists to export). The cost is an exact decimal from micro-USD. */
export function ledgerToCsv(rows: readonly LedgerCsvRow[]): string {
  const lines = [CSV_HEADER.join(',')];
  for (const r of rows) {
    lines.push([new Date(r.at).toISOString(), r.month, r.task, r.providerId, r.model, r.inputTokens, r.outputTokens, microUsdToField(r.costMicroUsd)].map(cell).join(','));
  }
  return `${lines.join('\n')}\n`;
}
