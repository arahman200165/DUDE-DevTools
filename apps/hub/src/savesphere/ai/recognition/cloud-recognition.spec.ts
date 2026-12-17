import { afterEach, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SAVESPHERE_CLOUD_REFUSALS, SAVESPHERE_RECOGNITION_CLOUD_PROVIDERS, SaveSphereRecognizeCloudResponse } from '@dude-devtools/contracts/hub';
import { RECOGNITION_CLOUD_PROVIDERS } from '@dude-devtools/persistence';
import { disclosureFor } from '@dude-devtools/savesphere-ai';
import type { Broker } from '@dude-devtools/savesphere-ai';
import { CLOUD_REFUSALS, CloudRefusedError, setNeverCloud } from '../../recognition/cloud-slot.js';
import { MAX_PAGE_TEXT_CHARS } from '../../recognition/processors.js';
import { createBrokerCloudProvider } from './broker-cloud-recognition.js';
import { SENTINEL_IMAGE, SENTINEL_TEXT, openCloudFixture, pngBytes } from './cloud-recognition-fixture.js';
import type { CloudFixture, CloudFixtureOptions } from './cloud-recognition-fixture.js';

/**
 * Cloud recognition through the broker (32-SS5, Milestone 1031): a page goes slot -> broker -> processor -> recognition passages with cloud provenance, every refusal path sends NOTHING (the fake provider's call log is
 * empty), the page counter and the ledger count only what was sent, and no sentinel in the image or the answer reaches anything the Hub keeps besides the recognized text itself.
 */
const open: CloudFixture[] = [];
const start = (options: CloudFixtureOptions = {}): CloudFixture => { const h = openCloudFixture(options); open.push(h); return h; };
afterEach(() => { while (open.length > 0) open.pop()!.close(); });
const owner = { kind: 'owner', id: 'owner-1' } as const;

describe('a page read by the cloud, end to end', () => {
  it('goes slot -> broker -> processor and is stored as the same recognized text and ocr passages, with cloud provenance', async () => {
    const h = start();
    const { itemId, sha } = await h.image();
    const plan = await h.service.request(itemId, {}, owner);
    expect(plan).toMatchObject({ dryRun: false, mode: 'vision-ocr', providerLabel: 'Fake cloud', pages: 1, queued: 1, alreadyDone: 0, refused: [], pagesThisMonth: 0, pageCap: 10, neverCloud: false });
    expect(Value.Check(SaveSphereRecognizeCloudResponse, plan)).toBe(true);
    expect(h.provider.calls).toEqual([]); // the request itself sends nothing

    const ended = await h.runJobs();
    expect(ended).toHaveLength(1);
    expect(ended[0]!.ended).toBe('succeeded');
    expect(h.provider.calls).toEqual([expect.objectContaining({ slot: 'vision', model: 'fake-chat' })]);
    expect(h.pages()).toBe(1);

    expect(h.cloudPages()).toEqual([{ item_id: itemId, page: 0, state: 'recognized', engine: 'cloud.anthropic', engine_version: 'fake-chat' }]);
    expect(h.ocrPassages(itemId).map((p) => p.text)).toEqual([`${SENTINEL_TEXT} printed words`]);
    const artifact = h.rows<{ processor: string; processor_version: string; source_sha256: string; state: string }>("SELECT processor, processor_version, source_sha256, state FROM derived_artifacts WHERE kind = 'recognized-text'");
    expect(artifact).toEqual([{ processor: 'cloud.anthropic', processor_version: 'fake-chat', source_sha256: sha, state: 'ok' }]);
    // The broker's own records: one disclosure row (ok, cloud, one item, no content) and one ledger row with a cost.
    expect(h.disclosures()).toEqual([expect.objectContaining({ task: 'cloud-recognition', outcome: 'ok', egress: 'cloud', item_count: 1 })]);
    expect(h.ledger()).toHaveLength(1);
    expect(h.ledger()[0]!.cost_micro_usd).toBeGreaterThan(0);
    expect(h.audit.rows.some((r) => r.event === 'savesphere.ai-call')).toBe(true);
    expect(h.auditEvents().some((e) => e.event === 'savesphere.recognition-backfill-started' && e.detail['mode'] === 'cloud' && e.detail['queued'] === 1)).toBe(true);
  });

  it('reads a handwritten page through the handwriting slot', async () => {
    const h = start();
    const { itemId } = await h.image('note.png');
    expect((await h.service.request(itemId, { mode: 'handwriting' }, owner)).queued).toBe(1);
    await h.runJobs();
    expect(h.provider.calls.map((c) => c.slot)).toEqual(['handwriting']);
    expect(h.cloudPages()).toHaveLength(1);
  });

  it('reads each flagged PDF page as its own job and a cloud reading supersedes the page another engine read, without touching the other pages', async () => {
    const h = start();
    const { itemId, sha } = await h.pdf(3);
    // Tesseract read pages 1 and 2 earlier.
    for (const page of [1, 2]) {
      await h.framework.artifacts.recordPage({
        itemId, page, expectedPages: [1, 2, 3], threshold: 0.6, actor: { kind: 'system' }, result: { kind: 'recognized', recognition: { page, text: `local text of page ${page}`, confidence: 0.9, regions: [] } },
        provenance: { processor: 'ocr.tesseract', processorVersion: '7.0.0', engine: 'tesseract', paramsHash: 'p', sourceSha256: sha, at: '2026-12-17T10:00:00.000Z' },
      });
    }
    expect(h.ocrPassages(itemId)).toHaveLength(2);
    const plan = await h.service.request(itemId, {}, owner);
    expect(plan).toMatchObject({ pages: 3, queued: 3, alreadyDone: 0 });
    await h.runJobs();
    expect(h.provider.calls).toHaveLength(3);
    expect(h.cloudPages().map((p) => [p.page, p.state])).toEqual([[1, 'recognized'], [2, 'recognized'], [3, 'recognized']]);
    // One reading per page in the index: the three cloud passages, none of the local text of the pages the cloud read.
    const texts = h.ocrPassages(itemId).map((p) => p.text);
    expect(texts).toHaveLength(3);
    expect(texts.every((t) => t.startsWith(SENTINEL_TEXT))).toBe(true);
    expect(h.pages()).toBe(3);
    // A second request has nothing left to read: no job, no call.
    const again = await h.service.request(itemId, {}, owner);
    expect(again).toMatchObject({ queued: 0, alreadyDone: 3 });
    expect(h.provider.calls).toHaveLength(3);
  });

  it('an empty answer never replaces text another engine read', async () => {
    const h = start({ answer: () => '   ' });
    const { itemId, sha } = await h.image();
    await h.framework.artifacts.record({ itemId, pages: [{ page: 0, text: 'text the local engine read', confidence: 0.9, regions: [] }], threshold: 0.6, family: 'ocr', actor: { kind: 'system' },
      provenance: { processor: 'ocr.tesseract', processorVersion: '7.0.0', engine: 'tesseract', paramsHash: 'p', sourceSha256: sha, at: '2026-12-17T10:00:00.000Z' } });
    await h.service.request(itemId, {}, owner);
    const [ended] = await h.runJobs();
    expect(ended!.summary).toContain('nothing-recognized');
    expect(h.ocrPassages(itemId).map((p) => p.text)).toEqual(['text the local engine read']);
  });

  it('a request for the same page twice is one job (the idempotency key names the page)', async () => {
    const h = start();
    const { itemId } = await h.pdf(2);
    await h.service.request(itemId, {}, owner);
    await h.service.request(itemId, {}, owner);
    expect(h.jobs()).toHaveLength(2);
    expect(new Set(h.jobs().map((j) => j.key)).size).toBe(2);
  });
});

describe('every refusal sends nothing', () => {
  async function queuedImage(options: CloudFixtureOptions): Promise<{ h: CloudFixture; itemId: string }> {
    const h = start(options);
    const { itemId } = await h.image();
    return { h, itemId };
  }

  it('no provider chosen (cloudProvider none): refused up front and, run anyway, `refused: no-provider`, nothing sent, nothing counted', async () => {
    const { h, itemId } = await queuedImage({ chooseBroker: false });
    expect(await h.service.request(itemId, {}, owner)).toMatchObject({ queued: 0, refused: [{ code: 'no-provider', pages: 1 }] });
    // Force a job past the up-front refusal (a stale queue entry): the processor refuses at run time.
    h.pipeline.enqueueTarget('ai.recognize-cloud', { itemId, contentHash: h.rows<{ blob_sha256: string }>('SELECT blob_sha256 FROM attachments')[0]!.blob_sha256, attachmentId: h.rows<{ id: string }>('SELECT id FROM attachments')[0]!.id, page: 0 });
    const [ended] = await h.runJobs();
    expect(ended).toMatchObject({ ended: 'succeeded', summary: 'cloud recognition refused: no-provider' });
    expect(h.provider.calls).toEqual([]);
    expect(h.disclosures()).toEqual([]); // the broker was never reached: the slot refused first
    expect(h.pages()).toBe(0);
  });

  it('no adapter registered, no key, or a task that is off: the slot is unavailable and refuses with no-provider', async () => {
    for (const options of [{ noAdapter: true }, { key: false }, { taskEnabled: false }] as CloudFixtureOptions[]) {
      const { h, itemId } = await queuedImage(options);
      expect(h.framework.cloud.available(), JSON.stringify(options)).toBe(false);
      await expect(h.framework.cloud.recognize(itemId, 'broker', { kind: 'vision-ocr', bytes: pngBytes(), mediaType: 'image/png', language: 'en', page: 0 }, new AbortController().signal)).rejects.toMatchObject({ code: 'no-provider' });
      expect(h.provider.calls).toEqual([]);
      expect(h.pages()).toBe(0);
    }
  });

  it('the task turned off after the job was queued: the job is cancelled by the pipeline and nothing is sent', async () => {
    const { h, itemId } = await queuedImage({});
    expect((await h.service.request(itemId, {}, owner)).queued).toBe(1);
    h.ai.settings.update({ tasks: { 'cloud-recognition': { enabled: false } } }, owner);
    const [ended] = await h.runJobs();
    expect(ended!.summary).toBe('cancelled: task-disabled');
    expect(h.provider.calls).toEqual([]);
    expect(h.pages()).toBe(0);
  });

  it('a vault item: the slot refuses with vault, the request is not-found, nothing is sent', async () => {
    const h = start();
    h.vaultItem('vault-1');
    await expect(h.framework.cloud.recognize('vault-1', 'broker', { kind: 'vision-ocr', bytes: pngBytes(), mediaType: 'image/png', language: 'en', page: 0 }, new AbortController().signal)).rejects.toMatchObject({ code: 'vault' });
    await expect(h.service.request('vault-1', {}, owner)).rejects.toMatchObject({ code: 'not-found' });
    expect(() => h.service.setNeverCloud('vault-1', true, owner)).toThrow(/no such item/i);
    expect(h.provider.calls).toEqual([]);
    expect(h.pages()).toBe(0);
  });

  it('a never-cloud item: refused up front with never-cloud, nothing is sent', async () => {
    const { h, itemId } = await queuedImage({});
    expect(h.service.setNeverCloud(itemId, true, owner)).toEqual({ itemId, neverCloud: true });
    expect(await h.service.request(itemId, {}, owner)).toMatchObject({ queued: 0, neverCloud: true, refused: [{ code: 'never-cloud', pages: 1 }] });
    expect(h.provider.calls).toEqual([]);
    expect(h.auditEvents().some((e) => e.event === 'savesphere.settings-changed' && e.detail['setting'] === 'never-cloud' && e.detail['value'] === true)).toBe(true);
  });

  it('a flag set AFTER a job was queued stops that job at claim time, before the broker', async () => {
    const { h, itemId } = await queuedImage({});
    expect((await h.service.request(itemId, {}, owner)).queued).toBe(1);
    h.service.setNeverCloud(itemId, true, owner);
    const [ended] = await h.runJobs();
    expect(ended).toMatchObject({ ended: 'succeeded', summary: 'cloud recognition skipped: never-cloud' });
    expect(h.provider.calls).toEqual([]);
    expect(h.disclosures()).toEqual([]);
    expect(h.pages()).toBe(0);
  });

  it('the monthly page cap: pages past the cap are refused up front, the rest are queued, and the cap holds at run time', async () => {
    const h = start({ pageCap: 2 });
    const { itemId } = await h.pdf(3);
    const plan = await h.service.request(itemId, {}, owner);
    expect(plan).toMatchObject({ pages: 3, queued: 2, refused: [{ code: 'page-cap', pages: 1 }], pageCap: 2 });
    await h.runJobs();
    expect(h.provider.calls).toHaveLength(2);
    expect(h.pages()).toBe(2);
    // The cap is used up: another request refuses everything, and a stale job past the cap is refused by the slot.
    expect(await h.service.request(itemId, {}, owner)).toMatchObject({ queued: 0, refused: [{ code: 'page-cap', pages: 1 }] });
    h.framework.updateSettings({ cloudMonthlyPageCap: 3 }, owner);
    await h.service.request(itemId, {}, owner);
    h.framework.updateSettings({ cloudMonthlyPageCap: 2 }, owner);
    const [late] = await h.runJobs();
    expect(late!.summary).toBe('cloud recognition refused: page-cap');
    expect(h.provider.calls).toHaveLength(2);
  });

  it('a zero spend cap: the broker refuses, the job ends refused with spend-cap, nothing is sent, the refusal is in the disclosure log and the page is not counted', async () => {
    const { h, itemId } = await queuedImage({ spendCap: 0 });
    expect((await h.service.request(itemId, {}, owner)).queued).toBe(1);
    const [ended] = await h.runJobs();
    expect(ended).toMatchObject({ ended: 'succeeded', summary: 'cloud recognition refused: spend-cap' });
    expect(h.provider.calls).toEqual([]);
    expect(h.disclosures()).toEqual([expect.objectContaining({ task: 'cloud-recognition', outcome: 'refused:spend-cap', bytes: 0 })]);
    expect(h.ledger()).toEqual([]);
    expect(h.pages()).toBe(0);
    expect(h.audit.rows.some((r) => r.event === 'savesphere.ai-spend-cap-exceeded')).toBe(true);
  });

  it('a spend cap below the estimate refuses the call the same way, and raising it lets the same page through on the next request', async () => {
    const { h, itemId } = await queuedImage({ spendCap: 5_000 });
    await h.service.request(itemId, {}, owner);
    expect((await h.runJobs())[0]!.summary).toBe('cloud recognition refused: spend-cap');
    expect(h.provider.calls).toEqual([]);
    expect(h.disclosures().map((d) => d.outcome)).toEqual(['refused:spend-cap']);
    // The status reports the refused page for the owner.
    const refused = h.pipeline.status().kinds.find((k) => k.kind === 'ai.recognize-cloud')!.refused;
    expect(refused).toMatchObject({ count: 1, code: 'spend-cap' });
    // The owner raises the cap and asks again: a new job, which reads the page and supersedes the refusal.
    h.ai.settings.setCap(1_000_000, owner);
    expect((await h.service.request(itemId, {}, owner)).queued).toBe(1);
    expect((await h.runJobs())[0]!.ended).toBe('succeeded');
    expect(h.provider.calls).toHaveLength(1);
    expect(h.pipeline.status().kinds.find((k) => k.kind === 'ai.recognize-cloud')!.refused).toBeNull();
    expect(h.pages()).toBe(1);
  });
});

describe('failures', () => {
  it('an invalid model answer is `invalid-response`, final, with no second call and no repair prompt', async () => {
    const h = start({ script: ['malformed'] });
    const { itemId } = await h.image();
    await h.service.request(itemId, {}, owner);
    const [ended] = await h.runJobs();
    expect(ended).toMatchObject({ ended: 'failed' });
    expect(ended!.summary).toContain('invalid-response');
    expect(h.provider.calls).toHaveLength(1);
    expect(h.pages()).toBe(1); // it WAS sent, so it was counted
    expect(h.cloudPages()).toEqual([]);
    expect(h.disclosures().map((d) => d.outcome)).toEqual(['failed:invalid-response']);
  });

  it('the provider validates the text itself: an oversized answer is invalid-response, never stored', async () => {
    const ai = {
      broker: { vision: async () => ({ result: { text: 'x'.repeat(MAX_PAGE_TEXT_CHARS + 1), usage: { inputTokens: 1, outputTokens: 1, bytes: 1 } }, providerId: 'p', model: 'm', egress: 'cloud', inputTokens: 1, outputTokens: 1, costMicroUsd: 0 }) } as unknown as Broker,
      settings: { get: () => ({ tasks: { 'cloud-recognition': { enabled: true, providerId: 'p' } }, providers: [] }) }, providers: { list: () => [] }, keys: { has: () => true },
    };
    const provider = createBrokerCloudProvider({ ai: ai as never });
    await expect(provider.recognize({ kind: 'vision-ocr', bytes: pngBytes(), mediaType: 'image/png', language: 'en', page: 0 }, new AbortController().signal, { itemId: 'i' })).rejects.toMatchObject({ code: 'invalid-response' });
  });

  it('an image the adapter cannot take (a BMP, over 5 MB) is a final closed failure and is never sent', async () => {
    const h = start();
    const bmp = new Uint8Array(40); bmp[0] = 0x42; bmp[1] = 0x4d; new DataView(bmp.buffer).setUint32(14, 40, true); new DataView(bmp.buffer).setInt32(18, 8, true); new DataView(bmp.buffer).setInt32(22, 8, true);
    const { itemId } = await h.image('scan.png', bmp);
    await h.service.request(itemId, {}, owner);
    const [ended] = await h.runJobs();
    expect(ended).toMatchObject({ ended: 'failed' });
    expect(ended!.summary).toContain('unsupported-slot');
    expect(h.provider.calls).toEqual([]);
    expect(h.pages()).toBe(0);
  });

  it('a PDF page without the rendering component is skipped, not sent', async () => {
    const h = start({ renderer: null });
    const { itemId } = await h.pdf(1);
    await h.service.request(itemId, {}, owner);
    expect((await h.runJobs())[0]!.summary).toBe('cloud recognition skipped: needs-renderer');
    expect(h.provider.calls).toEqual([]);
    expect(h.pages()).toBe(0);
  });
});

describe('the page counter and the dry run', () => {
  it('counts exactly one page per page sent and never a refused one', async () => {
    const h = start({ pageCap: 5 });
    const { itemId } = await h.pdf(2);
    await h.service.request(itemId, {}, owner);
    await h.runJobs();
    expect(h.provider.calls).toHaveLength(2);
    expect(h.pages()).toBe(2);
    expect(h.ledger()).toHaveLength(2);
    h.ai.settings.setCap(0, owner);
    const other = await h.image('b.png', pngBytes(32, 32, 'other'));
    await h.service.request(other.itemId, {}, owner);
    await h.runJobs();
    expect(h.pages()).toBe(2);
    expect(h.provider.calls).toHaveLength(2);
  });

  it('a dry run counts the pages and queues nothing', async () => {
    const h = start({ pageCap: 2 });
    const { itemId } = await h.pdf(3);
    const plan = await h.service.request(itemId, { dryRun: true }, owner);
    expect(plan).toMatchObject({ dryRun: true, pages: 3, queued: 2, refused: [{ code: 'page-cap', pages: 1 }] });
    expect(h.jobs()).toEqual([]);
    expect(h.auditEvents().some((e) => e.event === 'savesphere.recognition-backfill-started')).toBe(false);
    expect(plan.disclosure).toBe(disclosureFor('cloud-recognition', 'cloud'));
  });

  it('a page cap of zero refuses every page up front', async () => {
    const h = start({ pageCap: 0 });
    const { itemId } = await h.image();
    expect(await h.service.request(itemId, {}, owner)).toMatchObject({ queued: 0, refused: [{ code: 'page-cap', pages: 1 }] });
  });
});

describe('what the Hub keeps', () => {
  it('holds no sentinel from the image bytes or the model answer outside the recognized text itself, on success or refusal', async () => {
    const h = start();
    const a = await h.image();
    const b = await h.pdf(1);
    await h.service.request(a.itemId, {}, owner);
    await h.service.request(b.itemId, {}, owner);
    await h.runJobs();
    h.ai.settings.setCap(0, owner);
    const c = await h.image('c.png', pngBytes(16, 16, `${SENTINEL_IMAGE}-c`));
    await h.service.request(c.itemId, {}, owner);
    await h.runJobs();
    expect(h.provider.calls.length).toBeGreaterThan(0);
    const kept = h.everythingKept();
    expect(kept).not.toContain('SENTINEL-');
    expect(kept).not.toContain('sk-ant-');
    // The recognized text is the one place the answer lives: in the passages and the artifact, as for a local engine.
    expect(h.ocrPassages(a.itemId)[0]!.text).toContain(SENTINEL_TEXT);
  });
});

describe('the closed vocabularies stay in step', () => {
  it('the slot refusals, the contract list and the persistence providers agree', () => {
    expect([...CLOUD_REFUSALS]).toEqual([...SAVESPHERE_CLOUD_REFUSALS]);
    expect([...RECOGNITION_CLOUD_PROVIDERS]).toEqual([...SAVESPHERE_RECOGNITION_CLOUD_PROVIDERS]);
    expect(CLOUD_REFUSALS[CLOUD_REFUSALS.length - 1]).toBe('spend-cap');
  });

  it('the slot reports a refusal as a CloudRefusedError with a closed code and no content', async () => {
    const h = start({ noAdapter: true });
    const { itemId } = await h.image();
    const error = await h.framework.cloud.recognize(itemId, 'broker', { kind: 'vision-ocr', bytes: pngBytes(), mediaType: 'image/png', language: 'en', page: 0 }, new AbortController().signal).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CloudRefusedError);
    expect(JSON.stringify(error)).not.toContain('SENTINEL');
  });

  it('the slot checks, in order: provider, vault, kind, the flag, the page cap', async () => {
    const h = start();
    const { itemId } = await h.image();
    expect(h.framework.cloud.check(itemId, 'broker', 'vision-ocr')).toBeNull();
    setNeverCloud(h.fx.db, itemId, true, 't');
    expect(h.framework.cloud.check(itemId, 'broker', 'vision-ocr')).toBe('never-cloud');
    setNeverCloud(h.fx.db, itemId, false, 't');
    expect(h.framework.cloud.check(itemId, 'broker', 'handwriting')).toBeNull();
    expect(h.framework.cloud.check(itemId, 'none', 'vision-ocr')).toBe('no-provider');
  });
});
