import type { ChatRequest } from '@dude-devtools/savesphere-ai';
import { openCopilotFixture } from '../copilot/copilot-fixture.js';
import type { CopilotFixtureOptions } from '../copilot/copilot-fixture.js';
import { createHubSummaries } from './index.js';

export { VAULT_SENTINEL, handleOf } from '../copilot/copilot-fixture.js';

/**
 * Spec fixture of summaries and related items (Milestone 1037): the Copilot fixture (a real `savesphere.db` with the vault, a real vector store, a FAKE chat provider whose answer a spec scripts) with the `summaries` task
 * turned on, and the real summary and related services over it. Never imported by production code.
 */
export function openSummariesFixture(options: CopilotFixtureOptions & { summariesEnabled?: boolean; withVectors?: boolean } = {}) {
  const f = openCopilotFixture(options);
  if (options.summariesEnabled !== false) f.ai.settings.update({ tasks: { summaries: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, f.OWNER);
  const hub = createHubSummaries({ ctx: f.notes.ctx, ai: f.ai, delimiter: () => 'd'.repeat(32), ...(options.withVectors === false ? {} : { vectors: f.store }) });
  /** The model's answer as the JSON the summary schema asks for. */
  const summaryReply = (value: { summary: string; points?: Array<{ text: string; handles: number[] }> }): string => JSON.stringify(value);
  const kept = (): string => JSON.stringify([f.rows('SELECT * FROM ai_disclosures'), f.rows('SELECT * FROM ai_ledger'), f.rows('SELECT * FROM audit_outbox'), f.rows('SELECT payload_json, result_json, last_error FROM jobs')]);
  const addCollection = (id: string, name: string, parentId: string | null = null): void => {
    const stamp = new Date(f.vault.now()).toISOString();
    f.db.prepare('INSERT INTO collections(id, name, parent_id, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run(id, name, parentId, stamp, stamp);
  };
  const member = (itemId: string, collectionId: string): void => {
    f.db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)').run(itemId, collectionId, new Date(f.vault.now()).toISOString());
  };
  return { ...f, ...hub, summaryReply, summariesKept: kept, addCollection, member };
}
export type SummariesFixture = ReturnType<typeof openSummariesFixture>;
export type { ChatRequest };
