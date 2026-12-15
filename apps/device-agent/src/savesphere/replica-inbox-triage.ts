import type { SaveSphereItemPatch } from '@dude-devtools/contracts/hub';
import { INBOX_BULK_MAX, checkInboxTriageRequest, planInboxTriage } from '@dude-devtools/savesphere';
import type { InboxPlanItem, InboxPlanRefusalCode, InboxStep, InboxTriageRequestAction } from '@dude-devtools/savesphere';
import { getRow, transaction } from '@dude-devtools/sqlite-store';
import type { ReplicaContext } from './replica-context.js';
import { isoNow, readItem } from './replica-context.js';
import { createItem, editItem, queueOp, restoreItem, trashItem } from './replica-outbox.js';
import { ReplicaError } from './replica-types.js';
import type { ReplicaErrorCode } from './replica-types.js';

/**
 * Inbox triage on this device (32-SS5, Milestone 1022, PD-261). Each item is planned by the portable planners of `@dude-devtools/savesphere` (`inbox-replica-ops.ts`, the rules of the Hub's `inbox-service.ts`) and the
 * plan's steps are then carried out by the replica's own edit functions (`editItem`, `trashItem`, `restoreItem`, `createItem`, `queueOp`), which write the optimistic rows and queue the EXISTING outbox operations
 * (`item.update` with the inbox fields, `item.trash`, `item.restore`, `item.create`, `link.create`; no operation is new). A bulk triage is NOT all-or-nothing: each item is its own transaction and an item that cannot take
 * the action is reported in its own result while the others go ahead; a request that is wrong as a whole (no collection for `file`, no tags, a snooze in the past) is refused before anything runs.
 * The Hub applies each operation with the checks of the owner routes; a refusal there rolls the local change back (`replica-outbox.ts` `applyOpResults`).
 */

export type InboxTriageAction = InboxTriageRequestAction;

export interface InboxTriageRequest { action: InboxTriageAction; collectionId?: string; tags?: readonly string[]; until?: string }

export interface InboxTriageResultRow { itemId: string; status: 'applied' | 'unchanged' | 'failed'; reason?: string; message?: string; taskId?: string }
export interface InboxTriageOutcomeRow { action: InboxTriageAction; results: InboxTriageResultRow[]; applied: number; unchanged: number; failed: number }

export interface InboxTriage {
  triage(itemIds: readonly string[], request: InboxTriageRequest): InboxTriageOutcomeRow;
}

/** The planners' reasons as the replica's closed error codes (a whole-request refusal). */
const CODE_OF: Readonly<Record<InboxPlanRefusalCode, ReplicaErrorCode>> = { 'not-found': 'not-found', invalid: 'invalid', 'limit-exceeded': 'limit', 'hub-only': 'hub-only', 'already-task': 'invalid' };

export function createInboxTriage(ctx: ReplicaContext): InboxTriage {
  const { db } = ctx;

  function collectionOf(id: string | undefined): { id: string; trashed: boolean } | undefined {
    if (id === undefined) return undefined;
    const row = getRow<{ collection_id: string; trashed_at: string | null }>(db.prepare('SELECT collection_id, trashed_at FROM collections WHERE collection_id = ?'), id);
    return row === undefined ? undefined : { id: row.collection_id, trashed: row.trashed_at !== null };
  }

  function run(step: InboxStep): void {
    switch (step.type) {
      case 'item.update': editItem(ctx, step.id, step.patch as SaveSphereItemPatch); break;
      case 'item.trash': trashItem(ctx, step.id); break;
      case 'item.restore': restoreItem(ctx, step.id); break;
      case 'item.create': createItem(ctx, { id: step.id, type: step.itemType, title: step.title }); break;
      case 'link.create': queueOp(ctx, { type: 'link.create', fromItemId: step.fromItemId, toItemId: step.toItemId, kind: step.kind }); break;
    }
  }

  return {
    triage(itemIds, request) {
      const ids = [...new Set(itemIds)];
      if (ids.length === 0 || ids.length > INBOX_BULK_MAX) throw new ReplicaError('invalid', `Name 1 to ${INBOX_BULK_MAX} items.`);
      const now = isoNow(ctx);
      const collection = collectionOf(request.collectionId);
      const base = { action: request.action, ...(collection === undefined ? {} : { collection }), ...(request.tags === undefined ? {} : { tags: request.tags }), ...(request.until === undefined ? {} : { until: request.until }) };
      const refused = checkInboxTriageRequest({ ...base, taskId: 'pending' }, now);
      if (refused !== null) throw new ReplicaError(CODE_OF[refused.code], refused.message);

      const results: InboxTriageResultRow[] = [];
      for (const itemId of ids) {
        const item = readItem(db, itemId);
        if (item === null) { results.push({ itemId, status: 'failed', reason: 'not-found', message: 'That item is not on this device.' }); continue; }
        const planItem: InboxPlanItem = {
          id: item.id, type: item.type, title: item.title, archived: item.archived, tags: item.tags, collectionIds: item.collectionIds, trashedAt: item.trashedAt,
          deletedEdit: item.deletedEdit, inboxAt: item.inboxAt, inboxReason: item.inboxReason, snoozedUntil: item.snoozedUntil,
        };
        const taskId = request.action === 'convert-to-task' ? ctx.newId() : undefined;
        const plan = planInboxTriage(planItem, { ...base, ...(taskId === undefined ? {} : { taskId }) }, now);
        if (!plan.ok) { results.push({ itemId, status: 'failed', reason: plan.code, message: plan.message }); continue; }
        if (!plan.changed) { results.push({ itemId, status: 'unchanged' }); continue; }
        try {
          transaction(db, () => { for (const step of plan.steps) run(step); });
          results.push({ itemId, status: 'applied', ...(taskId === undefined ? {} : { taskId }) });
        } catch (error) {
          if (!(error instanceof ReplicaError)) throw error;
          results.push({ itemId, status: 'failed', reason: error.code, message: error.message });
        }
      }
      const applied = results.filter((r) => r.status === 'applied').length;
      const failed = results.filter((r) => r.status === 'failed').length;
      return { action: request.action, results, applied, unchanged: results.length - applied - failed, failed };
    },
  };
}
