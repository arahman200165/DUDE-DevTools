import type { SaveSphereItemPatch } from '@dude-devtools/contracts/hub';
import { INBOX_BULK_MAX } from '@dude-devtools/savesphere/inbox';
import { checkInboxTriageRequest, planInboxTriage } from '@dude-devtools/savesphere/inbox-replica-ops';
import type { InboxPlanItem, InboxPlanRefusalCode, InboxStep, InboxTriageRequestAction } from '@dude-devtools/savesphere/inbox-replica-ops';
import type { SqlConnection } from '../storage/sql';
import type { ReplicaContext } from './context';
import { inTransaction, isoNow, readItem } from './context';
import { createItemIn, editItemIn, enqueue, setTrashedIn } from './outbox';
import { ReplicaError } from './types';
import type { ReplicaErrorCode } from './types';

/**
 * Inbox triage on this phone (32-SS5, Milestone 1022, PD-261): the Android twin of the Agent's `replica-inbox-triage.ts`. Each item is planned by the portable planners of `@dude-devtools/savesphere`
 * (`inbox-replica-ops.ts`, the rules of the Hub's `inbox-service.ts`) and the plan's steps are carried out inside ONE exclusive transaction per item by the replica's own edit bodies (`editItemIn`,
 * `setTrashedIn`, `createItemIn`, `enqueue`), which write the optimistic rows and queue the EXISTING outbox operations (`item.update` with the inbox fields, `item.trash`, `item.restore`, `item.create`,
 * `link.create`; no operation is new). A bulk triage is NOT all-or-nothing: an item that cannot take the action is reported in its own result while the others go ahead; a request that is wrong as a whole (no
 * collection for `file`, no tags, a snooze in the past) is refused before anything runs. The Hub applies each operation with the checks of the owner routes; a refusal there rolls the local change back
 * (`outbox.ts` `applyOpResults`). Nothing here touches the network: a sync later carries the queue (PD-096: no background sync).
 */

export type InboxTriageAction = InboxTriageRequestAction;

export interface InboxTriageRequest { action: InboxTriageAction; collectionId?: string; tags?: readonly string[]; until?: string }

export interface InboxTriageResultRow { itemId: string; status: 'applied' | 'unchanged' | 'failed'; reason?: string; message?: string; taskId?: string }
export interface InboxTriageOutcomeRow { action: InboxTriageAction; results: InboxTriageResultRow[]; applied: number; unchanged: number; failed: number }

export interface InboxTriage {
  triage(itemIds: readonly string[], request: InboxTriageRequest): Promise<InboxTriageOutcomeRow>;
}

/** The planners' reasons as the replica's closed error codes (a whole-request refusal). */
const CODE_OF: Readonly<Record<InboxPlanRefusalCode, ReplicaErrorCode>> = { 'not-found': 'not-found', invalid: 'invalid', 'limit-exceeded': 'limit', 'hub-only': 'hub-only', 'already-task': 'invalid' };

export function createInboxTriage(ctx: ReplicaContext): InboxTriage {
  const { db } = ctx;

  async function collectionOf(id: string | undefined): Promise<{ id: string; trashed: boolean } | undefined> {
    if (id === undefined) return undefined;
    const row = await db.first<{ collection_id: string; trashed_at: string | null }>('SELECT collection_id, trashed_at FROM collections WHERE collection_id = ?', id);
    return row === null ? undefined : { id: row.collection_id, trashed: row.trashed_at !== null };
  }

  async function run(c: SqlConnection, step: InboxStep, touched: Set<string>): Promise<void> {
    switch (step.type) {
      case 'item.update': if ((await editItemIn(ctx, c, step.id, step.patch as SaveSphereItemPatch)).changed) touched.add(step.id); break;
      case 'item.trash': if ((await setTrashedIn(ctx, c, step.id, true)).changed) touched.add(step.id); break;
      case 'item.restore': if ((await setTrashedIn(ctx, c, step.id, false)).changed) touched.add(step.id); break;
      case 'item.create': touched.add((await createItemIn(ctx, c, { id: step.id, type: step.itemType, title: step.title })).id); break;
      case 'link.create': await enqueue(c, ctx, { type: 'link.create', fromItemId: step.fromItemId, toItemId: step.toItemId, kind: step.kind }, null); break;
    }
  }

  return {
    async triage(itemIds, request) {
      const ids = [...new Set(itemIds)];
      if (ids.length === 0 || ids.length > INBOX_BULK_MAX) throw new ReplicaError('invalid', `Name 1 to ${INBOX_BULK_MAX} items.`);
      const now = isoNow(ctx);
      const collection = await collectionOf(request.collectionId);
      const base = { action: request.action, ...(collection === undefined ? {} : { collection }), ...(request.tags === undefined ? {} : { tags: request.tags }), ...(request.until === undefined ? {} : { until: request.until }) };
      const refused = checkInboxTriageRequest({ ...base, taskId: 'pending' }, now);
      if (refused !== null) throw new ReplicaError(CODE_OF[refused.code], refused.message);

      const results: InboxTriageResultRow[] = [];
      let queued = false;
      for (const itemId of ids) {
        const item = await readItem(db, itemId);
        if (item === null) { results.push({ itemId, status: 'failed', reason: 'not-found', message: 'That item is not on this device.' }); continue; }
        const planItem: InboxPlanItem = {
          id: item.id, type: item.type, title: item.title, archived: item.archived, tags: item.tags, collectionIds: item.collectionIds, trashedAt: item.trashedAt,
          deletedEdit: item.deletedEdit, inboxAt: item.inboxAt, inboxReason: item.inboxReason, snoozedUntil: item.snoozedUntil,
        };
        const taskId = request.action === 'convert-to-task' ? ctx.newId() : undefined;
        const plan = planInboxTriage(planItem, { ...base, ...(taskId === undefined ? {} : { taskId }) }, now);
        if (!plan.ok) { results.push({ itemId, status: 'failed', reason: plan.code, message: plan.message }); continue; }
        if (!plan.changed) { results.push({ itemId, status: 'unchanged' }); continue; }
        const touched = new Set<string>();
        try {
          await inTransaction(ctx, async (c) => { for (const step of plan.steps) await run(c, step, touched); });
          results.push({ itemId, status: 'applied', ...(taskId === undefined ? {} : { taskId }) });
          queued = true;
          ctx.emit({ kind: 'items', itemIds: [...touched] });
        } catch (error) {
          if (!(error instanceof ReplicaError)) throw error;
          results.push({ itemId, status: 'failed', reason: error.code, message: error.message });
        }
      }
      if (queued) ctx.emit({ kind: 'outbox' });
      const applied = results.filter((r) => r.status === 'applied').length;
      const failed = results.filter((r) => r.status === 'failed').length;
      return { action: request.action, results, applied, unchanged: results.length - applied - failed, failed };
    },
  };
}
