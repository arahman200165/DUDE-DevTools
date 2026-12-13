import type { ItemPropertiesService } from './item-properties-service.js';

/**
 * The `source_meta` promotion job (32-SS5, Milestone 1007, PD-244: "keys matching a property of the item's type are copied into properties, and the rest stay in `source_meta` and are shown read-only under the item.
 * Promotion is idempotent and never deletes `source_meta`"). The queue kind is `structure.promote-source-meta`, payload `{ typeId }`; it is queued when a property is created or renamed on a type (idempotency key
 * `promote:<typeId>`, so a burst of edits is one job), runs inline in the Hub in bounded steps, and is safe to run again: a property that already holds a value is never overwritten, and a value the owner cleared is
 * never promoted again. The on-demand path is `ItemPropertiesService.get`, which promotes the one item it reads.
 */
export const PROMOTE_SOURCE_META_KIND = 'structure.promote-source-meta';
export const PROMOTE_SOURCE_META_TIMEOUT_MS = 5 * 60_000;
export const PROMOTE_SOURCE_META_STEP = 200;

/** The queue input for one type (the caller is `run`'s binding; the payload is an id, never content). */
export const promoteSourceMetaJob = (typeId: string): { kind: string; payload: { typeId: string }; idempotencyKey: string } => ({
  kind: PROMOTE_SOURCE_META_KIND, payload: { typeId }, idempotencyKey: `promote:${typeId}`,
});

/** Runs the promotion of one type to the end (or until `signal` aborts); returns the counts for the job's summary. */
export function runPromoteSourceMeta(service: Pick<ItemPropertiesService, 'promoteType'>, typeId: string, signal?: AbortSignal): { scanned: number; promoted: number } {
  let scanned = 0;
  let promoted = 0;
  let after: string | undefined;
  for (;;) {
    if (signal?.aborted === true) break;
    const step = service.promoteType(typeId, { limit: PROMOTE_SOURCE_META_STEP, ...(after === undefined ? {} : { after }) });
    scanned += step.scanned;
    promoted += step.promoted;
    if (step.next === null) break;
    after = step.next;
  }
  return { scanned, promoted };
}
