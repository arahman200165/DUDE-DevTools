import { rmSync, existsSync } from 'node:fs';
import type { Db } from '@dude-devtools/sqlite-store';
import { removeBlobRef } from '../../../blobs/registry.js';
import { SAVESPHERE_SCRUBBED_ARTIFACT_KINDS } from '../../../backup/snapshot.js';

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

/** Removes every artifact row of the given kinds of a `savesphere.db` with its blob reference (the pointer or text only; a vector is not here), and the cascading `ai_proposals` rows. Returns how many artifacts. Run inside the caller's transaction. */
export function dropAiArtifactsOfKinds(db: Db, kinds: readonly string[], now: number): number {
  let removed = 0;
  const marks = kinds.map(() => '?').join(', ');
  for (;;) {
    const rows = db.prepare(`SELECT id, output_sha256 FROM derived_artifacts WHERE kind IN (${marks}) LIMIT 500`).all(...kinds) as unknown as Array<{ id: string; output_sha256: string | null }>;
    if (rows.length === 0) return removed;
    for (const row of rows) {
      if (row.output_sha256 !== null) removeBlobRef(db, { sha256: row.output_sha256, ownerKind: 'derived-artifact', ownerId: row.id, now });
      db.prepare('DELETE FROM derived_artifacts WHERE id = ?').run(row.id);
      removed += 1;
    }
  }
}

/** Removes every `embedding` artifact row (the pointers; see `dropAiArtifactsOfKinds`). */
export const dropEmbeddingArtifacts = (db: Db, now: number): number => dropAiArtifactsOfKinds(db, ['embedding'], now);

/**
 * What a restore does about the AI's derived content (32-SS5, Milestone 1034; PD-264): the artifacts of the scrubbed kinds (summary, proposal, thread, embedding) and the summary passages are removed from the restored database
 * (a backup made by this Hub never carries them, an older one might). Run inside the caller's transaction BEFORE the search index is rebuilt. Returns the number of artifacts removed.
 */
export function dropAiDerivedData(db: Db, now: number): number {
  const removed = dropAiArtifactsOfKinds(db, SAVESPHERE_SCRUBBED_ARTIFACT_KINDS, now);
  db.exec("DELETE FROM doc_blocks WHERE kind = 'summary'");
  return removed;
}
