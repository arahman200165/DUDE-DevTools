import type { Bearer, HubClient } from '@dude-devtools/api-client';
import type {
  SaveSphereCopilotAskRequest, SaveSphereCopilotAskResponse, SaveSphereCopilotPreviewRequest, SaveSphereCopilotPreviewResponse, SaveSphereCopilotThread, SaveSphereCopilotThreadSummary,
  SaveSphereRelatedResponse, SaveSphereSummarizeResponse, SaveSphereSummary, SaveSphereSummaryPreviewResponse, SaveSphereSummaryTarget,
} from '@dude-devtools/contracts/hub';
import type { PhoneOwnerController } from '../owner/phone-owner';

/**
 * The Copilot, summary and related-item calls from the phone (32-SS6, Milestone 1107; PD-283, PD-288). Every call goes through `withOwnerToken` and reaches only routes already on the phone allowlist.
 * Nothing is cached or stored, and everything answered is untrusted text.
 */
export interface CopilotPort {
  preview(body: SaveSphereCopilotPreviewRequest): Promise<SaveSphereCopilotPreviewResponse>;
  ask(body: SaveSphereCopilotAskRequest): Promise<SaveSphereCopilotAskResponse>;
  threads(): Promise<readonly SaveSphereCopilotThreadSummary[]>;
  thread(id: string): Promise<SaveSphereCopilotThread>;
  deleteThread(id: string): Promise<void>;
  deleteAllThreads(): Promise<void>;
  previewSummary(target: SaveSphereSummaryTarget): Promise<SaveSphereSummaryPreviewResponse>;
  summarize(target: SaveSphereSummaryTarget): Promise<SaveSphereSummarizeResponse>;
  summary(target: SaveSphereSummaryTarget): Promise<SaveSphereSummary | null>;
  deleteSummary(id: string): Promise<void>;
  related(itemId: string): Promise<SaveSphereRelatedResponse>;
}

export function createCopilotPort(owner: Pick<PhoneOwnerController, 'withOwnerToken'>): CopilotPort {
  const call = <T>(run: (api: HubClient, token: Bearer) => Promise<T>): Promise<T> => owner.withOwnerToken(run);
  return {
    preview: (body) => call((api, token) => api.saveSphereCopilotPreview(token, body)),
    ask: (body) => call((api, token) => api.saveSphereCopilotAsk(token, body)),
    threads: async () => (await call((api, token) => api.saveSphereCopilotThreads(token))).threads,
    thread: (id) => call((api, token) => api.saveSphereCopilotThread(token, id)),
    deleteThread: async (id) => { await call((api, token) => api.saveSphereCopilotDeleteThread(token, id)); },
    deleteAllThreads: async () => { await call((api, token) => api.saveSphereCopilotDeleteAllThreads(token, true)); },
    previewSummary: (target) => call((api, token) => api.saveSphereSummaryPreview(token, target)),
    summarize: (target) => call((api, token) => api.saveSphereSummarize(token, target)),
    summary: async (target) => (await call((api, token) => api.saveSphereGetSummary(token, target))).summary,
    deleteSummary: async (id) => { await call((api, token) => api.saveSphereDeleteSummary(token, id)); },
    related: (itemId) => call((api, token) => api.saveSphereItemRelated(token, itemId)),
  };
}
