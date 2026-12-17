import { afterEach, describe, expect, it } from 'vitest';
import { ORGANIZE_DELAY_MS, createAiTriggers } from '../pipeline/triggers.js';
import { SENTINEL_NOTE, openOrganizeFixture } from './organize-fixture.js';
import type { OrganizeFixture } from './organize-fixture.js';

let f: OrganizeFixture | undefined;
afterEach(() => { f?.close(); f = undefined; });
const triggersOf = (fx: OrganizeFixture) => createAiTriggers({ pipeline: fx.pipeline, db: fx.db, now: fx.now });

describe('the capture trigger queues the real organization job', () => {
  it('queues ai.organize for a captured item, a few seconds out, and runs it to a stored proposal', async () => {
    f = openOrganizeFixture({ answer: JSON.stringify({ title: { value: 'Better', confidence: 0.9, reason: 'r' } }) });
    const id = f.makeNote();
    const t0 = f.now();
    triggersOf(f).onCaptured([id]);
    const jobs = f.jobs('ai.organize');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.run_after).toBe(t0 + ORGANIZE_DELAY_MS);
    expect(JSON.parse(jobs[0]!.payload_json)).toMatchObject({ itemId: id, processor: 'organize.llm@organize-v1.p1' });
    triggersOf(f).onCaptured([id]);
    expect(f.jobs('ai.organize')).toHaveLength(1);
    await f.runJobs();
    expect(await f.organize.service.forItem(id)).toMatchObject({ status: 'open', fields: { title: { value: 'Better' } } });
    expect(f.item(id).title).toBe('Pad thai');
  });

  it('queues nothing when the organization task is disabled or the pipeline is paused', () => {
    f = openOrganizeFixture({ taskEnabled: false });
    const id = f.makeNote();
    triggersOf(f).onCaptured([id]);
    expect(f.jobs('ai.organize')).toEqual([]);
    f.ai.settings.update({ tasks: { organization: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, f.OWNER);
    f.ai.settings.update({ paused: true }, f.OWNER);
    const paused = f.organize.service.request(id);
    expect(paused).toMatchObject({ queued: false, reason: 'paused' });
  });

  it('queues nothing for the vault, and nothing for an item pinned in all four fields', () => {
    f = openOrganizeFixture();
    f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('v1', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    triggersOf(f).onCaptured(['v1']);
    const three = f.makeNote('Three', 'x');
    f.organize.service.setPins(three, { title: true, type: true, tags: true }, f.OWNER);
    triggersOf(f).onCaptured([three]);
    expect(f.jobs('ai.organize')).toHaveLength(1); // the destination is still open
    const four = f.makeNote('Four', 'y');
    f.organize.service.setPins(four, { title: true, type: true, tags: true, destination: true }, f.OWNER);
    triggersOf(f).onCaptured([four]);
    expect(f.jobs('ai.organize')).toHaveLength(1);
  });
});
