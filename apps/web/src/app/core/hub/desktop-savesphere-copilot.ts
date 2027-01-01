import type { OwnerOp, OwnerOpParams, OwnerOpResult } from '@dude-devtools/contracts';
import type { DesktopOwnerBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { HubAdminError, type HubAdminPort } from './hub-admin.port';

/**
 * The Copilot, summary, related-item and suggestion part of the desktop `HubAdminPort` (32-SS6, Milestone 1099, PD-288): the same panels as Hub web, over the desktop owner bridge (the bearer stays on the Device Agent).
 * A closed refusal arrives as data and becomes the error code the panels word. Everything answered is untrusted text, rendered by the panels as on Hub web.
 */
export interface DesktopSaveSphereCopilotDeps {
  readonly owner: () => DesktopOwnerBridge | undefined;
  /** After a change to an item on the Hub, so this device's copy catches up before the page reads it again. */
  readonly changed?: () => Promise<void>;
}

/** The bridge codes the panels word under another name; any other code is kept with its fixed sentence. */
const VIEW_CODES: Readonly<Record<string, string>> = { 'signed-out': 'unauthorized', 'session-expired': 'unauthorized', offline: 'network', 'not-enrolled': 'unavailable' };

export function createDesktopSaveSphereCopilot(deps: DesktopSaveSphereCopilotDeps): Partial<HubAdminPort> {
  async function call<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<Exclude<OwnerOpResult<O>, { refused: string }>> {
    const bridge = deps.owner();
    if (bridge === undefined) throw new HubAdminError('unavailable', 'The desktop bridge is not available.');
    const result = await bridge.call(op, params);
    if (!result.ok) throw new HubAdminError(VIEW_CODES[result.error.code] ?? result.error.code, result.error.message);
    const value = result.result as object;
    if ('refused' in value) {
      const { refused } = value as { refused: string };
      throw new HubAdminError(refused, `The Hub refused that request (${refused})`);
    }
    return value as Exclude<OwnerOpResult<O>, { refused: string }>;
  }

  async function write<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<Exclude<OwnerOpResult<O>, { refused: string }>> {
    const result = await call(op, params);
    await deps.changed?.();
    return result;
  }

  return {
    previewCopilot: (body) => call('copilot.preview', body),
    askCopilot: (body) => call('copilot.ask', body),
    listCopilotThreads: () => call('copilot.threads', {}),
    getCopilotThread: (id) => call('copilot.thread', { id }),
    deleteCopilotThread: (id) => call('copilot.deleteThread', { id }),
    deleteAllCopilotThreads: () => call('copilot.deleteAllThreads', { confirm: true }),
    previewSummary: (target) => call('summaries.preview', target),
    summarize: (target) => call('summaries.create', target),
    getSummary: (target) => call('summaries.get', target),
    deleteSummary: (id) => call('summaries.delete', { id }),
    getRelatedItems: (id) => call('related.list', { id }),
    getItemProposal: (id) => call('suggestions.get', { id }),
    acceptProposal: (id, body) => write('suggestions.accept', { id, body: body ?? {} }),
    rejectProposal: (id, body) => write('suggestions.reject', { id, body: body ?? {} }),
    undoProposal: (id) => write('suggestions.undo', { id }),
    organizeItem: (id) => call('suggestions.organize', { id }),
    getItemNearDuplicates: (id) => call('suggestions.duplicates', { id }),
    setItemPins: (itemId, body) => write('pins.set', { itemId, body }),
    removeItemPin: (itemId, field) => write('pins.remove', { itemId, field }),
  };
}
