import { ANTHROPIC_MODEL_CATALOG, AI_TASKS } from '@dude-devtools/savesphere-ai';
import type { AiSettingsPort, AiTask, AiTaskSetting } from '@dude-devtools/savesphere-ai';
import {
  SAVESPHERE_ORGANIZE_AUTO_FIELD_KINDS, SAVESPHERE_AI_AUTO_APPLY_DEFAULT, SAVESPHERE_AI_AUTO_APPLY_MAX, SAVESPHERE_AI_AUTO_APPLY_MIN, SAVESPHERE_AI_CAP_MAX_MICRO_USD, SAVESPHERE_AI_MODELS_MAX, SAVESPHERE_AI_PRICE_MAX_MICRO_USD, SAVESPHERE_AI_PROVIDERS_MAX,
} from '@dude-devtools/contracts/hub';
import type { SaveSphereAiProviderKind, SaveSphereAiSettings, SaveSphereOrganizeAutoFieldKind } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError, iso } from '../context.js';
import type { SaveSphereActor } from '../context.js';
import type { AiAudit } from './ai-audit.js';

/**
 * The owner's AI settings (32-SS5, Milestone 1025; PD-252, PD-253, PD-263, PD-264), stored as ONE `settings` row named `ai` in `savesphere.db` the way the recognition, reminder and flashcard settings are (keys
 * `savesphere.ai:*` in `SETTING_DEFINITIONS`, environment scope: the Hub stores them, a device never sees them). Nothing is on by default: every task is OFF, the monthly cloud cap is 0, the auto-apply threshold is
 * 0.85, the global pause is off and there is no provider. Reads are TOTAL and CLAMPING: an unreadable row is the defaults, an unknown task or malformed provider entry is dropped, a cap outside 0 to 1,000,000 USD
 * becomes the nearest bound (a negative or fractional one becomes 0), a threshold outside 0.5 to 0.99 becomes the nearest bound, so a corrupt row can never read as more permissive than the owner allowed (a
 * non-boolean `enabled` is off, an unknown provider kind drops the provider). A write validates every field it names exactly as sent; the whole call is refused and changes nothing otherwise.
 *
 * The provider API keys are NOT here: they live only in the machine-bound secret store (`secrets/ai-provider-keys.ts`), reached through `HubAiKeys`.
 */
export const AI_SETTINGS_ROW = 'ai';

export interface AiProviderConfig {
  id: string;
  kind: SaveSphereAiProviderKind;
  label: string;
  /** A local OpenAI-compatible endpoint only; the loopback/LAN rule and the SSRF pin are `local-endpoint-guard.ts` and `pinned-fetch.ts` (Milestone 1026). */
  baseUrl?: string;
  models: string[];
  /** The owner's price estimates by model id, integer micro-USD per million tokens (Milestone 1033); only listed models; a cloud provider only (a local one has no cost). */
  prices?: Record<string, { inputMicroUsdPerMTok: number; outputMicroUsdPerMTok: number }>;
  /** The NAMED HOST the owner confirmed (two-step) for a base URL outside the private range; absent for a LAN endpoint. The pinned fetch allows a non-LAN address only for this host. */
  confirmedHost?: string;
}

export interface StoredAiSettings {
  tasks: Record<AiTask, { enabled: boolean; providerId?: string; model?: string }>;
  providers: AiProviderConfig[];
  monthlyCapMicroUsd: number;
  autoApplyThreshold: number;
  paused: boolean;
  /** The field kinds an organization proposal may apply without review (Milestone 1032, PD-257). Default none. */
  organizeAutoFields: SaveSphereOrganizeAutoFieldKind[];
}

export const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/u;
const KINDS: readonly SaveSphereAiProviderKind[] = ['local-openai', 'anthropic'];

/** The egress class a provider KIND has: a local OpenAI-compatible endpoint is local, Anthropic is cloud. */
export const egressOfKind = (kind: SaveSphereAiProviderKind): 'local' | 'cloud' => (kind === 'anthropic' ? 'cloud' : 'local');

export const defaultAiSettings = (): StoredAiSettings => ({
  tasks: Object.fromEntries(AI_TASKS.map((task) => [task, { enabled: false }])) as StoredAiSettings['tasks'],
  providers: [],
  monthlyCapMicroUsd: 0,
  autoApplyThreshold: SAVESPHERE_AI_AUTO_APPLY_DEFAULT,
  paused: false,
  organizeAutoFields: [],
});

/** The auto-apply field kinds as stored: the closed list only, each once, in the canonical order; anything else is dropped (a corrupt row can only ever read as LESS permissive). */
export function normalizeAutoFields(value: unknown): SaveSphereOrganizeAutoFieldKind[] {
  if (!Array.isArray(value)) return [];
  return SAVESPHERE_ORGANIZE_AUTO_FIELD_KINDS.filter((kind) => value.includes(kind));
}

export function clampCap(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(SAVESPHERE_AI_CAP_MAX_MICRO_USD, Math.max(0, Math.trunc(value)));
}

export function clampThreshold(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return SAVESPHERE_AI_AUTO_APPLY_DEFAULT;
  return Math.min(SAVESPHERE_AI_AUTO_APPLY_MAX, Math.max(SAVESPHERE_AI_AUTO_APPLY_MIN, value));
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string | undefined => (typeof value === 'string' && value.length >= 1 && value.length <= max ? value : undefined);

/** A base URL a local endpoint may have: http or https, a host, no credentials, no query or fragment. Returns it without a trailing slash, or null. */
export function normalizeBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 300) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.hostname === '') return null;
  return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;
}

/** The prices a cloud provider's models are ESTIMATED at: the owner's edit, else the shipped catalog price of a known model; a model with neither has none (a cloud call with it is refused). A local provider has none. */
export function effectivePrices(provider: AiProviderConfig): AiProviderConfig['prices'] | undefined {
  if (provider.kind !== 'anthropic') return undefined;
  const out: NonNullable<AiProviderConfig['prices']> = {};
  for (const model of provider.models) {
    const entry = provider.prices?.[model];
    const shipped = ANTHROPIC_MODEL_CATALOG.find((c) => c.id === model)?.price;
    const price = entry ?? (shipped === undefined ? undefined : { inputMicroUsdPerMTok: shipped.inputMicroUsdPerMTok, outputMicroUsdPerMTok: shipped.outputMicroUsdPerMTok });
    if (price !== undefined) out[model] = price;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

const priceInt = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= SAVESPHERE_AI_PRICE_MAX_MICRO_USD ? value : undefined);

/** The price estimates as stored: only listed models, only a complete pair of non-negative integers; anything else is dropped (a missing price means the shipped catalog price or none, never a free call). */
function decodePrices(value: unknown, models: readonly string[]): AiProviderConfig['prices'] | undefined {
  if (!isRecord(value)) return undefined;
  const out: NonNullable<AiProviderConfig['prices']> = {};
  for (const model of models) {
    const entry = value[model];
    if (!isRecord(entry)) continue;
    const input = priceInt(entry['inputMicroUsdPerMTok']);
    const output = priceInt(entry['outputMicroUsdPerMTok']);
    if (input !== undefined && output !== undefined) out[model] = { inputMicroUsdPerMTok: input, outputMicroUsdPerMTok: output };
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

function decodeProvider(value: unknown): AiProviderConfig | null {
  if (!isRecord(value)) return null;
  const id = text(value['id'], 48);
  const label = text(value['label'], 80);
  const kind = KINDS.find((k) => k === value['kind']);
  if (id === undefined || !PROVIDER_ID_PATTERN.test(id) || label === undefined || kind === undefined || !Array.isArray(value['models'])) return null;
  const models = [...new Set(value['models'].filter((m): m is string => text(m, 128) !== undefined))].slice(0, SAVESPHERE_AI_MODELS_MAX);
  const baseUrl = kind === 'local-openai' ? normalizeBaseUrl(value['baseUrl']) : null;
  if (kind === 'local-openai' && baseUrl === null) return null;
  const confirmedHost = kind === 'local-openai' ? text(value['confirmedHost'], 253) : undefined;
  const prices = kind === 'anthropic' ? decodePrices(value['prices'], models) : undefined;
  return { id, kind, label, ...(baseUrl === null ? {} : { baseUrl }), models, ...(prices === undefined ? {} : { prices }), ...(confirmedHost === undefined ? {} : { confirmedHost }) };
}

export function readAiSettings(db: Db): StoredAiSettings {
  const next = defaultAiSettings();
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(AI_SETTINGS_ROW) as { value: string } | undefined;
  if (row === undefined) return next;
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(row.value);
    if (isRecord(value)) parsed = value;
  } catch { /* unreadable: the defaults */ }
  const seen = new Set<string>();
  if (Array.isArray(parsed['providers'])) {
    for (const entry of parsed['providers'].slice(0, SAVESPHERE_AI_PROVIDERS_MAX)) {
      const provider = decodeProvider(entry);
      if (provider !== null && !seen.has(provider.id)) { seen.add(provider.id); next.providers.push(provider); }
    }
  }
  const tasks = isRecord(parsed['tasks']) ? parsed['tasks'] : {};
  for (const task of AI_TASKS) {
    const entry = tasks[task];
    if (!isRecord(entry) || entry['enabled'] !== true) continue;
    const providerId = text(entry['providerId'], 48);
    const model = text(entry['model'], 128);
    next.tasks[task] = { enabled: true, ...(providerId === undefined ? {} : { providerId }), ...(model === undefined ? {} : { model }) };
  }
  // A task keeps its provider and model choice while off; only an enabled task is read above, so the choice of a disabled one is read from the optional `choices` map.
  const choices = isRecord(parsed['choices']) ? parsed['choices'] : {};
  for (const task of AI_TASKS) {
    if (next.tasks[task].enabled) continue;
    const entry = choices[task];
    if (!isRecord(entry)) continue;
    const providerId = text(entry['providerId'], 48);
    const model = text(entry['model'], 128);
    next.tasks[task] = { enabled: false, ...(providerId === undefined ? {} : { providerId }), ...(model === undefined ? {} : { model }) };
  }
  next.monthlyCapMicroUsd = clampCap(parsed['monthlyCapMicroUsd']);
  next.autoApplyThreshold = clampThreshold(parsed['autoApplyThreshold']);
  next.paused = parsed['paused'] === true;
  next.organizeAutoFields = normalizeAutoFields(parsed['organizeAutoFields']);
  return next;
}

/** Serializes the settings: an enabled task under `tasks`, a disabled task's remembered choice under `choices`. */
function serialize(settings: StoredAiSettings): string {
  const tasks: Record<string, unknown> = {};
  const choices: Record<string, unknown> = {};
  for (const task of AI_TASKS) {
    const entry = settings.tasks[task];
    (entry.enabled ? tasks : choices)[task] = entry;
  }
  return JSON.stringify({ tasks, choices, providers: settings.providers, monthlyCapMicroUsd: settings.monthlyCapMicroUsd, autoApplyThreshold: settings.autoApplyThreshold, paused: settings.paused, organizeAutoFields: settings.organizeAutoFields });
}

/** What the broker reads, per call, so an owner change applies at once. */
export function createAiSettingsPort(db: Db): AiSettingsPort {
  return {
    task: (task: AiTask): Promise<AiTaskSetting> => {
      const entry = readAiSettings(db).tasks[task];
      return Promise.resolve({ enabled: entry.enabled, ...(entry.providerId === undefined ? {} : { providerId: entry.providerId }), ...(entry.model === undefined ? {} : { model: entry.model }) });
    },
    monthlyCapMicroUsd: () => Promise.resolve(readAiSettings(db).monthlyCapMicroUsd),
    paused: () => Promise.resolve(readAiSettings(db).paused),
  };
}

export interface AiSettingsServiceDeps {
  db: Db;
  now: () => number;
  audit: AiAudit;
  /** Presence of a provider's key (never the key). */
  keyPresent: (providerId: string) => boolean;
  /** Clears a provider's key (a provider removal clears it). */
  clearKey: (providerId: string) => boolean;
  /** Whether this build has an adapter registered for a provider id. */
  adapterReady: (providerId: string) => boolean;
}

export interface AiTaskUpdate { enabled?: boolean; providerId?: string | null; model?: string | null }
export interface AiSettingsUpdate { tasks?: Partial<Record<AiTask, AiTaskUpdate>>; autoApplyThreshold?: number; paused?: boolean; organizeAutoFields?: SaveSphereOrganizeAutoFieldKind[] }

export interface AiSettingsService {
  get(): StoredAiSettings;
  view(): SaveSphereAiSettings;
  update(input: unknown, actor: SaveSphereActor): SaveSphereAiSettings;
  /** Validates a new provider exactly as `addProvider` would (shape, duplicate id, the provider limit) without writing anything, so a route can check the endpoint before it commits. */
  prepareProvider(input: unknown): AiProviderConfig;
  /** `confirmedHost` is the host the owner confirmed by name for a non-private base URL (local providers only). */
  addProvider(input: unknown, actor: SaveSphereActor, options?: { confirmedHost?: string }): AiProviderConfig;
  /**
   * Replaces a provider's model list and the owner's price estimates (Milestone 1033). A task that chose a model no longer listed forgets that model (its provider choice and enablement stay). Prices are kept only for listed
   * models and only for a cloud provider; `prices` omitted keeps the stored estimates of the models that remain. Audit `savesphere.settings-changed` (counts only).
   */
  setProviderModels(id: string, input: unknown, actor: SaveSphereActor): AiProviderConfig;
  /** Removes the provider and its key and turns off every task that used it; returns the tasks turned off. */
  removeProvider(id: string, actor: SaveSphereActor): AiTask[];
  setCap(microUsd: unknown, actor: SaveSphereActor): { monthlyCapMicroUsd: number; warnings: string[] };
  warnings(): string[];
}

const invalid = (message: string): SaveSphereError => new SaveSphereError('invalid', message);

export function createAiSettingsService(deps: AiSettingsServiceDeps): AiSettingsService {
  const { db } = deps;
  const write = (settings: StoredAiSettings): void => {
    db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(AI_SETTINGS_ROW, serialize(settings), iso(deps.now()));
  };

  const warningsOf = (settings: StoredAiSettings): string[] => {
    const out: string[] = [];
    for (const task of AI_TASKS) {
      const entry = settings.tasks[task];
      if (!entry.enabled || entry.providerId === undefined) continue;
      const provider = settings.providers.find((p) => p.id === entry.providerId);
      if (provider === undefined) { out.push(`The ${task} task is on but its provider no longer exists, so it will report no provider.`); continue; }
      if (egressOfKind(provider.kind) === 'cloud') {
        if (settings.monthlyCapMicroUsd === 0) out.push(`The ${task} task uses a cloud provider and the monthly spend cap is 0, so no cloud call will run until you set a cap.`);
        if (!deps.keyPresent(provider.id)) out.push(`The ${task} task uses a cloud provider that has no key stored, so no cloud call will run until you add one.`);
      }
      if (!deps.adapterReady(provider.id)) out.push(`This Hub build has no adapter for the provider chosen for the ${task} task, so it will report no provider.`);
    }
    if (settings.paused) out.push('AI is paused: no task runs and no provider is called until you resume it.');
    return out.slice(0, 20);
  };

  const view = (settings: StoredAiSettings): SaveSphereAiSettings => ({
    tasks: settings.tasks as SaveSphereAiSettings['tasks'],
    providers: settings.providers.map((p) => {
      const { prices: _stored, ...rest } = p;
      const prices = effectivePrices(p);
      return { ...rest, ...(prices === undefined ? {} : { prices }), egress: egressOfKind(p.kind), keyPresent: deps.keyPresent(p.id), adapterReady: deps.adapterReady(p.id) };
    }),
    monthlyCapMicroUsd: settings.monthlyCapMicroUsd,
    autoApplyThreshold: settings.autoApplyThreshold,
    paused: settings.paused,
    organizeAutoFields: settings.organizeAutoFields,
    warnings: warningsOf(settings),
  });

  /** Validates a new provider (shape, duplicate id, the provider limit) without writing; shared by `prepareProvider` and `addProvider`. */
  const prepare = (input: unknown): AiProviderConfig => {
    if (!isRecord(input)) throw invalid('A provider needs an id, kind, label and models.');
    const keys = Object.keys(input);
    if (keys.some((key) => !['id', 'kind', 'label', 'baseUrl', 'models'].includes(key))) throw invalid('The provider names a field that does not exist.');
    const provider = decodeProvider(input);
    if (provider === null || provider.models.length === 0 || (Array.isArray(input['models']) && provider.models.length !== input['models'].length)) throw invalid('A provider needs a valid id, kind, label, models and, for a local endpoint, an http or https base URL without credentials.');
    if (provider.kind === 'anthropic' && input['baseUrl'] !== undefined) throw invalid('The cloud provider has a fixed address; it takes no base URL.');
    const current = readAiSettings(db);
    if (current.providers.some((p) => p.id === provider.id)) throw new SaveSphereError('exists', 'A provider with that id already exists.');
    if (current.providers.length >= SAVESPHERE_AI_PROVIDERS_MAX) throw new SaveSphereError('limit-exceeded', `At most ${String(SAVESPHERE_AI_PROVIDERS_MAX)} providers can be configured.`);
    return provider;
  };

  return {
    get: () => readAiSettings(db),
    view: () => view(readAiSettings(db)),
    warnings: () => warningsOf(readAiSettings(db)),

    update(input, actor) {
      if (!isRecord(input) || Object.keys(input).length === 0) throw invalid('The AI settings need at least one setting.');
      if (Object.keys(input).some((key) => key !== 'tasks' && key !== 'autoApplyThreshold' && key !== 'paused' && key !== 'organizeAutoFields')) throw invalid('The AI settings name a setting that does not exist.');
      const next = readAiSettings(db);
      const events: Array<{ event: 'savesphere.ai-task-enabled' | 'savesphere.ai-task-disabled'; task: AiTask; providerId: string; egress: 'local' | 'cloud' }> = [];
      const changed: string[] = [];
      if ('tasks' in input) {
        const tasks = input['tasks'];
        if (!isRecord(tasks) || Object.keys(tasks).length === 0) throw invalid('The task settings need at least one task.');
        for (const [name, raw] of Object.entries(tasks)) {
          const task = AI_TASKS.find((t) => t === name);
          if (task === undefined) throw invalid('The AI settings name a task that does not exist.');
          if (!isRecord(raw) || Object.keys(raw).length === 0 || Object.keys(raw).some((k) => k !== 'enabled' && k !== 'providerId' && k !== 'model')) throw invalid('A task setting is enabled, providerId and model.');
          const before = next.tasks[task];
          const entry = { ...before };
          if ('enabled' in raw) { if (typeof raw['enabled'] !== 'boolean') throw invalid('A task is enabled or not.'); entry.enabled = raw['enabled']; }
          if ('providerId' in raw) {
            if (raw['providerId'] === null) { delete entry.providerId; delete entry.model; }
            else if (typeof raw['providerId'] === 'string' && PROVIDER_ID_PATTERN.test(raw['providerId'])) {
              if (entry.providerId !== raw['providerId']) delete entry.model; // a model belongs to its provider
              entry.providerId = raw['providerId'];
            } else throw invalid('The provider id is not valid.');
          }
          if ('model' in raw) {
            if (raw['model'] === null) delete entry.model;
            else if (text(raw['model'], 128) !== undefined) entry.model = raw['model'] as string;
            else throw invalid('The model id is not valid.');
          }
          if (entry.providerId !== undefined) {
            const provider = next.providers.find((p) => p.id === entry.providerId);
            if (provider === undefined) throw new SaveSphereError('not-found', 'That AI provider does not exist.');
            if (entry.model !== undefined && !provider.models.includes(entry.model)) throw invalid('The provider does not list that model.');
          }
          // Embeddings, transcription and the resurfacing re-rank may be on with NO provider: they are the Hub's own local model, whisper.cpp program and stored vectors (Milestones 1028, 1030 and 1038), which make no provider call; every other task needs one.
          if (entry.enabled && entry.providerId === undefined && task !== 'embeddings' && task !== 'transcription' && task !== 'resurface-rank') throw invalid('Choose a provider before turning a task on.');
          if (entry.enabled !== before.enabled) {
            const provider = next.providers.find((p) => p.id === entry.providerId);
            events.push({ event: entry.enabled ? 'savesphere.ai-task-enabled' : 'savesphere.ai-task-disabled', task, providerId: entry.providerId ?? before.providerId ?? 'none', egress: provider === undefined ? 'local' : egressOfKind(provider.kind) });
          }
          next.tasks[task] = entry;
          changed.push(`task:${task}`);
        }
      }
      if ('autoApplyThreshold' in input) {
        const value = input['autoApplyThreshold'];
        if (typeof value !== 'number' || !Number.isFinite(value) || value < SAVESPHERE_AI_AUTO_APPLY_MIN || value > SAVESPHERE_AI_AUTO_APPLY_MAX) throw invalid('The auto-apply threshold is a number from 0.5 to 0.99.');
        next.autoApplyThreshold = value;
        changed.push('autoApplyThreshold');
      }
      if ('organizeAutoFields' in input) {
        const value = input['organizeAutoFields'];
        if (!Array.isArray(value) || value.length > SAVESPHERE_ORGANIZE_AUTO_FIELD_KINDS.length || value.some((kind) => !(SAVESPHERE_ORGANIZE_AUTO_FIELD_KINDS as readonly unknown[]).includes(kind)) || new Set(value).size !== value.length) {
          throw invalid('The automatic organization fields are a list of title, type_id, tags, notebook and properties.');
        }
        next.organizeAutoFields = normalizeAutoFields(value);
        changed.push('organizeAutoFields');
      }
      if ('paused' in input) {
        if (typeof input['paused'] !== 'boolean') throw invalid('Paused is true or false.');
        next.paused = input['paused'];
        changed.push('paused');
      }
      deps.audit.atomic(() => {
        write(next);
        for (const e of events) deps.audit.emit(e.event, { task: e.task, providerId: e.providerId, egress: e.egress }, actor);
        if (changed.some((c) => !c.startsWith('task:'))) deps.audit.emit('savesphere.settings-changed', { setting: 'ai', changed: changed.filter((c) => !c.startsWith('task:')).join(','), autoApplyThreshold: next.autoApplyThreshold, paused: next.paused, autoFields: next.organizeAutoFields.length }, actor);
      });
      return view(next);
    },

    prepareProvider(input) {
      return prepare(input);
    },

    addProvider(input, actor, options) {
      const prepared = prepare(input);
      const provider: AiProviderConfig = options?.confirmedHost !== undefined && prepared.kind === 'local-openai' ? { ...prepared, confirmedHost: options.confirmedHost } : prepared;
      const next = readAiSettings(db);
      next.providers.push(provider);
      deps.audit.atomic(() => {
        write(next);
        deps.audit.emit('savesphere.ai-provider-added', { providerId: provider.id, kind: provider.kind, egress: egressOfKind(provider.kind), models: provider.models.length }, actor);
      });
      return provider;
    },

    setProviderModels(id, input, actor) {
      if (!isRecord(input) || Object.keys(input).some((key) => key !== 'models' && key !== 'prices')) throw invalid('Provider models are a models list and optional prices.');
      const next = readAiSettings(db);
      const provider = next.providers.find((p) => p.id === id);
      if (provider === undefined) throw new SaveSphereError('not-found', 'That AI provider does not exist.');
      const raw = input['models'];
      const models = Array.isArray(raw) ? [...new Set(raw.filter((m): m is string => text(m, 128) !== undefined))] : [];
      if (!Array.isArray(raw) || models.length === 0 || models.length !== raw.length || models.length > SAVESPHERE_AI_MODELS_MAX) throw invalid('A provider needs between 1 and 50 distinct model ids.');
      let prices = provider.prices;
      if ('prices' in input) {
        const given = input['prices'];
        if (!isRecord(given)) throw invalid('Prices are model ids with input and output prices.');
        for (const [model, entry] of Object.entries(given)) {
          if (!models.includes(model)) throw invalid('A price names a model the provider does not list.');
          if (!isRecord(entry) || Object.keys(entry).some((k) => k !== 'inputMicroUsdPerMTok' && k !== 'outputMicroUsdPerMTok') || priceInt(entry['inputMicroUsdPerMTok']) === undefined || priceInt(entry['outputMicroUsdPerMTok']) === undefined) {
            throw invalid('A price is two whole numbers of micro-USD per million tokens, input and output, up to 1,000,000,000.');
          }
        }
        if (provider.kind === 'local-openai' && Object.keys(given).length > 0) throw invalid('A local provider has no cost, so it takes no prices.');
        prices = decodePrices(given, models);
      } else if (prices !== undefined) {
        prices = decodePrices(prices, models);
      }
      const forgotten: AiTask[] = [];
      for (const task of AI_TASKS) {
        const entry = next.tasks[task];
        if (entry.providerId === id && entry.model !== undefined && !models.includes(entry.model)) { const { model: _gone, ...rest } = entry; next.tasks[task] = rest; forgotten.push(task); }
      }
      const { prices: _old, ...base } = provider;
      const updated: AiProviderConfig = { ...base, models, ...(prices === undefined ? {} : { prices }) };
      next.providers[next.providers.findIndex((p) => p.id === id)] = updated;
      deps.audit.atomic(() => {
        write(next);
        deps.audit.emit('savesphere.settings-changed', { setting: 'ai', changed: 'providerModels', providerId: id, models: models.length, priced: Object.keys(prices ?? {}).length, tasksForgotModel: forgotten.length }, actor);
      });
      return updated;
    },

    removeProvider(id, actor) {
      const next = readAiSettings(db);
      const index = next.providers.findIndex((p) => p.id === id);
      if (index < 0) throw new SaveSphereError('not-found', 'That AI provider does not exist.');
      const [removed] = next.providers.splice(index, 1);
      const turnedOff: AiTask[] = [];
      for (const task of AI_TASKS) {
        const entry = next.tasks[task];
        if (entry.providerId !== id) continue;
        if (entry.enabled) turnedOff.push(task);
        next.tasks[task] = { enabled: false };
      }
      deps.audit.atomic(() => {
        write(next);
        const hadKey = deps.clearKey(id);
        for (const task of turnedOff) deps.audit.emit('savesphere.ai-task-disabled', { task, providerId: id, egress: egressOfKind((removed as AiProviderConfig).kind) }, actor);
        if (hadKey) deps.audit.emit('savesphere.ai-key-cleared', { providerId: id }, actor);
        deps.audit.emit('savesphere.ai-provider-removed', { providerId: id, kind: (removed as AiProviderConfig).kind, tasksDisabled: turnedOff.length }, actor);
      });
      return turnedOff;
    },

    setCap(microUsd, actor) {
      if (typeof microUsd !== 'number' || !Number.isInteger(microUsd) || microUsd < 0 || microUsd > SAVESPHERE_AI_CAP_MAX_MICRO_USD) throw invalid('The monthly cap is a whole number of micro-USD from 0 to 1,000,000,000,000.');
      const next = readAiSettings(db);
      next.monthlyCapMicroUsd = microUsd;
      deps.audit.atomic(() => {
        write(next);
        deps.audit.emit('savesphere.ai-spend-cap-set', { monthlyCapMicroUsd: microUsd }, actor);
      });
      return { monthlyCapMicroUsd: microUsd, warnings: warningsOf(next) };
    },
  };
}
