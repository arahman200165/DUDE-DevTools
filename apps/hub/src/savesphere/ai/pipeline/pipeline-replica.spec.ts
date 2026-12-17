import { afterEach, describe, expect, it } from 'vitest';
import { REPLICA_PASSAGE_KINDS, passageAnchor } from '@dude-devtools/savesphere';
import { SAVESPHERE_REPLICA_PASSAGE_KINDS } from '@dude-devtools/contracts/hub';
import { readFeed } from '../../change-feed.js';
import { loadReplicaPassages } from '../../replica-passages.js';
import { AI_HUB_ONLY_ARTIFACT_KINDS, AI_PASSAGE_ARTIFACT_KINDS } from './job-kinds.js';
import { buildProvenance } from './processor-registry.js';
import { contentHashOfItem } from './source.js';
import { openPipelineFixture } from './pipeline-fixture.js';
import type { PipelineFixture } from './pipeline-fixture.js';

/**
 * Milestone 1027 (PD-254, PD-264): of the AI artifacts only the TEXT of a `transcript` and a `summary` reaches a replica (as derived passages in the change feed); `proposal`, `thread` and `embedding` are Hub-only and
 * rebuildable: no passage, no feed row, nothing a replica entity read can return.
 */
const open: PipelineFixture[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.close(); });
const start = (): PipelineFixture => { const f = openPipelineFixture(); open.push(f); return f; };
const provenance = (f: PipelineFixture, name = 'test.proc') => buildProvenance({ name, version: '1' }, { provider: 'fake', model: 'm' }, f.now());
const passagesFeed = (f: PipelineFixture, itemId: string) => readFeed(f.db, 0, 1000).entries.filter((e) => e.entityKind === 'passages' && e.entityId === itemId);

describe('what travels to a replica', () => {
  it('the passage kinds are exactly ocr, annotation, transcript and summary, in the portable package and the contract', () => {
    expect([...REPLICA_PASSAGE_KINDS]).toEqual(['ocr', 'annotation', 'transcript', 'summary']);
    expect([...SAVESPHERE_REPLICA_PASSAGE_KINDS]).toEqual([...REPLICA_PASSAGE_KINDS]);
    expect([...AI_PASSAGE_ARTIFACT_KINDS]).toEqual(['transcript', 'summary']);
    expect([...AI_HUB_ONLY_ARTIFACT_KINDS]).toEqual(['embedding', 'proposal', 'thread']);
  });

  it('proposal, thread and embedding artifacts leave no passage, no feed row and nothing for the replica to read', async () => {
    const f = start();
    const id = f.note(['a note with a block']);
    const hash = contentHashOfItem(f.db, id);
    for (const kind of ['proposal', 'thread'] as const) {
      const out = await f.pipeline.artifacts.record({ target: { itemId: id, contentHash: hash }, kind, provenance: provenance(f, `test.${kind}`), body: JSON.stringify({ secretPlan: 'do not sync' }), passages: [{ text: 'do not sync' }] });
      expect(out.state).toBe('recorded');
    }
    const emb = await f.pipeline.artifacts.record({ target: { itemId: id, contentHash: hash, blockId: 'b0' }, kind: 'embedding', provenance: provenance(f, 'test.embedding'), body: JSON.stringify({ blockId: 'b0', modelId: 'm', dimensions: 384 }) });
    expect(emb.state).toBe('recorded');
    expect(f.rows('SELECT kind FROM derived_artifacts ORDER BY kind')).toEqual([{ kind: 'embedding' }, { kind: 'proposal' }, { kind: 'thread' }]);
    expect(f.rows("SELECT kind FROM doc_blocks WHERE item_id = ? AND ordinal >= 1000000000", id)).toEqual([]);
    expect(passagesFeed(f, id)).toEqual([]);
    expect(loadReplicaPassages(f.db, [id])).toEqual({ found: [], missing: [id] });
    // The list view names them with provenance, never content.
    const views = await f.pipeline.derivedOf(id);
    expect(views.map((v) => v.kind).sort()).toEqual(['embedding', 'proposal', 'thread']);
    expect(JSON.stringify(views)).not.toContain('do not sync');
    expect(views.find((v) => v.kind === 'embedding')!.blockId).toBe('b0');
  });

  it('a summary and a transcript text become derived passages with a feed row; the transcript is anchored to its recording and replaced, never duplicated, by a new version', async () => {
    const f = start();
    const id = f.note(['spoken words']);
    const upload = await f.upload(new Uint8Array([9, 8, 7, 6]), { name: 'memo.m4a', mime: 'audio/mp4' });
    const attached = f.attachments.add(id, { uploadId: upload }, f.OWNER, { kind: 'owner', id: 'owner-1' });
    const att = f.rows<{ blob_sha256: string }>('SELECT blob_sha256 FROM attachments WHERE id = ?', attached.id)[0]!;
    const target = { itemId: id, contentHash: att.blob_sha256, attachmentId: attached.id };
    const first = await f.pipeline.artifacts.record({ target, kind: 'transcript', provenance: provenance(f), body: 'hello there', passages: [{ text: 'hello there', startSeconds: 65, endSeconds: 70 }] });
    expect(first.state).toBe('recorded');
    const found = loadReplicaPassages(f.db, [id]).found[0]!;
    expect(found.passages).toHaveLength(1);
    expect(found.passages[0]).toMatchObject({ kind: 'transcript', text: 'hello there', attachmentId: attached.id });
    // Milestone 1030: the start and the end second travel in the block ID, so a replica knows the moment without any new field.
    expect(passageAnchor('transcript', found.passages[0]!.blockId)).toMatchObject({ startSeconds: 65, endSeconds: 70 });
    expect(passagesFeed(f, id).map((e) => e.op)).toEqual(['upsert']);
    // A newer processor version replaces it.
    const second = await f.pipeline.artifacts.record({ target, kind: 'transcript', provenance: { ...provenance(f), version: '2' }, body: 'hello there again', passages: [{ text: 'hello there again', startSeconds: 65 }] });
    expect(second.state).toBe('recorded');
    expect(f.rows("SELECT text FROM doc_blocks WHERE item_id = ? AND kind = 'transcript'", id)).toEqual([{ text: 'hello there again' }]);
    expect(f.rows("SELECT processor_version FROM derived_artifacts WHERE item_id = ? AND kind = 'transcript'", id)).toEqual([{ processor_version: '2' }]);
  });

  it('the vault is never written: recording for a vault id is refused', async () => {
    const f = start();
    f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('v1', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    await expect(f.pipeline.artifacts.record({ target: { itemId: 'v1', contentHash: 'a'.repeat(64) }, kind: 'summary', provenance: provenance(f), body: 'x', passages: [{ text: 'x' }] })).rejects.toThrow();
    expect(f.rows('SELECT id FROM derived_artifacts')).toEqual([]);
  });
});
