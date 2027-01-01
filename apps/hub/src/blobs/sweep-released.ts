import type { Db } from '@dude-devtools/sqlite-store';
import type { HubAuditActorKind } from '@dude-devtools/contracts/hub';
import { ConfirmationStore } from '../security/confirmation-store.js';
import { BLOB_GC_ACTION, BlobGcError, applyBlobGc, planBlobGc } from './blob-gc.js';
import type { BlobStore } from './blob-store.js';

/** Private: each sweep's confirmation is spent in the same call. Nothing outside this module can mint one. */
const confirmations = new ConfirmationStore();

export interface SweepReleasedDeps {
  db: Db;
  store: Pick<BlobStore, 'delete'> | undefined;
  now: () => number;
  actor: { kind: HubAuditActorKind; id?: string };
  /** The audit detail's tag, saying what asked for the sweep. */
  trigger: string;
  afterCommit?: () => void;
}

/**
 * Deletes, now, the blob files among `hashes` that nothing references any more (the caller just released them). The plan is limited to exactly those hashes
 * and carries no grace; `applyBlobGc` still re-checks every blob inside its claiming transaction, so one that gained a reference since is skipped.
 * `deferred` counts the blobs that could not be deleted now (the blob store is leased by a backup, or the file would not go).
 */
export async function sweepReleasedBlobs(deps: SweepReleasedDeps, hashes: readonly string[]): Promise<{ deleted: number; bytes: number; deferred: number }> {
  const plan = planBlobGc(deps.db, { graceMs: 0, now: deps.now(), only: hashes });
  if (plan.blobs.length === 0) return { deleted: 0, bytes: 0, deferred: 0 };
  if (deps.store === undefined) return { deleted: 0, bytes: 0, deferred: plan.blobs.length };
  const confirmToken = confirmations.issue({ action: BLOB_GC_ACTION, digest: plan.digest, bindingId: 'cli', now: deps.now() });
  try {
    const result = await applyBlobGc({
      db: deps.db, store: deps.store, confirmations, now: deps.now, trigger: deps.trigger, actor: deps.actor,
      ...(deps.afterCommit === undefined ? {} : { afterCommit: deps.afterCommit }),
    }, { plan, confirmToken }, { bypassGrace: true });
    return { deleted: result.deleted, bytes: result.bytes, deferred: result.skipped.filter((skip) => skip.reason === 'delete-failed').length };
  } catch (error) {
    if (error instanceof BlobGcError && error.code === 'lease-held') return { deleted: 0, bytes: 0, deferred: plan.blobs.length };
    throw error;
  }
}
