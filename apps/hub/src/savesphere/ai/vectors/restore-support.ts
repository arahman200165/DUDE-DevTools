import { rmSync, existsSync } from 'node:fs';
import type { Db } from '@dude-devtools/sqlite-store';
import { removeBlobRef } from '../../../blobs/registry.js';

/**
 * What a restore does about vectors (32-SS5, Milestone 1028; PD-255): vectors are derived and NEVER in a backup, so after a restore the old `vectors.db` is deleted (it described passages of the replaced
 * `savesphere.db`) and the restored `savesphere.db` forgets its `embedding` pointer artifacts, so the pipeline's backfill sees nothing as embedded and re-enqueues `ai.embed` for everything. Neither function reads or
 * writes a vector.
 */
export function removeVectorsFiles(vectorsDbPath: string): boolean {
  let removed = false;
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(`${vectorsDbPath}${suffix}`)) { rmSync(`${vectorsDbPath}${suffix}`, { force: true }); removed = true; }
  }
  return removed;
}

/** Removes every `embedding` artifact row of a `savesphere.db` with its blob reference (the pointer only; the vector is not here). Returns how many. Run inside the caller's transaction. */
export function dropEmbeddingArtifacts(db: Db, now: number): number {
  let removed = 0;
  for (;;) {
    const rows = db.prepare("SELECT id, output_sha256 FROM derived_artifacts WHERE kind = 'embedding' LIMIT 500").all() as unknown as Array<{ id: string; output_sha256: string | null }>;
    if (rows.length === 0) return removed;
    for (const row of rows) {
      if (row.output_sha256 !== null) removeBlobRef(db, { sha256: row.output_sha256, ownerKind: 'derived-artifact', ownerId: row.id, now });
      db.prepare('DELETE FROM derived_artifacts WHERE id = ?').run(row.id);
      removed += 1;
    }
  }
}
