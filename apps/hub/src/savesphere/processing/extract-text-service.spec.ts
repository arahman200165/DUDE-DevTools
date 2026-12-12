import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_PRINCIPAL, openAttachmentsFixture, sha256Of } from '../attachments-fixture.js';
import { OWNER } from '../notes-fixture.js';
import { PermanentJobError } from '../../queue/job-error.js';
import type { EnqueueInput } from '../../queue/job-queue.js';
import { DERIVED_ORDINAL_BASE, SNAPSHOT_PASSAGE_KIND } from './derived-passages.js';
import { extractDocumentText } from './document-extract.js';
import type { DocumentExtractor, DocumentOutcome, DocumentRequest } from './document-extractor.js';
import {
  AWAITING_RECOGNITION_KIND, AWAITING_RECOGNITION_PROCESSOR, EXTRACTED_TEXT_MAX_BYTES, EXTRACTED_TEXT_TRUNCATION_MARKER, EXTRACT_TEXT_KIND, EXTRACT_TEXT_MAX_ATTEMPTS, TEXT_EXTRACT_ARTIFACT_KIND,
  TEXT_EXTRACT_PROCESSOR, TEXT_EXTRACT_PROCESSOR_VERSION, clipExtractedText, createExtractTextService, extractTextJob,
} from './extract-text-service.js';
import type { ExtractTextService } from './extract-text-service.js';
import { buildFixturePdf, buildFlateBombPdf } from './pdf-fixtures.js';

type Fixture = ReturnType<typeof openAttachmentsFixture>;
interface Harness { fx: Fixture; service: ExtractTextService; queued: EnqueueInput[]; extracted: DocumentRequest[] }

const open: Fixture[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

async function bytesOf(request: DocumentRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of await request.open()) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** The in-process stand-in for the child-process extractor: the real pdfjs, DOM and converters, without the process (the process is covered by `document-extractor.spec.ts`). */
const inProcess = (seen: DocumentRequest[], override?: (request: DocumentRequest) => DocumentOutcome | undefined): DocumentExtractor => async (request) => {
  seen.push(request);
  const overridden = override?.(request);
  if (overridden !== undefined) return overridden;
  const result = await extractDocumentText({ kind: request.type.kind, bytes: await bytesOf(request), ...(request.type.kind === 'pdf' ? {} : { encoding: request.type.encoding }), ...(request.type.kind === 'code' && request.type.language !== undefined ? { language: request.type.language } : {}) });
  if (!result.ok) return { ok: false, reason: result.reason, retryable: false };
  const { ok: _ok, ...document } = result;
  return { ok: true, document };
};

function start(options: { extract?: DocumentExtractor | 'none'; override?: (request: DocumentRequest) => DocumentOutcome | undefined } = {}): Harness {
  const fx = openAttachmentsFixture();
  open.push(fx);
  const queued: EnqueueInput[] = [];
  const extracted: DocumentRequest[] = [];
  fx.attachments.onOriginalStored((event) => { queued.push(extractTextJob(event.attachmentId)); });
  const extract = options.extract === 'none' ? undefined : options.extract ?? inProcess(extracted, options.override);
  const service = createExtractTextService(fx.ctx, { blobs: fx.blobs, ...(extract === undefined ? {} : { extract }) });
  return { fx, service, queued, extracted };
}

const caller = { actor: OWNER, principal: OWNER_PRINCIPAL };
async function fileOf(h: Harness, bytes: Uint8Array, name: string): Promise<{ itemId: string; attachmentId: string; sha: string }> {
  const uploadId = await h.fx.upload(bytes, { name });
  const { item, attachment } = h.fx.attachments.createFileItem({ file: { uploadId } }, caller.actor, caller.principal);
  return { itemId: item.id, attachmentId: attachment.id, sha: sha256Of(bytes) };
}
const run = (h: Harness, attachmentId: string, attempt = 1) => h.service.run({ attachmentId }, attempt);
interface ArtifactRow { id: string; state: string; error: string | null; source_sha256: string; output_sha256: string | null; output_size: number | null; processor: string; processor_version: string; kind: string; params_hash: string }
const artifacts = (h: Harness, itemId: string): ArtifactRow[] => h.fx.rows<ArtifactRow>('SELECT * FROM derived_artifacts WHERE item_id = ? ORDER BY created_at, rowid', itemId);
const passagesOf = (h: Harness, itemId: string): Array<{ ordinal: number; block_id: string; kind: string; text: string }> =>
  h.fx.rows('SELECT ordinal, block_id, kind, text FROM doc_blocks WHERE item_id = ? AND ordinal >= ? ORDER BY ordinal', itemId, DERIVED_ORDINAL_BASE);
const found = (h: Harness, q: string): string[] => h.fx.search.search({ q }).results.map((r) => r.item.id);
const readBlob = async (h: Harness, hash: string): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of await h.fx.blobs.open(hash)) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
};
const refs = (h: Harness, sha: string): Array<{ owner_kind: string; owner_id: string }> => h.fx.rows('SELECT owner_kind, owner_id FROM blob_refs WHERE blob_sha256 = ?', sha);

const textPdf = (...lines: string[]): Buffer => buildFixturePdf({ pages: [{ text: lines }], title: 'Field notes', flate: true });
const mixedPdf = (): Buffer => buildFixturePdf({ pages: [{ text: ['Harbour inspection', 'The quokka population is stable'] }, { image: true }, { text: ['Appendix B', 'Pelican migration table'] }], title: 'Mixed pages', creationDate: 'D:20240102030405Z' });

describe('queueing from the attachments service', () => {
  it('queues one job per stored original of a FILE item, keyed by the attachment, and nothing for any other attachment', async () => {
    const h = start();
    const { attachmentId } = await fileOf(h, textPdf('hello world'), 'a.pdf');
    expect(h.queued).toEqual([extractTextJob(attachmentId)]);
    expect(extractTextJob(attachmentId)).toEqual({ kind: EXTRACT_TEXT_KIND, payload: { attachmentId }, idempotencyKey: `${EXTRACT_TEXT_KIND}:${attachmentId}`, priority: 0, maxAttempts: EXTRACT_TEXT_MAX_ATTEMPTS });
    const note = h.fx.items.create({ type: 'note', title: 'N' }, OWNER);
    await h.fx.attachments.add(note.id, { uploadId: await h.fx.upload(textPdf('other'), { name: 'b.pdf' }) }, OWNER, OWNER_PRINCIPAL);
    expect(h.queued).toHaveLength(1);
  });

  it('queues again for a new version of the file, and for a stored blob adopted as the original', async () => {
    const h = start();
    const first = await fileOf(h, textPdf('version one'), 'a.pdf');
    const second = h.fx.attachments.addOriginalVersion(first.itemId, { uploadId: await h.fx.upload(textPdf('version two'), { name: 'a.pdf' }) }, OWNER, OWNER_PRINCIPAL);
    expect(h.queued.map((job) => job.payload)).toEqual([{ attachmentId: first.attachmentId }, { attachmentId: second.id }]);
    const stored = await h.fx.blobs.put(Buffer.from('# stored\n'));
    const adopted = h.fx.attachments.addStoredBlob(first.itemId, { sha256: stored.sha256, size: stored.size, created: stored.created, name: 'c.md', mediaType: 'text/markdown', role: 'original', replaceOriginal: true }, OWNER);
    expect(h.queued.at(-1)?.payload).toEqual({ attachmentId: adopted.id });
  });

  it('never fails the storing when a listener throws', async () => {
    const h = start();
    h.fx.attachments.onOriginalStored(() => { throw new Error('queue down'); });
    const { itemId } = await fileOf(h, textPdf('still saved'), 'a.pdf');
    expect(h.fx.attachments.list(itemId)).toHaveLength(1);
  });

  it('queues nothing when the storing is rolled back', async () => {
    const h = start();
    expect(() => h.fx.attachments.createFileItem({ file: { uploadId: 'does-not-exist' } }, OWNER, OWNER_PRINCIPAL)).toThrow();
    expect(h.queued).toEqual([]);
  });
});

describe('a PDF with a text layer', () => {
  it('becomes a derived artifact with provenance, a stored text blob and searchable passages', async () => {
    const h = start();
    const { itemId, attachmentId, sha } = await fileOf(h, textPdf('The pelican nested near the harbour', 'Quokka counts rose'), 'notes.pdf');
    const outcome = await run(h, attachmentId);
    expect(outcome.data).toMatchObject({ state: 'done', type: 'pdf', pages: 1, awaitingPages: 0, truncated: false });
    const rows = artifacts(h, itemId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: TEXT_EXTRACT_ARTIFACT_KIND, processor: TEXT_EXTRACT_PROCESSOR, processor_version: TEXT_EXTRACT_PROCESSOR_VERSION, state: 'ok', error: null, source_sha256: sha });
    expect(rows[0]!.params_hash).toMatch(/^[0-9a-f]{16}$/);
    const file = await readBlob(h, rows[0]!.output_sha256!);
    expect(file.startsWith('---\n')).toBe(true);
    for (const line of ['processor: "text-extract"', 'processorVersion: "1"', `sourceAttachment: "${attachmentId}"`, `sourceSha256: "${sha}"`, 'type: "pdf"', 'pageCount: 1', 'pageFlags: ["text"]', 'title: "Field notes"']) expect(file).toContain(line);
    expect(file).toContain('The pelican nested near the harbour');
    expect(refs(h, rows[0]!.output_sha256!)).toEqual([{ owner_kind: 'derived-artifact', owner_id: rows[0]!.id }]);
    const passages = passagesOf(h, itemId);
    expect(passages.length).toBeGreaterThan(0);
    expect(passages.every((p) => p.kind === SNAPSHOT_PASSAGE_KIND && p.block_id === rows[0]!.id)).toBe(true);
    expect(found(h, 'pelican')).toEqual([itemId]);
    expect(found(h, 'quokka')).toEqual([itemId]);
    expect(found(h, 'zebra')).toEqual([]);
    expect(h.fx.items.get(itemId)).not.toHaveProperty('awaitingTextRecognition');
  }, 60_000);

  it('is idempotent on (item, source hash, processor, version): a second run does nothing', async () => {
    const h = start();
    const { itemId, attachmentId } = await fileOf(h, textPdf('idempotent words here'), 'a.pdf');
    await run(h, attachmentId);
    const before = { rows: artifacts(h, itemId), passages: passagesOf(h, itemId) };
    const again = await run(h, attachmentId);
    expect(again.data).toMatchObject({ state: 'unchanged' });
    expect(h.extracted).toHaveLength(1);
    expect(artifacts(h, itemId)).toEqual(before.rows);
    expect(passagesOf(h, itemId)).toEqual(before.passages);
  }, 60_000);

  it('records the pages with no text layer, flags the item, and still indexes the pages that have text', async () => {
    const h = start();
    const { itemId, attachmentId } = await fileOf(h, mixedPdf(), 'samsung.pdf');
    const outcome = await run(h, attachmentId);
    expect(outcome.data).toMatchObject({ state: 'done', pages: 3, awaitingPages: 1 });
    const rows = artifacts(h, itemId);
    expect(rows.map((r) => [r.kind, r.processor, r.state, r.output_sha256 === null])).toEqual([
      [TEXT_EXTRACT_ARTIFACT_KIND, TEXT_EXTRACT_PROCESSOR, 'ok', false],
      [AWAITING_RECOGNITION_KIND, AWAITING_RECOGNITION_PROCESSOR, 'ok', true],
    ]);
    expect(await readBlob(h, rows[0]!.output_sha256!)).toContain('pageFlags: ["text", "awaiting-text-recognition", "text"]');
    expect(found(h, 'pelican')).toEqual([itemId]);
    expect(h.fx.items.get(itemId)).toMatchObject({ awaitingTextRecognition: true });
    expect(h.fx.items.list({}).items.find((i) => i.id === itemId)).toMatchObject({ awaitingTextRecognition: true });
  }, 60_000);

  it('an image-only PDF (a scan, handwritten ink) has an artifact with no passages, the flag, and nothing to search', async () => {
    const h = start();
    const { itemId, attachmentId } = await fileOf(h, buildFixturePdf({ pages: [{ image: true }, { image: true }] }), 'ink.pdf');
    expect((await run(h, attachmentId)).data).toMatchObject({ state: 'done', passages: 0, awaitingPages: 2 });
    expect(passagesOf(h, itemId)).toEqual([]);
    expect(h.fx.items.get(itemId)).toMatchObject({ awaitingTextRecognition: true });
  }, 60_000);

  it('replaces the text, passages, blob reference and flag when the file gets a new version, and keeps the earlier text if the new one cannot be read', async () => {
    const h = start();
    const first = await fileOf(h, mixedPdf(), 'a.pdf');
    await run(h, first.attachmentId);
    const firstText = artifacts(h, first.itemId)[0]!.output_sha256!;
    const second = h.fx.attachments.addOriginalVersion(first.itemId, { uploadId: await h.fx.upload(textPdf('walrus colony survey'), { name: 'a.pdf' }) }, OWNER, OWNER_PRINCIPAL);
    await run(h, second.id);
    const rows = artifacts(h, first.itemId);
    expect(rows.map((r) => r.kind)).toEqual([TEXT_EXTRACT_ARTIFACT_KIND]);
    expect(rows[0]!.source_sha256).toBe(second.sha256);
    expect(found(h, 'walrus')).toEqual([first.itemId]);
    expect(found(h, 'pelican')).toEqual([]);
    expect(refs(h, firstText)).toEqual([]);
    expect(h.fx.items.get(first.itemId)).not.toHaveProperty('awaitingTextRecognition');
    // A third version the extractor refuses: the earlier text stays, and the failure is recorded for the new source only.
    const third = h.fx.attachments.addOriginalVersion(first.itemId, { uploadId: await h.fx.upload(buildFlateBombPdf(1024 * 1024), { name: 'a.pdf' }) }, OWNER, OWNER_PRINCIPAL);
    const refusing = createExtractTextService(h.fx.ctx, { blobs: h.fx.blobs, extract: async () => ({ ok: false, reason: 'too-complex', retryable: false }) });
    expect((await refusing.run({ attachmentId: third.id }, 1)).data).toMatchObject({ state: 'failed', code: 'too-complex' });
    expect(artifacts(h, first.itemId).map((r) => [r.state, r.error, r.source_sha256 === third.sha256])).toEqual([['ok', null, false], ['failed', 'too-complex', true]]);
    expect(found(h, 'walrus')).toEqual([first.itemId]);
  }, 90_000);
});

describe('the other types and the refusals', () => {
  it('extracts HTML, an email, Markdown, plain text and code, and finds each by its text', async () => {
    const h = start();
    const filler = `<p>${'The tern colony was the subject of a long and careful report, with commas, and clauses, and more words about the colony. '.repeat(6)}</p>`;
    const html = await fileOf(h, Buffer.from(`<!doctype html><html><head><title>Terns</title></head><body><article>${filler}${filler}</article></body></html>`), 'saved.html');
    const eml = await fileOf(h, Buffer.from(['From: Ada <ada@example.com>', 'To: bob@example.com', 'Subject: Heron sightings', 'Date: Mon, 01 Jan 2024 10:00:00 +0000', 'Message-ID: <h@example.com>', 'MIME-Version: 1.0', 'Content-Type: text/plain', '', 'A single heron stood on the pier.', ''].join('\r\n')), 'heron.eml');
    const markdown = await fileOf(h, Buffer.from('# Lighthouse log\n\nThe lamp was lit at dusk.\n'), 'log.md');
    const plain = await fileOf(h, Buffer.from('Grocery list: oranges, kumquats and tangerines.\n'), 'list.txt');
    const code = await fileOf(h, Buffer.from('export function fetchCormorants(): string[] { return []; }\n'), 'birds.ts');
    for (const file of [html, eml, markdown, plain, code]) expect((await run(h, file.attachmentId)).data).toMatchObject({ state: 'done' });
    expect(found(h, 'colony')).toEqual([html.itemId]);
    expect(found(h, 'heron')).toEqual([eml.itemId]);
    expect(found(h, 'lamp')).toEqual([markdown.itemId]);
    expect(found(h, 'kumquats')).toEqual([plain.itemId]);
    expect(found(h, 'fetchCormorants')).toEqual([code.itemId]);
    const kinds = h.fx.rows<{ item_id: string; output_sha256: string }>('SELECT item_id, output_sha256 FROM derived_artifacts WHERE kind = ?', TEXT_EXTRACT_ARTIFACT_KIND);
    const typeOf = async (itemId: string): Promise<string> => /type: "(\w+)"/.exec(await readBlob(h, kinds.find((k) => k.item_id === itemId)!.output_sha256))![1]!;
    expect([await typeOf(html.itemId), await typeOf(eml.itemId), await typeOf(markdown.itemId), await typeOf(plain.itemId), await typeOf(code.itemId)]).toEqual(['html', 'eml', 'markdown', 'text', 'code']);
    expect(await readBlob(h, kinds.find((k) => k.item_id === code.itemId)!.output_sha256)).toContain('language: "ts"');
  }, 120_000);

  it('skips images, audio, video, ZIP and binary files by their bytes: only an image the OCR engine reads gets the awaiting marker (Milestone 986), the rest record nothing', async () => {
    const h = start();
    const png = await fileOf(h, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]), 'photo.pdf');
    const zip = await fileOf(h, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40, 1)]), 'report.docx');
    const bin = await fileOf(h, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(40, 1)]), 'tool.txt');
    const video = await fileOf(h, Buffer.concat([Buffer.from('\0\0\0\x20ftypisom', 'latin1'), Buffer.alloc(40, 1)]), 'clip.pdf');
    const results = await Promise.all([png, zip, bin, video].map((f) => run(h, f.attachmentId)));
    expect(results.map((r) => r.data)).toEqual([
      { state: 'skipped', code: 'image' }, { state: 'skipped', code: 'zip' }, { state: 'skipped', code: 'binary' }, { state: 'skipped', code: 'video' },
    ]);
    expect(h.extracted).toHaveLength(0);
    for (const file of [zip, bin, video]) expect(artifacts(h, file.itemId)).toEqual([]);
    expect(artifacts(h, png.itemId)).toMatchObject([{ kind: 'awaiting-text-recognition', state: 'ok', output_sha256: null }]);
    expect(h.fx.items.get(png.itemId)).toMatchObject({ awaitingTextRecognition: true });
  });

  it('records a refused file (a bomb, a truncated PDF, too many pages) as a failed artifact with a closed code, and does not retry it', async () => {
    const bombBytes = buildFlateBombPdf(2 * 1024 * 1024);
    const h = start({ override: (request) => (request.size === bombBytes.length ? { ok: false, reason: 'too-complex', retryable: false } : undefined) });
    const bomb = await fileOf(h, bombBytes, 'bomb.pdf');
    const whole = buildFixturePdf({ pages: [{ text: ['hello there'] }] });
    const truncated = await fileOf(h, whole.subarray(0, Math.floor(whole.length / 2)), 'cut.pdf');
    expect((await run(h, bomb.attachmentId)).data).toMatchObject({ state: 'failed', code: 'too-complex' });
    expect((await run(h, truncated.attachmentId)).data).toMatchObject({ state: 'failed', code: 'malformed' });
    expect(artifacts(h, bomb.itemId)).toMatchObject([{ state: 'failed', error: 'too-complex', output_sha256: null, kind: TEXT_EXTRACT_ARTIFACT_KIND }]);
    expect(passagesOf(h, bomb.itemId)).toEqual([]);
    expect((await run(h, bomb.attachmentId)).data).toMatchObject({ state: 'unchanged' });
    expect(h.extracted).toHaveLength(2);
  }, 60_000);

  it('retries a failure of the process (a crash) until the last attempt, then records it', async () => {
    const h = start({ override: () => ({ ok: false, reason: 'crashed', retryable: true }) });
    const { itemId, attachmentId } = await fileOf(h, textPdf('retry me'), 'a.pdf');
    await expect(run(h, attachmentId, 1)).rejects.toThrow(/retried/);
    expect(artifacts(h, itemId)).toEqual([]);
    expect((await run(h, attachmentId, EXTRACT_TEXT_MAX_ATTEMPTS)).data).toMatchObject({ state: 'failed', code: 'crashed' });
    expect(artifacts(h, itemId)[0]).toMatchObject({ state: 'failed', error: 'crashed' });
  }, 60_000);

  it('answers gone for a missing, trashed or purged file, skipped without an extractor, and refuses a bad payload', async () => {
    const h = start();
    const { itemId, attachmentId } = await fileOf(h, textPdf('soon gone'), 'a.pdf');
    h.fx.items.trash(itemId, OWNER);
    expect((await run(h, attachmentId)).data).toMatchObject({ state: 'gone' });
    expect((await run(h, 'no-such-attachment')).data).toMatchObject({ state: 'gone' });
    const bare = start({ extract: 'none' });
    const other = await fileOf(bare, textPdf('x y z'), 'b.pdf');
    expect((await run(bare, other.attachmentId)).data).toMatchObject({ state: 'skipped', code: 'unavailable' });
    for (const bad of [null, [], {}, { attachmentId: 5 }, { attachmentId: '' }, { attachmentId: 'x'.repeat(65) }]) await expect(h.service.run(bad, 1)).rejects.toBeInstanceOf(PermanentJobError);
  }, 60_000);

  it('does not write a result for a file removed while it was read', async () => {
    const h = start({ override: () => undefined });
    const { itemId, attachmentId } = await fileOf(h, textPdf('vanishing act'), 'a.pdf');
    const racing = createExtractTextService(h.fx.ctx, {
      blobs: h.fx.blobs,
      extract: async (request) => {
        h.fx.db.prepare('DELETE FROM items WHERE id = ?').run(itemId);
        return inProcess([])(request);
      },
    });
    expect((await racing.run({ attachmentId }, 1)).data).toMatchObject({ state: 'gone' });
    expect(h.fx.rows('SELECT 1 FROM derived_artifacts')).toEqual([]);
  }, 60_000);

  it('cuts text over the ceiling at a block boundary with a visible marker and says so', () => {
    const block = 'word '.repeat(100).trim();
    const text = Array.from({ length: 200 }, () => block).join('\n\n');
    const [small, smallCut] = clipExtractedText(text, 10_000);
    expect(smallCut).toBe(true);
    expect(Buffer.byteLength(small, 'utf8')).toBeLessThanOrEqual(10_000 + EXTRACTED_TEXT_TRUNCATION_MARKER.length + 4);
    expect(small).toContain(EXTRACTED_TEXT_TRUNCATION_MARKER);
    expect(clipExtractedText('short', EXTRACTED_TEXT_MAX_BYTES)).toEqual(['short', false]);
  });
});
