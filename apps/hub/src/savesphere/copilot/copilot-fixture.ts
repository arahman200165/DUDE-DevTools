import { createFakeProvider } from '@dude-devtools/savesphere-ai';
import type { ChatRequest, ClockPort, FakeProvider } from '@dude-devtools/savesphere-ai';
import { createHubAi, createContextAudit } from '../ai/index.js';
import type { HubAi } from '../ai/index.js';
import type { PassageEmbedder } from '../ai/embeddings/embed-core.js';
import { openHybridFixture, queryEmbedder } from '../ai/hybrid/hybrid-fixture.js';
import type { HybridFixture } from '../ai/hybrid/hybrid-fixture.js';
import { OWNER } from '../vault/vault-fixture.js';
import { createHubCopilot } from './index.js';
import type { HubCopilot } from './index.js';

/** A string that must never reach a prompt, a ledger row, a disclosure row, a thread or an audit row: it is the body of a vault item. */
export const VAULT_SENTINEL = 'SENTINEL-VAULT-COPILOT-70231';
export const PRICES = { 'fake-model': { inputMicroUsdPerMTok: 1_000_000, outputMicroUsdPerMTok: 2_000_000 } };

/** Parses the handle the prompt gave to the passage containing `text` (the prompt is `[[n]] "passage"` lines between BEGIN and END). */
export function handleOf(request: ChatRequest, text: string): number {
  const user = request.messages[request.messages.length - 1]!.content;
  for (const line of user.split('\n')) {
    const match = /^\[\[(\d+)\]\] /.exec(line);
    if (match !== null && line.includes(text)) return Number(match[1]);
  }
  throw new Error(`no passage line contains "${text}"`);
}

export interface CopilotFixtureOptions {
  egress?: 'local' | 'cloud';
  /** Turn the Copilot task on (default true). */
  enabled?: boolean;
  /** Register the provider (default true). */
  provider?: boolean;
  embedder?: PassageEmbedder;
  embeddingsReady?: boolean;
  hybrid?: Parameters<typeof openHybridFixture>[0];
  /** The broker's clock and timers (the exit suites pass a fake one to drive a request deadline and the breaker's cooldown); default real timers over the fixture's own controllable clock. */
  clock?: ClockPort;
}

/**
 * Spec fixture of the Copilot (Milestone 1035): the hybrid-search fixture (a real `savesphere.db` with the vault, a real vector store, crafted vectors), the AI foundation over it with a FAKE chat provider whose answer a
 * spec scripts (`answer.current`), and the real Copilot over both. Never imported by production code.
 */
export function openCopilotFixture(options: CopilotFixtureOptions = {}) {
  const hybrid: HybridFixture = openHybridFixture({ embedder: queryEmbedder({}), ...(options.hybrid ?? {}) });
  const keys = new Map<string, string>();
  const ai: HubAi = createHubAi({
    db: hybrid.db, audit: createContextAudit(hybrid.notes.ctx), now: hybrid.vault.now, ...(options.clock === undefined ? {} : { clock: options.clock }),
    secrets: { has: (id) => keys.has(id), get: (id) => keys.get(id) ?? null, put: (id, key) => { keys.set(id, key); }, delete: (id) => keys.delete(id) },
  });
  const cloud = options.egress === 'cloud';
  if (cloud) ai.settings.addProvider({ id: 'fake', kind: 'anthropic', label: 'Fake', models: ['fake-model'] }, OWNER);
  else ai.settings.addProvider({ id: 'fake', kind: 'local-openai', label: 'Fake', baseUrl: 'http://127.0.0.1:1', models: ['fake-model'] }, OWNER);
  const prompts: ChatRequest[] = [];
  const answer: { current: string | ((request: ChatRequest) => string) } = { current: '{"answer":"ok"}' };
  const provider: FakeProvider = createFakeProvider({
    id: 'fake', egress: cloud ? 'cloud' : 'local', slots: ['chat'], models: [{ id: 'fake-model', slots: ['chat'], contextLimit: 100_000 }], ...(cloud ? { prices: PRICES } : {}),
    chatAnswer: (request) => { prompts.push(request); return typeof answer.current === 'function' ? answer.current(request) : answer.current; },
  });
  if (options.provider !== false) ai.providers.register(provider);
  if (options.enabled !== false) ai.settings.update({ tasks: { copilot: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, OWNER);
  const copilot: HubCopilot = createHubCopilot({
    ctx: hybrid.notes.ctx, ai, hybrid: hybrid.hybrid, search: hybrid.notes.search, delimiter: () => 'd'.repeat(32),
    ...(options.embedder === undefined ? {} : { embedder: options.embedder, embeddingsReady: () => options.embeddingsReady !== false }),
  });
  const rows = <T>(sql: string, ...args: unknown[]): T[] => hybrid.db.prepare(sql).all(...(args as never[])) as unknown as T[];
  /** Everything a Copilot call is allowed to leave behind, as one string (for sentinel scans). */
  const kept = (): string => JSON.stringify([rows('SELECT * FROM ai_disclosures'), rows('SELECT * FROM ai_ledger'), rows('SELECT * FROM copilot_threads'), rows('SELECT * FROM audit_outbox'), rows('SELECT payload_json, result_json, last_error FROM jobs')]);
  /** A fingerprint of every table a Copilot call must NOT change (the owner's content and structure). */
  const content = (): string => JSON.stringify(['items', 'doc_blocks', 'links', 'tags', 'item_tags', 'collections', 'collection_members', 'derived_artifacts', 'change_feed', 'jobs', 'item_revisions', 'attachments', 'vault_items']
    .map((table) => rows(`SELECT * FROM ${table}`)));
  return {
    ...hybrid, ai, provider, prompts, answer, copilot, service: copilot.service, rows, kept, content, OWNER,
    /** The model's answer as the JSON the schema asks for. */
    reply: (value: { answer: string; claims?: Array<{ text: string; handles: number[] }>; generalKnowledge?: boolean }): string => JSON.stringify(value),
  };
}
export type CopilotFixture = ReturnType<typeof openCopilotFixture>;
