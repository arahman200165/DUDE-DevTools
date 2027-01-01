import { UPLOAD_BLOB_OWNER_KIND } from '@dude-devtools/contracts/hub';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { removeBlobRef } from '../blobs/registry.js';

/**
 * Expires completed uploads that nothing attached, before their time: a finished upload is a plain copy of what was sent, so one whose import succeeded, or
 * one that is still waiting when an item is moved into the vault, is not kept until its expiry. `sha256` releases the uploads of that content (an imported
 * package); `'all'` releases every waiting upload except a guest's (the client of one that was still wanted gets `expired` and sends the file again).
 * Returns the hashes it released, for the caller to sweep after its commit; a blob something else references is never swept. Joins the caller's transaction.
 */
export function releaseCompletedUploads(db: Db, which: { sha256: string } | 'all', now: number): string[] {
  return transaction(db, () => {
    const waiting = "SELECT id, blob_sha256 FROM uploads WHERE state = 'complete' AND attached_at IS NULL AND blob_sha256 IS NOT NULL";
    const rows = (which === 'all'
      ? db.prepare(`${waiting} AND principal_kind <> 'guest'`).all()
      : db.prepare(`${waiting} AND blob_sha256 = ?`).all(which.sha256)) as unknown as Array<{ id: string; blob_sha256: string }>;
    for (const row of rows) {
      db.prepare("UPDATE uploads SET state = 'expired', name = NULL, updated_at = ? WHERE id = ?").run(now, row.id);
      removeBlobRef(db, { sha256: row.blob_sha256, ownerKind: UPLOAD_BLOB_OWNER_KIND, ownerId: row.id, now });
    }
    return [...new Set(rows.map((row) => row.blob_sha256))];
  });
}
