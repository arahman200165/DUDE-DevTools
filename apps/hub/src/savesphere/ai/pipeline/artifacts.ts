import { createHash } from 'node:crypto';
import type { BlobStore } from '../../../blobs/blob-store.js';
import { addBlobRef, recordBlob, removeBlobRef } from '../../../blobs/registry.js';
import { SaveSphereError, commit } from '../../context.js';
import type { SaveSphereContext } from '../../context.js';
import { readBlobHead } from '../../recognition/recognition-pages.js';
import { isVaultItem } from '../../recognition/vault-guard.js';
import { deleteAiPassages, replaceAiPassages } from './ai-passages.js';
import type { AiPassageInput } from './ai-passages.js';
import { AI_ARTIFACT_KINDS, AI_PASSAGE_ARTIFACT_KINDS, isAiArtifactKind } from './job-kinds.js';
import type { AiArtifactKind, AiPassageArtifactKind } from './job-kinds.js';
import { provenanceHash } from './processor-registry.js';
import type { AiProvenance, AiTarget } from './processor-registry.js';
import { artifactSourceHash, eligibleItem } from './source.js';

/**
 * AI results as DERIVED ARTIFACTS with provenance (32-SS5, Milestone 1027; PD-254; the 32-SS3 identity of migration 0016, no new table). One run of one processor on one input is one `derived_artifacts` row whose identity is
 * (item, `source_sha256`, processor name, version): `source_sha256` is the input's content hash (a block's is hashed with its block ID, `artifactSourceHash`). The result is a small text blob (owner kind
 * `derived-artifact`) with a front matter that carries the provenance (processor, version, provider, model, time, the kind and the block or attachment), then the body: the summary or transcript TEXT, or for the Hub-only
 * kinds a JSON body (`embedding` is a POINTER `{blockId, modelId}` only: the vector is Milestone 1028's `vectors.db`). `params_hash` holds a hash of provider and model (visible when a model changes; not identity), and for an
 * `embedding` a hash of the block ID, which is what groups one block's pointers.
 *
 * - **Never drop before replacing.** A new version or a changed input never removes the old artifact until the new one is recorded: the replacement is inserted first and the superseded rows (same item and kind for a
 *   summary, proposal or thread; the same source for a transcript; the same block for an embedding) go in the SAME transaction, with their blob references and passages.
 * - **Passages.** Only `summary` and `transcript` text becomes derived passages (`ai-passages.ts`); `embedding`, `proposal` and `thread` have none, so they are Hub-only by construction.
 * - **A deterministic failure is recorded** (`state = 'failed'`, one closed code) so it is not retried until the processor version changes.
 * - A vault item is refused (`vault-type`), a gone or trashed one is `gone`. No audit rows here: the broker audits the call, and an artifact holds no secret.
 */
export const AI_ARTIFACT_BLOB_MAX_BYTES = 1024 * 1024;
const HEAD_BYTES = 2048;
const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface RecordAiArtifactInput {
  target: AiTarget;
  kind: AiArtifactKind;
  provenance: AiProvenance;
  /** The text (summary, transcript) or the JSON (embedding pointer, proposal, thread), at most 1 MiB. */
  body: string;
  /** The text that becomes passages, for `summary` (one entry) and `transcript` (one per timestamped segment); ignored for the Hub-only kinds. */
  passages?: readonly AiPassageInput[];
}

export type RecordAiArtifactOutcome =
  | { state: 'recorded'; artifactId: string; replaced: number }
  | { state: 'unchanged'; artifactId: string }
  | { state: 'gone' };

export interface AiArtifactView {
  id: string;
  kind: AiArtifactKind;
  state: 'ok' | 'failed';
  processor: string;
  version: string;
  /** From the stored provenance; empty when the stored file is unreadable. */
  provider: string;
  model: string;
  /** ISO-8601; the artifact's creation time. */
  at: string;
  /** The closed failure code of a failed run. */
  error: string | null;
  /** The block an `embedding` pointer names. */
  blockId: string | null;
}

export interface AiArtifacts {
  record(input: RecordAiArtifactInput): Promise<RecordAiArtifactOutcome>;
  /** Records a deterministic failure so the work is not retried until the processor version changes. */
  recordFailure(input: { target: AiTarget; kind: AiArtifactKind; processor: { name: string; version: string }; code: string }): { state: 'recorded' | 'unchanged' | 'gone' };
  /** The AI artifacts of an item with their provenance, newest first. NEVER content. */
  list(itemId: string): Promise<AiArtifactView[]>;
  /** Removes one artifact: its row, blob reference and passages. Returns whether it existed. Used by the sweep. */
  remove(artifactId: string): boolean;
}

/** The stored file: a front matter with one JSON `provenance` line, then the body. */
export function aiArtifactFile(kind: AiArtifactKind, provenance: AiProvenance, target: AiTarget, body: string): string {
  const head = [
    '---',
    `kind: ${JSON.stringify(kind)}`,
    `provenance: ${JSON.stringify(provenance)}`,
    `sourceSha256: ${JSON.stringify(artifactSourceHash(target))}`,
    ...(target.blockId === undefined ? [] : [`blockId: ${JSON.stringify(target.blockId)}`]),
    ...(target.attachmentId === undefined ? [] : [`attachmentId: ${JSON.stringify(target.attachmentId)}`]),
    '---',
  ];
  return `${head.join('\n')}\n${body}`;
}

/** Reads the provenance and the block out of a stored file's front matter; total (a malformed file gives undefined fields). */
export function parseAiArtifactHead(text: string | undefined): { provenance?: AiProvenance; blockId?: string } {
  if (text === undefined) return {};
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (match === null) return {};
  const out: { provenance?: AiProvenance; blockId?: string } = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const m = /^(provenance|blockId): (.*)$/.exec(line);
    if (m === null) continue;
    let value: unknown;
    try { value = JSON.parse(m[2]!); } catch { continue; }
    if (m[1] === 'blockId' && typeof value === 'string') out.blockId = value;
    if (m[1] === 'provenance' && typeof value === 'object' && value !== null) {
      const v = value as Record<string, unknown>;
      if (typeof v['name'] === 'string' && typeof v['version'] === 'string' && typeof v['provider'] === 'string' && typeof v['model'] === 'string' && typeof v['at'] === 'string') {
        out.provenance = { name: v['name'], version: v['version'], provider: v['provider'], model: v['model'], at: v['at'] };
      }
    }
  }
  return out;
}

export function createAiArtifacts(ctx: SaveSphereContext, deps: { blobs?: Pick<BlobStore, 'put' | 'open'> }): AiArtifacts {
  const { db } = ctx;
  const identity = (itemId: string, source: string, processor: string, version: string): { id: string; state: string } | undefined =>
    db.prepare('SELECT id, state FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND processor = ? AND processor_version = ?').get(itemId, source, processor, version) as { id: string; state: string } | undefined;

  /** One artifact's whole removal: passages, blob reference, row. Inside a transaction. */
  function drop(row: { id: string; item_id: string; output_sha256: string | null }, at: number): void {
    deleteAiPassages(db, row.item_id, row.id, at);
    if (row.output_sha256 !== null) removeBlobRef(db, { sha256: row.output_sha256, ownerKind: 'derived-artifact', ownerId: row.id, now: at });
    db.prepare('DELETE FROM derived_artifacts WHERE id = ?').run(row.id);
  }

  /** The rows a new artifact supersedes: by kind the same item (summary, proposal, thread), the same source (transcript) or the same block (embedding). */
  function superseded(input: RecordAiArtifactInput, newId: string, source: string): Array<{ id: string; item_id: string; output_sha256: string | null }> {
    const base = 'SELECT id, item_id, output_sha256 FROM derived_artifacts WHERE item_id = ? AND kind = ? AND id <> ?';
    if (input.kind === 'transcript') return db.prepare(`${base} AND source_sha256 = ?`).all(input.target.itemId, input.kind, newId, source) as unknown as Array<{ id: string; item_id: string; output_sha256: string | null }>;
    if (input.kind === 'embedding') return db.prepare(`${base} AND params_hash = ?`).all(input.target.itemId, input.kind, newId, sha256Hex(`block:${input.target.blockId ?? ''}`).slice(0, 16)) as unknown as Array<{ id: string; item_id: string; output_sha256: string | null }>;
    return db.prepare(base).all(input.target.itemId, input.kind, newId) as unknown as Array<{ id: string; item_id: string; output_sha256: string | null }>;
  }

  const paramsHashOf = (input: RecordAiArtifactInput): string => (input.kind === 'embedding' ? sha256Hex(`block:${input.target.blockId ?? ''}`).slice(0, 16) : provenanceHash(input.provenance));

  async function record(input: RecordAiArtifactInput): Promise<RecordAiArtifactOutcome> {
    if (!isAiArtifactKind(input.kind)) throw new SaveSphereError('invalid', 'That is not an AI artifact kind.');
    const itemId = input.target.itemId;
    if (isVaultItem(db, itemId)) throw new SaveSphereError('vault-type', 'A vault item is never processed by the AI.');
    if (!eligibleItem(db, itemId)) return { state: 'gone' };
    const source = artifactSourceHash(input.target);
    const { name, version } = input.provenance;
    const existing = identity(itemId, source, name, version);
    if (existing !== undefined && existing.state === 'ok') return { state: 'unchanged', artifactId: existing.id };
    if (deps.blobs === undefined) throw new SaveSphereError('invalid', 'AI results cannot be stored on this Hub.');
    const file = Buffer.from(aiArtifactFile(input.kind, input.provenance, input.target, input.body), 'utf8');
    const stored = await deps.blobs.put(file, { maxBytes: AI_ARTIFACT_BLOB_MAX_BYTES + 4096 });
    const artifactId = ctx.newId();
    return commit(ctx, (): RecordAiArtifactOutcome => {
      if (!eligibleItem(db, itemId)) return { state: 'gone' };
      const at = ctx.now();
      if (existing !== undefined) db.prepare('DELETE FROM derived_artifacts WHERE id = ?').run(existing.id);
      recordBlob(db, { sha256: stored.sha256, size: stored.size, now: at, created: stored.created });
      db.prepare(
        `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, 'ok', NULL, ?, ?, ?)`,
      ).run(artifactId, itemId, input.kind, source, name, version, paramsHashOf(input), stored.sha256, stored.size, input.provenance.at);
      addBlobRef(db, { sha256: stored.sha256, ownerKind: 'derived-artifact', ownerId: artifactId, now: at });
      // The replacement exists now: only then do the superseded artifacts go (never before).
      const old = superseded(input, artifactId, source);
      for (const row of old) drop(row, at);
      if ((AI_PASSAGE_ARTIFACT_KINDS as readonly string[]).includes(input.kind) && input.passages !== undefined) {
        replaceAiPassages(db, itemId, artifactId, input.kind as AiPassageArtifactKind, input.passages, at);
      }
      return { state: 'recorded', artifactId, replaced: old.length };
    });
  }

  function recordFailure(input: { target: AiTarget; kind: AiArtifactKind; processor: { name: string; version: string }; code: string }): { state: 'recorded' | 'unchanged' | 'gone' } {
    const itemId = input.target.itemId;
    if (!eligibleItem(db, itemId)) return { state: 'gone' };
    const source = artifactSourceHash(input.target);
    if (identity(itemId, source, input.processor.name, input.processor.version) !== undefined) return { state: 'unchanged' };
    commit(ctx, () => {
      db.prepare(
        `INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at)
         VALUES(?, ?, ?, ?, ?, ?, '', 'failed', ?, NULL, NULL, ?)`,
      ).run(ctx.newId(), itemId, input.kind, source, input.processor.name, input.processor.version, input.code.slice(0, 64), new Date(ctx.now()).toISOString());
    });
    return { state: 'recorded' };
  }

  async function list(itemId: string): Promise<AiArtifactView[]> {
    const rows = db.prepare(
      `SELECT id, kind, state, processor, processor_version, error, output_sha256, created_at FROM derived_artifacts WHERE item_id = ? AND kind IN (${AI_ARTIFACT_KINDS.map(() => '?').join(', ')}) ORDER BY created_at DESC, rowid DESC`,
    ).all(itemId, ...AI_ARTIFACT_KINDS) as unknown as Array<{ id: string; kind: string; state: 'ok' | 'failed'; processor: string; processor_version: string; error: string | null; output_sha256: string | null; created_at: string }>;
    const out: AiArtifactView[] = [];
    for (const row of rows) {
      if (!isAiArtifactKind(row.kind)) continue;
      const head = row.output_sha256 === null || deps.blobs === undefined ? {} : parseAiArtifactHead(await readBlobHead(deps.blobs, row.output_sha256, HEAD_BYTES));
      out.push({
        id: row.id, kind: row.kind, state: row.state, processor: row.processor, version: row.processor_version, provider: head.provenance?.provider ?? '', model: head.provenance?.model ?? '',
        at: row.created_at, error: row.error, blockId: row.kind === 'embedding' ? head.blockId ?? null : null,
      });
    }
    return out;
  }

  function remove(artifactId: string): boolean {
    return commit(ctx, () => {
      const row = db.prepare("SELECT id, item_id, output_sha256 FROM derived_artifacts WHERE id = ? AND kind IN ('embedding', 'transcript', 'summary', 'proposal', 'thread')").get(artifactId) as { id: string; item_id: string; output_sha256: string | null } | undefined;
      if (row === undefined) return false;
      drop(row, ctx.now());
      return true;
    });
  }

  return { record, recordFailure, list, remove };
}
