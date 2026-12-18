import { SAVESPHERE_AI_TASKS } from '@dude-devtools/contracts/hub';
import type {
  SaveSphereAiProvider, SaveSphereAiSettings, SaveSphereCopilotAskResponse, SaveSphereCopilotPreviewResponse, SaveSphereCopilotThread, SaveSphereCopilotThreadSummary,
} from '@dude-devtools/contracts/hub';

/** Fixtures for the Ask panel's specs (Milestone 1036): ids are UUIDv7-shaped so the renderer's item links match. */
export const ID_A = '0198f8a0-0000-7000-8000-00000000000a';
export const ID_B = '0198f8a0-0000-7000-8000-00000000000b';
export const ID_OTHER = '0198f8a0-0000-7000-8000-00000000000c';
export const THREAD_1 = '0198f8a0-0000-7000-8000-0000000000f1';
export const THREAD_2 = '0198f8a0-0000-7000-8000-0000000000f2';
export const MSG_1 = '0198f8a0-0000-7000-8000-0000000000e1';

export const LOCAL: SaveSphereAiProvider = { id: 'ollama', kind: 'local-openai', label: 'Ollama', baseUrl: 'http://localhost:11434', models: ['llama3.2'], egress: 'local', keyPresent: false, adapterReady: true };
export const CLOUD: SaveSphereAiProvider = { id: 'claude', kind: 'anthropic', label: 'Anthropic', models: ['claude-sonnet-5-5'], egress: 'cloud', keyPresent: true, adapterReady: true };

export function aiSettings(over: { copilot?: { enabled: boolean; providerId?: string }; paused?: boolean; providers?: SaveSphereAiProvider[] } = {}): SaveSphereAiSettings {
  const tasks = Object.fromEntries(SAVESPHERE_AI_TASKS.map((t) => [t, { enabled: false }])) as SaveSphereAiSettings['tasks'];
  return {
    tasks: { ...tasks, copilot: over.copilot ?? { enabled: true, providerId: 'ollama' } },
    providers: over.providers ?? [LOCAL, CLOUD], monthlyCapMicroUsd: 5_000_000, autoApplyThreshold: 0.85, paused: over.paused ?? false, organizeAutoFields: [], warnings: [],
  };
}

export function preview(over: Partial<SaveSphereCopilotPreviewResponse> = {}): SaveSphereCopilotPreviewResponse {
  return {
    items: [{ itemId: ID_A, title: 'Garden notes', passages: 2 }, { itemId: ID_B, title: 'Seed list', passages: 1 }],
    passageCount: 3, itemCount: 2, droppedPassages: 0, excludedNeverCloud: 0, egress: 'local', providerId: 'ollama', model: 'llama3.2', estimatedInputTokens: 900, estimatedCostMicroUsd: null,
    cap: { monthlyCapMicroUsd: 5_000_000, spentMicroUsd: 1_000_000, remainingMicroUsd: 4_000_000, allowed: true }, refusal: null, retrievalMode: 'hybrid', degraded: null, ...over,
  };
}

export const cloudPreview = (over: Partial<SaveSphereCopilotPreviewResponse> = {}): SaveSphereCopilotPreviewResponse => preview({ egress: 'cloud', providerId: 'claude', model: 'claude-sonnet-5-5', estimatedCostMicroUsd: 4_200, ...over });

export function answer(over: Partial<SaveSphereCopilotAskResponse> = {}): SaveSphereCopilotAskResponse {
  return {
    threadId: THREAD_1, messageId: MSG_1, turn: 1, answer: 'Tomatoes need **full sun**. See [Garden notes](savesphere:item/' + ID_A + ').',
    claims: [
      { text: 'Tomatoes need full sun.', citations: [{ itemId: ID_A, blockId: 'b1', title: 'Garden notes' }], unsupported: false, answerStart: 0, answerEnd: 23 },
      { text: 'They fruit in July.', citations: [], unsupported: true, answerStart: null, answerEnd: null },
    ],
    source: 'notes', mixed: false, hasUnsupported: true,
    disclosure: { passageCount: 3, itemCount: 2, egress: 'local', providerId: 'ollama', model: 'llama3.2', estimatedCostMicroUsd: null, costMicroUsd: 0, inputTokens: 900, outputTokens: 80 },
    retrievalMode: 'hybrid', degraded: null, ...over,
  };
}

export const threadSummary = (id: string, title: string, turns = 1): SaveSphereCopilotThreadSummary => ({ id, title, turns, providerId: 'ollama', model: 'llama3.2', createdAt: '2026-12-17T09:00:00.000Z', updatedAt: '2026-12-17T10:00:00.000Z' });

export function thread(id = THREAD_1, turns = 1): SaveSphereCopilotThread {
  return {
    ...threadSummary(id, 'About tomatoes', turns),
    messages: Array.from({ length: turns }, (_, i) => ({
      id: `0198f8a0-0000-7000-8000-0000000001${String(i).padStart(2, '0')}`, question: `Question ${i + 1}?`, answer: 'Stored answer.', claims: [{ text: 'Stored claim.', citations: [{ itemId: ID_A, blockId: 'b1', title: 'Garden notes' }], unsupported: false, answerStart: 0, answerEnd: 6 }],
      source: 'notes' as const, mixed: false, hasUnsupported: false, passageCount: 2, itemCount: 1, at: '2026-12-17T09:00:00.000Z',
    })),
  };
}
