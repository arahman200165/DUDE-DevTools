import type {
  SaveSphereInboxBulkResponse, SaveSphereInboxBulkTriageRequest, SaveSphereInboxCount, SaveSphereInboxEntry, SaveSphereInboxListOptions, SaveSphereInboxListResponse,
  SaveSphereInboxSnoozeRequest, SaveSphereInboxTriageResult,
} from '@dude-devtools/contracts/hub';
import type { SaveSphereLocalInboxEntry, SaveSphereLocalInboxOutcome, SaveSphereLocalInboxResult } from '@dude-devtools/contracts';
import type { DesktopHubResult, DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { SaveSphereError } from './savesphere.port';
import { localToItem, mapReplicaError } from './savesphere-replica-map';

/**
 * The desktop inbox adapter (32-SS5, Milestone 1022, PD-261): the inbox half of the SaveSphere port answered from the Agent-owned replica over `window.dude.savesphere`, so the inbox lists, counts and triages with no Hub
 * (each triage is a few outbox operations; the Hub's last-writer-wins merge settles them when the device syncs). The shapes are the Hub's (`SaveSphereInboxEntry`, `SaveSphereInboxBulkResponse`), so the inbox store and
 * its screens never learn which host answered. A replica has no capture events, so an entry has no channel and no seen-again count (the source filter is not offered). Lives in its own file and is imported
 * lazily by the desktop adapter (PD-262): nothing here is in the eager chunk. No title or content is sent anywhere; the replica only answers this window.
 */
export interface DesktopInbox {
  list(options?: SaveSphereInboxListOptions): Promise<SaveSphereInboxListResponse>;
  count(): Promise<SaveSphereInboxCount>;
  triage(body: SaveSphereInboxBulkTriageRequest): Promise<SaveSphereInboxBulkResponse>;
  snooze(body: SaveSphereInboxSnoozeRequest): Promise<SaveSphereInboxBulkResponse>;
  convertToTask(body: { readonly itemIds: readonly string[] }): Promise<SaveSphereInboxBulkResponse>;
}

const UNAVAILABLE = 'The desktop SaveSphere copy is not available in this build.';

export function localInboxEntryToHub(entry: SaveSphereLocalInboxEntry): SaveSphereInboxEntry {
  const { item } = entry;
  return {
    item: { ...localToItem(item), inboxAt: item.inboxAt ?? null, inboxReason: item.inboxReason ?? null, snoozedUntil: item.snoozedUntil ?? null },
    channel: null, seenAgainCount: entry.seenAgainCount, lastSeenAt: entry.lastSeenAt, bookmark: entry.bookmark,
  };
}

/**
 * The reasons a replica gives per item, as the closed reasons the inbox wording knows: `hub-only` (an item in the trash that only the Hub can finish, or a state a replica cannot change) reads as `unavailable`, and
 * `already-task` as `type-immutable` ("cannot be changed that way"); the rest are the Hub's own words.
 */
const REASONS: Readonly<Record<string, SaveSphereInboxTriageResult['reason']>> = {
  'not-found': 'not-found', invalid: 'invalid', 'limit-exceeded': 'limit-exceeded', 'hub-only': 'unavailable', 'already-task': 'type-immutable',
};

function toResult(result: SaveSphereLocalInboxResult): SaveSphereInboxTriageResult {
  return {
    itemId: result.itemId, status: result.status,
    ...(result.status === 'failed' ? { reason: (result.reason === undefined ? undefined : REASONS[result.reason]) ?? 'invalid' } : {}),
  };
}

/** The Hub's response names one of ITS actions; "convert to task" has none, and it leaves the inbox like `done` (the store reads the action it asked for, never this field). */
export const outcomeToBulk = (outcome: SaveSphereLocalInboxOutcome): SaveSphereInboxBulkResponse => ({
  action: outcome.action === 'convert-to-task' ? 'done' : outcome.action, results: outcome.results.map(toResult), applied: outcome.applied, unchanged: outcome.unchanged, failed: outcome.failed,
});

export function createDesktopInbox(bridge: () => DesktopSaveSphereBridge | undefined): DesktopInbox {
  async function run<T>(pick: (b: DesktopSaveSphereBridge) => Promise<DesktopHubResult<T>> | undefined): Promise<T> {
    const b = bridge();
    const call = b === undefined ? undefined : pick(b);
    if (call === undefined) throw new SaveSphereError('unavailable', UNAVAILABLE);
    let result: DesktopHubResult<T>;
    try {
      result = await call;
    } catch {
      throw mapReplicaError(undefined);
    }
    if (!result.ok) throw mapReplicaError(result.error);
    return result.result;
  }
  const triage = async (body: { readonly itemIds: readonly string[]; readonly action: SaveSphereInboxBulkTriageRequest['action'] | 'convert-to-task'; readonly collectionId?: string; readonly tags?: readonly string[]; readonly until?: string }) =>
    outcomeToBulk(await run((b) => b.triageInbox?.({
      itemIds: [...body.itemIds], action: body.action,
      ...(body.collectionId === undefined ? {} : { collectionId: body.collectionId }),
      ...(body.tags === undefined ? {} : { tags: [...body.tags] }),
      ...(body.until === undefined ? {} : { until: body.until }),
    })));
  return {
    async list(options) {
      const page = await run((b) => b.listInbox?.({
        ...(options?.tab === undefined ? {} : { tab: options.tab }),
        ...(options?.type === undefined || (options.type !== 'note' && options.type !== 'file' && options.type !== 'bookmark') ? {} : { type: options.type }),
        ...(options?.from === undefined ? {} : { from: options.from }),
        ...(options?.to === undefined ? {} : { to: options.to }),
        ...(options?.snoozed === undefined ? {} : { snoozed: options.snoozed }),
        ...(options?.limit === undefined ? {} : { limit: options.limit }),
        ...(options?.cursor === undefined ? {} : { cursor: options.cursor }),
      }));
      return { entries: page.entries.map(localInboxEntryToHub), nextCursor: page.nextCursor };
    },
    async count() {
      const { now: _now, ...count } = await run((b) => b.inboxCount?.());
      void _now;
      return count;
    },
    triage: (body) => triage(body),
    snooze: (body) => (body.until === null ? triage({ itemIds: body.itemIds, action: 'unsnooze' }) : triage({ itemIds: body.itemIds, action: 'snooze', until: body.until })),
    convertToTask: (body) => triage({ itemIds: body.itemIds, action: 'convert-to-task' }),
  };
}
