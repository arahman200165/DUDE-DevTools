import { BlobGcError, DEFAULT_BLOB_GC_GRACE_MS, applyBlobGc, previewBlobGc } from '../blobs/blob-gc.js';
import type { BlobGcDeps, BlobGcPlan } from '../blobs/blob-gc.js';
import { createLocalBlobStore } from '../blobs/local-blob-store.js';
import { drainAuditOutbox } from '../savesphere-db/audit-outbox.js';
import { audit } from '../security/audit.js';
import type { ConfirmationStore } from '../security/confirmation-store.js';
import { AdminError } from './admin-endpoint.js';
import type { AdminMethod } from './admin-endpoint.js';
import type { AdminMethodContext } from './methods.js';

/**
 * The owner's trigger for blob cleanup (32-SS6, Milestone 1090): the mark-and-sweep of `blobs/blob-gc.ts` on the elevated admin pipe, two-step under the Destructive-Action
 * Contract. It only ever removes blobs that nothing references and that have been unreferenced for the 7-day grace period. Vault files are rows of `savesphere.db`
 * (`vault_files`, `vault_file_chunks`), not blobs, so no cleanup can reach them. The previewed plan is kept in memory: the caller sends back only the token.
 */
export function buildBlobMethods(context: AdminMethodContext, shared: { now: () => number; confirmations: ConfirmationStore }): Record<string, AdminMethod> {
  let previewed: { token: string; plan: BlobGcPlan } | null = null;

  const deps = (): BlobGcDeps => {
    const db = context.saveSphereDb?.();
    if (db === undefined || context.paths === undefined) throw new AdminError('unavailable', 'SaveSphere storage is not set up on this Hub.');
    return {
      db, store: createLocalBlobStore(context.paths), confirmations: shared.confirmations, now: shared.now,
      afterCommit: () => { try { drainAuditOutbox(db, context.db, (input) => audit(context.db, input), shared.now); } catch { /* retried by the next drain */ } },
    };
  };

  return {
    'blobs.cleanup.preview': () => {
      const preview = previewBlobGc(deps());
      previewed = { token: preview.confirmToken, plan: preview.plan };
      return {
        confirmToken: preview.confirmToken, expiresAt: preview.expiresAt, consequenceClass: [...preview.consequenceClass],
        summary: { files: preview.plan.blobs.length, bytes: preview.plan.totalBytes, unreferencedForDays: DEFAULT_BLOB_GC_GRACE_MS / 86_400_000, moreRemain: preview.plan.truncated },
      };
    },
    'blobs.cleanup.apply': async (params) => {
      const token = (params as { confirmToken?: unknown } | null)?.confirmToken;
      if (typeof token !== 'string' || previewed === null || previewed.token !== token) throw new AdminError('confirmation-required', 'The confirmation is missing, expired or already used.');
      const { plan } = previewed;
      try {
        const result = await applyBlobGc(deps(), { plan, confirmToken: token });
        previewed = null;
        return { deleted: result.deleted, bytes: result.bytes, skipped: result.skipped.length, moreRemain: plan.truncated };
      } catch (error) {
        if (!(error instanceof BlobGcError)) throw error;
        // A held lease does not spend the token, so the same preview can be applied once the backup finishes.
        if (error.code === 'lease-held') throw new AdminError('conflict', error.message);
        previewed = null;
        throw new AdminError('confirmation-required', error.message);
      }
    },
  };
}
