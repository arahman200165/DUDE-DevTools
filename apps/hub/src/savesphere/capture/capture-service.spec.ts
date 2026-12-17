import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { CAPTURE_CHANNELS, CAPTURE_TEXT_MAX_BYTES, deriveCaptureKey } from '@dude-devtools/savesphere';
import type { CaptureEnvelope } from '@dude-devtools/savesphere';
import { noteStateToMarkdown } from '@dude-devtools/savesphere-doc';
import { OTHER_PRINCIPAL, OWNER_PRINCIPAL, sha256Of } from '../attachments-fixture.js';
import { SaveSphereError } from '../context.js';
import { OWNER } from '../notes-fixture.js';
import { buildCaptureBody, titleFromText } from './capture-body.js';
import { nextKey, openCaptureFixture } from './capture-fixture.js';
import type { CaptureFixture } from './capture-fixture.js';

const open: CaptureFixture[] = [];
const start = (options: Parameters<typeof openCaptureFixture>[0] = {}): CaptureFixture => {
  const fx = openCaptureFixture(options);
  open.push(fx);
  return fx;
};
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

const caller = { actor: OWNER, principal: OWNER_PRINCIPAL };
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const envelope = (extra: Partial<CaptureEnvelope> = {}): CaptureEnvelope => ({ idempotencyKey: nextKey(), channel: 'quick', ...extra });
const refusal = (run: () => unknown): SaveSphereError => {
  try { run(); } catch (error) { if (error instanceof SaveSphereError) return error; throw error; }
  throw new Error('expected a refusal');
};
const markdownOf = (fx: CaptureFixture, itemId: string): string => noteStateToMarkdown(fx.docs.getState(itemId).state);
interface ItemRow {
  id: string; type: string; title: string; revision: number; inbox_at: string | null; inbox_reason: string | null; snoozed_until: string | null; source_meta: string | null;
  updated_at: string; trashed_at: string | null; created_by_device: string | null;
}
const itemRow = (fx: CaptureFixture, id: string): ItemRow => fx.rows<ItemRow>(
  'SELECT id, type, title, revision, inbox_at, inbox_reason, snoozed_until, source_meta, updated_at, trashed_at, created_by_device FROM items WHERE id = ?', id,
)[0]!;

/** Row counts of every table a capture can touch, so "no new rows" and "no partial rows" are one equality. */
const TABLES = ['items', 'bookmarks', 'attachments', 'capture_receipts', 'capture_events', 'change_feed', 'doc_state', 'doc_updates', 'doc_blocks', 'audit_outbox', 'blob_refs', 'links'] as const;
const snapshot = (fx: CaptureFixture): Record<string, number> => Object.fromEntries(TABLES.map((table) => [table, fx.count(table)]));
const withoutAudit = (counts: Record<string, number>, audit: number | undefined): Record<string, number> => ({ ...counts, audit_outbox: audit as number });

describe('capture: a text note', () => {
  it('creates a note in the inbox with its body, source, event, receipt, feed rows and one audit row, in one transaction', () => {
    const fx = start();
    const key = nextKey();
    const text = '# Meeting notes\n\nFirst line\nsecond line\n\n- one\n- two';
    const outcome = fx.capture.capture({
      idempotencyKey: key, channel: 'share-pwa', text, clientAt: '2026-10-30T23:59:00Z',
      source: { deviceId: 'device-a', account: 'me@example.test', url: 'https://example.test/page', sourceId: 'src-1' },
    }, caller);

    expect(outcome.replay).toBe(false);
    expect(outcome.result).toEqual({ itemId: expect.any(String), key, channel: 'share-pwa', outcome: 'created', duplicate: false });
    const id = outcome.result.itemId;

    const row = itemRow(fx, id);
    expect(row).toMatchObject({ type: 'note', title: 'Meeting notes', revision: 1, inbox_at: new Date(fx.now()).toISOString(), inbox_reason: 'capture', snoozed_until: null, trashed_at: null });
    expect(JSON.parse(row.source_meta!)).toEqual({
      channel: 'share-pwa', deviceId: 'device-a', account: 'me@example.test', sourceUrl: 'https://example.test/page', sourceId: 'src-1', clientAt: '2026-10-30T23:59:00.000Z',
    });

    // the body: Markdown read, every line break kept
    const md = markdownOf(fx, id);
    expect(md).toContain('# Meeting notes');
    expect(md).toMatch(/First line\\\n\s*second line/);
    expect(md).toContain('- one');
    // passages and search were derived in the same transaction
    expect(fx.rows<{ text: string }>('SELECT text FROM doc_blocks WHERE item_id = ? ORDER BY ordinal', id).map((r) => r.text)).toEqual(expect.arrayContaining(['Meeting notes', 'one', 'two']));
    expect(fx.count('doc_updates', 'item_id = ?', id)).toBeGreaterThanOrEqual(1);
    expect(fx.rows<{ origin: string; device_id: string | null }>('SELECT origin, device_id FROM doc_updates WHERE item_id = ?', id).every((r) => r.origin === 'restore' && r.device_id === null)).toBe(true);

    // event and receipt
    expect(fx.rows('SELECT item_id, key, kind, channel, source, device_id, client_at FROM capture_events')).toEqual([
      { item_id: id, key, kind: 'captured', channel: 'share-pwa', source: 'https://example.test/page', device_id: 'device-a', client_at: '2026-10-30T23:59:00.000Z' },
    ]);
    expect(fx.rows('SELECT key, item_id, channel, outcome FROM capture_receipts')).toEqual([{ key, item_id: id, channel: 'share-pwa', outcome: 'created' }]);

    // feed: the item row at revision 1, then the doc row
    const lastSeq = fx.rows<{ last_seq: number }>('SELECT last_seq FROM doc_state WHERE item_id = ?', id)[0]!.last_seq;
    expect(fx.rows<{ entity_kind: string; op: string; revision: number }>('SELECT entity_kind, op, revision FROM change_feed WHERE entity_id = ? ORDER BY seq', id)
      .map((r) => `${r.entity_kind}:${r.op}:${r.revision}`)).toEqual(['item:upsert:1', `doc:upsert:${lastSeq}`]);

    // audit: identifiers and counts only
    const audit = fx.outbox().filter((r) => r.event.startsWith('savesphere.capture'));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.event).toBe('savesphere.capture-received');
    expect(JSON.parse(audit[0]!.payload_json)).toEqual({ itemId: id, channel: 'share-pwa', type: 'note', files: 0, textBytes: Buffer.byteLength(text) });
    for (const secret of ['Meeting', 'example.test', 'device-a', key]) expect(audit[0]!.payload_json).not.toContain(secret);
  });

  it('puts the owner remark first, as a quote, and takes the title from the first line of text or the remark', () => {
    const fx = start();
    const a = fx.capture.capture(envelope({ text: 'Body text', remark: 'my own words' }), caller).result.itemId;
    expect(markdownOf(fx, a)).toMatch(/^> my own words/);
    expect(markdownOf(fx, a)).toContain('Body text');
    expect(itemRow(fx, a).title).toBe('Body text');
    const b = fx.capture.capture(envelope({ text: '  \n> - [ ] **Bold** task\nmore', title: '   ' }), caller).result.itemId;
    expect(itemRow(fx, b).title).toBe('Bold task');
    const c = fx.capture.capture(envelope({ text: 'x'.repeat(500) }), caller).result.itemId;
    expect(itemRow(fx, c).title.length).toBeLessThanOrEqual(80);
    const d = fx.capture.capture(envelope({ text: 'a', title: 'Given title' }), caller).result.itemId;
    expect(itemRow(fx, d).title).toBe('Given title');
    expect(titleFromText(undefined)).toBe('');
    expect(titleFromText('\n \n')).toBe('');
  });

  it('records a device actor on the item and the feed, and an ingest caller as the system actor', () => {
    const fx = start();
    const byDevice = fx.capture.capture(envelope({ text: 'from a device' }), { actor: { kind: 'device', id: 'device-a' }, principal: { kind: 'device', id: 'device-a' } }).result.itemId;
    expect(itemRow(fx, byDevice).created_by_device).toBe('device-a');
    expect(fx.rows("SELECT device_id FROM change_feed WHERE entity_kind = 'item' AND entity_id = ?", byDevice)).toEqual([{ device_id: 'device-a' }]);
    expect(fx.rows('SELECT device_id FROM capture_events WHERE item_id = ?', byDevice)).toEqual([{ device_id: 'device-a' }]);
    const byIngest = fx.capture.capture(envelope({ channel: 'ingest', text: 'from a token' }), { actor: { kind: 'system', id: 'token-1' }, principal: { kind: 'ingest', id: 'token-1' } }).result.itemId;
    expect(itemRow(fx, byIngest).created_by_device).toBeNull();
    const audit = fx.outbox().filter((r) => r.event === 'savesphere.capture-received');
    expect(audit.map((r) => `${r.actor_kind}:${r.actor_id}`)).toEqual(['device:device-a', 'system:token-1']);
  });

  it('reads captured text as untrusted: no block id from a suffix, no front matter split, raw HTML and unsafe links stay inert text', () => {
    const fx = start();
    const text = '---\ntitle: kept as text\n---\n\nA paragraph ^chosen\n\n<script>alert(1)</script> [js](javascript:alert(1)) [ok](https://ok.test)';
    const id = fx.capture.capture(envelope({ text }), caller).result.itemId;
    const md = markdownOf(fx, id);
    expect(md).toContain('title: kept as text');
    expect(fx.rows<{ block_id: string }>('SELECT block_id FROM doc_blocks WHERE item_id = ?', id).map((r) => r.block_id)).not.toContain('chosen');
    expect(md).toContain('\\<script\\>alert(1)\\</script\\>');
    expect(md).not.toMatch(/(?<!\\)\]\(javascript:/); // the bracket stays escaped: not a link
    expect(md).toContain('[ok](https://ok.test)');
  });

  it('accepts text at exactly 256 KiB of UTF-8 bytes and refuses one byte more, counting bytes and not characters', () => {
    const fx = start();
    expect(fx.capture.capture(envelope({ text: 'a'.repeat(CAPTURE_TEXT_MAX_BYTES) }), caller).result.outcome).toBe('created');
    // 131,073 two-byte characters pass the schema's 262,144-character limit but are 262,146 bytes
    const before = snapshot(fx);
    const over = 'é'.repeat(CAPTURE_TEXT_MAX_BYTES / 2 + 1);
    expect(over.length).toBeLessThan(CAPTURE_TEXT_MAX_BYTES);
    const error = refusal(() => fx.capture.capture(envelope({ text: over }), caller));
    expect(error.code).toBe('limit-exceeded');
    expect(error.message).not.toContain('é');
    expect(fx.count('items')).toBe(before['items']);
    expect(fx.capture.capture(envelope({ text: 'é'.repeat(CAPTURE_TEXT_MAX_BYTES / 2) }), caller).result.outcome).toBe('created');
    expect(refusal(() => fx.capture.capture(envelope({ text: '😀'.repeat(CAPTURE_TEXT_MAX_BYTES / 4 + 1) }), caller)).code).toBe('limit-exceeded');
  });

  it('builds a plain-text body when the Markdown build would pass the state limit, and refuses only when even that does not fit', () => {
    const dense = Array.from({ length: 500 }, (_, i) => `**w${i}**`).join(' ');
    const markdown = buildCaptureBody({ text: dense }, undefined, 10 * 1024 * 1024);
    expect(markdown?.mode).toBe('markdown');
    // each build draws a random Yjs clientID, so two builds differ by a few hundred bytes: set the limit at half the measured Markdown size, not at stateBytes - 1 of another build
    const plain = buildCaptureBody({ text: dense }, undefined, Math.floor(markdown!.stateBytes / 2));
    expect(plain?.mode).toBe('plain');
    expect(plain!.stateBytes).toBeLessThan(markdown!.stateBytes);
    expect(refusal(() => buildCaptureBody({ text: dense }, undefined, 100)).code).toBe('limit-exceeded');
    expect(buildCaptureBody({}, undefined)).toBeNull();
    expect(buildCaptureBody({ text: '  ' }, undefined)).toBeNull();
  });
});

describe('capture: a link', () => {
  it('creates a bookmark with its row (normalized URL, fetch pending) and the text as its body', () => {
    const fx = start();
    const outcome = fx.capture.capture(envelope({ channel: 'bookmarklet', url: 'HTTPS://Example.com:443/Post?utm_source=x&id=7#frag', text: 'why I saved it', title: 'A post' }), caller);
    const id = outcome.result.itemId;
    expect(itemRow(fx, id)).toMatchObject({ type: 'bookmark', title: 'A post', inbox_reason: 'capture' });
    expect(fx.rows('SELECT item_id, url, normalized_url, final_url, fetch_state, fetched_at, archive_state, icon_sha256 FROM bookmarks')).toEqual([
      { item_id: id, url: 'HTTPS://Example.com:443/Post?utm_source=x&id=7#frag', normalized_url: 'https://example.com/Post?id=7', final_url: null, fetch_state: 'pending', fetched_at: null, archive_state: 'none', icon_sha256: null },
    ]);
    expect(markdownOf(fx, id)).toContain('why I saved it');
    expect(fx.outbox().find((r) => r.event === 'savesphere.capture-received')!.payload_json).not.toContain('example.com');
  });

  it('titles a bookmark by its host when the capture has no title, and treats a text that is only a URL as the link (no body)', () => {
    const fx = start();
    const fromField = fx.capture.capture(envelope({ url: 'https://Sub.Example.org/a' }), caller).result.itemId;
    expect(itemRow(fx, fromField).title).toBe('sub.example.org');
    const fromText = fx.capture.capture(envelope({ text: '  https://news.example.net/story?utm_campaign=z\n' }), caller).result.itemId;
    expect(itemRow(fx, fromText)).toMatchObject({ type: 'bookmark', title: 'news.example.net' });
    expect(fx.rows('SELECT normalized_url FROM bookmarks WHERE item_id = ?', fromText)).toEqual([{ normalized_url: 'https://news.example.net/story' }]);
    expect(fx.rows('SELECT 1 FROM doc_blocks WHERE item_id = ?', fromText)).toEqual([]);
    // a url field whose text repeats it carries no body either
    const repeated = fx.capture.capture(envelope({ url: 'https://repeat.example.net/x', text: 'https://repeat.example.net/x' }), caller).result.itemId;
    expect(fx.rows('SELECT 1 FROM doc_blocks WHERE item_id = ?', repeated)).toEqual([]);
    // a URL inside longer text is just text
    const inText = fx.capture.capture(envelope({ text: 'read https://inline.example.net/x later' }), caller).result.itemId;
    expect(itemRow(fx, inText).type).toBe('note');
  });

  it('refuses a link that is not http(s), too long or not a URL', () => {
    const fx = start();
    for (const url of ['javascript:alert(1)', 'ftp://example.com/a', 'file:///etc/passwd', 'not a url', 'https://', 'a'.repeat(9000)]) {
      expect(refusal(() => fx.capture.capture(envelope({ url }), caller)).code, url.slice(0, 30)).toBe('invalid');
    }
    expect(fx.count('items')).toBe(0);
  });
});

describe('capture: files', () => {
  it('makes a file item from one completed upload: its original, the blob reference swapped, the name as the title', async () => {
    const fx = start();
    const payload = bytes('%PDF-1.7 fake pdf');
    const sha = sha256Of(payload);
    const uploadId = await fx.upload(payload, { name: 'report.pdf', mime: 'application/pdf' });
    const outcome = fx.capture.capture(envelope({ channel: 'drop', files: [uploadId] }), caller);
    const id = outcome.result.itemId;
    expect(itemRow(fx, id)).toMatchObject({ type: 'file', title: 'report.pdf', inbox_reason: 'capture' });
    expect(fx.attachments.list(id)).toMatchObject([{ name: 'report.pdf', mediaType: 'application/pdf', size: payload.byteLength, sha256: sha, role: 'original' }]);
    expect(fx.rows('SELECT owner_kind FROM blob_refs WHERE blob_sha256 = ?', sha)).toEqual([{ owner_kind: 'attachment' }]);
    expect(fx.count('doc_state', 'item_id = ?', id)).toBe(0); // a file item has no body
    const audit = fx.outbox().filter((r) => r.event.startsWith('savesphere.capture'));
    expect(JSON.parse(audit[0]!.payload_json)).toMatchObject({ type: 'file', files: 1, textBytes: 0 });
    expect(audit[0]!.payload_json).not.toContain('report.pdf');
  });

  it('makes a note with attachments from text and files, and from several files, titled from the text or the first file', async () => {
    const fx = start();
    const one = await fx.upload(bytes('image-one'), { name: 'one.png', mime: 'image/png' });
    const withText = fx.capture.capture(envelope({ channel: 'share-android', text: 'Look at this', files: [one] }), caller).result.itemId;
    expect(itemRow(fx, withText)).toMatchObject({ type: 'note', title: 'Look at this' });
    expect(fx.attachments.list(withText).map((a) => `${a.name}:${a.role}`)).toEqual(['one.png:attachment']);
    expect(markdownOf(fx, withText)).toContain('Look at this');

    const three = await fx.upload(bytes('image-three'), { name: 'three.png' });
    const four = await fx.upload(bytes('image-four'), { name: 'four.png' });
    const many = fx.capture.capture(envelope({ channel: 'share-android', files: [three, four] }), caller).result.itemId;
    expect(itemRow(fx, many)).toMatchObject({ type: 'note', title: 'three.png and 1 more' });
    expect(fx.attachments.list(many).map((a) => a.name)).toEqual(['three.png', 'four.png']);
    expect(fx.count('doc_state', 'item_id = ?', many)).toBe(1); // the empty body exists, so the note opens
    expect(fx.count('doc_updates', 'item_id = ?', many)).toBe(0);
  });

  it('makes a bookmark with attachments when the capture has a link and files', async () => {
    const fx = start();
    const shot = await fx.upload(bytes('screenshot'), { name: 'shot.png', mime: 'image/png' });
    const id = fx.capture.capture(envelope({ url: 'https://shots.example.net/p', files: [shot] }), caller).result.itemId;
    expect(itemRow(fx, id).type).toBe('bookmark');
    expect(fx.attachments.list(id).map((a) => a.role)).toEqual(['attachment']);
  });

  it('answers another principal\'s upload as not found, an unfinished one as not complete, an unknown one as not found and bad file lists as invalid, each leaving nothing but its audit row', async () => {
    const fx = start();
    const theirs = await fx.upload(bytes('theirs'), { name: 't.txt', principal: OTHER_PRINCIPAL });
    const unfinished = await fx.upload(bytes('unfinished'), { name: 'u.txt', complete: false });
    const before = snapshot(fx);
    expect(refusal(() => fx.capture.capture(envelope({ files: [theirs] }), caller)).code).toBe('not-found');
    expect(refusal(() => fx.capture.capture(envelope({ files: [unfinished] }), caller)).code).toBe('upload-not-complete');
    expect(refusal(() => fx.capture.capture(envelope({ files: ['does-not-exist'] }), caller)).code).toBe('not-found');
    expect(refusal(() => fx.capture.capture(envelope({ files: Array.from({ length: 51 }, (_, i) => `u${i}`) }), caller)).code).toBe('invalid');
    expect(refusal(() => fx.capture.capture(envelope({ files: [theirs, theirs] }), caller)).code).toBe('invalid');
    expect(withoutAudit(snapshot(fx), before['audit_outbox'])).toEqual(before);
    expect(snapshot(fx)['audit_outbox']).toBe(before['audit_outbox']! + 5);
  });
});

describe('capture: an upload that is over (Milestone 904)', () => {
  it('answers an expired, aborted or failed upload as not found (clients send the file again), never as "not finished", and leaves nothing behind', async () => {
    const fx = start();
    const before = snapshot(fx);
    for (const state of ['expired', 'aborted', 'failed']) {
      const uploadId = await fx.upload(bytes(`over ${state}`), { name: `${state}.txt` });
      fx.db.prepare('UPDATE uploads SET state = ? WHERE id = ?').run(state, uploadId);
      const error = refusal(() => fx.capture.capture(envelope({ files: [uploadId] }), caller));
      expect([state, error.code]).toEqual([state, 'not-found']);
    }
    expect(fx.count('items')).toBe(before['items']);
    expect(fx.count('capture_receipts')).toBe(0);
  });
});

describe('capture: replay (PD-184)', () => {
  it('answers a repeated key with the first answer and duplicate: true, and writes nothing', () => {
    const fx = start();
    const first = envelope({ text: 'once', url: 'https://replay.example.net/a' });
    const created = fx.capture.capture(first, caller);
    const before = snapshot(fx);
    const again = fx.capture.capture(first, caller);
    expect(again.replay).toBe(true);
    expect(again.result).toEqual({ ...created.result, duplicate: true });
    expect(snapshot(fx)).toEqual(before);
    // a retry that arrives with different content is still the first answer (the key identifies the attempt)
    const changed = fx.capture.capture({ ...first, text: 'changed', url: 'https://other.example.net/' }, caller);
    expect(changed.result).toEqual({ ...created.result, duplicate: true });
    expect(snapshot(fx)).toEqual(before);
  });

  it('scopes the idempotency memory to a receipt scope: another scope (or none) posting the same key is a fresh capture, and each scope replays its own', () => {
    const fx = start();
    const key = nextKey();
    const a = { ...caller, receiptScope: 'ingest:token-a' };
    const b = { ...caller, receiptScope: 'ingest:token-b' };
    const first = fx.capture.capture({ idempotencyKey: key, channel: 'ingest', text: 'scoped one' }, a);
    expect(first.result).toMatchObject({ key, duplicate: false, outcome: 'created' });
    const other = fx.capture.capture({ idempotencyKey: key, channel: 'ingest', text: 'scoped two' }, b);
    expect([other.replay, other.result.key]).toEqual([false, key]);
    expect(other.result.itemId).not.toBe(first.result.itemId);
    const plain = fx.capture.capture({ idempotencyKey: key, channel: 'quick', text: 'unscoped three' }, caller);
    expect(plain.replay).toBe(false);
    expect(plain.result.itemId).not.toBe(first.result.itemId);
    expect(fx.capture.capture({ idempotencyKey: key, channel: 'ingest', text: 'scoped one' }, a)).toEqual({ result: { ...first.result, duplicate: true }, replay: true });
    expect(fx.capture.capture({ idempotencyKey: key, channel: 'ingest', text: 'scoped two' }, b).result.itemId).toBe(other.result.itemId);
    // The plain key is stored once (the unscoped capture); the scoped ones live under a hash, so no receipt ever reveals another scope's key.
    expect(fx.count('capture_receipts', 'key = ?', key)).toBe(1);
    expect(fx.count('capture_receipts')).toBe(3);
  });

  it('replays a file capture without touching its (already consumed) upload', async () => {
    const fx = start();
    const uploadId = await fx.upload(bytes('replayed file'), { name: 'r.txt' });
    const first = envelope({ files: [uploadId] });
    const created = fx.capture.capture(first, caller);
    const before = snapshot(fx);
    expect(fx.capture.capture(first, caller)).toEqual({ result: { ...created.result, duplicate: true }, replay: true });
    expect(snapshot(fx)).toEqual(before);
  });

  it('replays a seen-again answer as seen-again with duplicate: true', () => {
    const fx = start();
    const a = fx.capture.capture(envelope({ url: 'https://again.example.net/x' }), caller);
    const bEnvelope = envelope({ url: 'https://again.example.net/x?utm_source=q' });
    const b = fx.capture.capture(bEnvelope, caller);
    expect(b.result).toMatchObject({ itemId: a.result.itemId, outcome: 'seen-again', duplicate: false });
    const before = snapshot(fx);
    expect(fx.capture.capture(bEnvelope, caller)).toEqual({ result: { ...b.result, duplicate: true }, replay: true });
    expect(snapshot(fx)).toEqual(before);
  });

  it('does not let a refused capture claim its key: the same key can be sent again once fixed', async () => {
    const fx = start();
    const key = nextKey();
    const unfinished = await fx.upload(bytes('slow upload'), { name: 's.txt', complete: false });
    expect(refusal(() => fx.capture.capture({ idempotencyKey: key, channel: 'quick', files: [unfinished] }, caller)).code).toBe('upload-not-complete');
    expect(fx.count('capture_receipts')).toBe(0);
    expect(fx.capture.capture({ idempotencyKey: key, channel: 'quick', text: 'now with text' }, caller).result.outcome).toBe('created');
  });

  it('uses a derived key for a server-side channel: the same source id is a replay', () => {
    const fx = start();
    const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
    const key = deriveCaptureKey('gmail', 'msg-18c2', sha);
    const ingest = { actor: { kind: 'system' as const }, principal: { kind: 'ingest', id: 't' } };
    const first = fx.capture.capture({ idempotencyKey: key, channel: 'gmail', text: 'mail body' }, ingest);
    const second = fx.capture.capture({ idempotencyKey: key, channel: 'gmail', text: 'mail body' }, ingest);
    expect(second.result).toEqual({ ...first.result, duplicate: true });
    expect(fx.count('items')).toBe(1);
  });
});

describe('capture: exact dedupe (PD-185)', () => {
  it('bumps the original for a different key with the same normalized URL: no new item, an event, the inbox, a dated block, one audit row', () => {
    const fx = start();
    const original = fx.capture.capture(envelope({ channel: 'share-pwa', url: 'https://dupe.example.net/article?id=3', text: 'first thoughts' }), caller).result.itemId;
    // the owner triages it, and time passes
    fx.db.prepare('UPDATE items SET inbox_at = NULL, inbox_reason = NULL WHERE id = ?').run(original);
    fx.advance(3600_000);
    const beforeRow = itemRow(fx, original);
    const itemsBefore = fx.count('items');
    const feedBefore = fx.count('change_feed');

    const key = nextKey();
    const outcome = fx.capture.capture({
      idempotencyKey: key, channel: 'bookmarklet', url: 'HTTPS://Dupe.Example.net:443/article?utm_source=tw&id=3#section', text: 'second thoughts',
      source: { deviceId: 'dev-b', url: 'https://referrer.example.net/' },
    }, caller);
    expect(outcome.result).toEqual({ itemId: original, key, channel: 'bookmarklet', outcome: 'seen-again', duplicate: false });
    expect(outcome.replay).toBe(false);

    expect(fx.count('items')).toBe(itemsBefore);
    expect(fx.count('bookmarks')).toBe(1);
    const row = itemRow(fx, original);
    expect(row).toMatchObject({ inbox_reason: 'duplicate', inbox_at: new Date(fx.now()).toISOString(), snoozed_until: null, revision: beforeRow.revision + 1 });
    expect(fx.rows('SELECT kind, channel, source, device_id FROM capture_events WHERE item_id = ? ORDER BY at, id', original)).toEqual([
      { kind: 'captured', channel: 'share-pwa', source: null, device_id: null },
      { kind: 'seen-again', channel: 'bookmarklet', source: 'https://referrer.example.net/', device_id: 'dev-b' },
    ]);
    expect(fx.rows('SELECT outcome, item_id FROM capture_receipts WHERE key = ?', key)).toEqual([{ outcome: 'seen-again', item_id: original }]);
    // the feed learns the item moved (revision + 1) and the document grew
    const feed = fx.rows<{ entity_kind: string; revision: number }>('SELECT entity_kind, revision FROM change_feed WHERE seq > ? AND entity_id = ?', feedBefore, original);
    expect(feed.some((r) => r.entity_kind === 'item' && r.revision === row.revision)).toBe(true);
    expect(feed.some((r) => r.entity_kind === 'doc')).toBe(true);

    const md = markdownOf(fx, original);
    expect(md).toContain('first thoughts');
    expect(md).toContain('### Captured again 2026-10-31 (bookmarklet)');
    expect(md.indexOf('second thoughts')).toBeGreaterThan(md.indexOf('Captured again'));
    expect(fx.rows<{ text: string }>('SELECT text FROM doc_blocks WHERE item_id = ?', original).map((r) => r.text)).toContain('second thoughts');

    const audit = fx.outbox().filter((r) => r.event === 'savesphere.capture-duplicate');
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0]!.payload_json)).toEqual({ itemId: original, channel: 'bookmarklet', via: 'url', appended: true, textBytes: Buffer.byteLength('second thoughts') });
    expect(audit[0]!.payload_json).not.toContain('thoughts');
    expect(fx.outbox().filter((r) => r.event === 'savesphere.capture-received')).toHaveLength(1);
  });

  it('resurfaces a snoozed original', () => {
    const fx = start();
    const original = fx.capture.capture(envelope({ url: 'https://snooze.example.net/' }), caller).result.itemId;
    fx.db.prepare("UPDATE items SET snoozed_until = '2099-01-01T00:00:00.000Z' WHERE id = ?").run(original);
    fx.advance();
    fx.capture.capture(envelope({ url: 'https://snooze.example.net/#again' }), caller);
    expect(itemRow(fx, original)).toMatchObject({ inbox_reason: 'duplicate', snoozed_until: null });
  });

  it('records the repeat without a block when it carries no text, leaving the body untouched', () => {
    const fx = start();
    const original = fx.capture.capture(envelope({ url: 'https://quiet.example.net/', text: 'mine' }), caller).result.itemId;
    const before = markdownOf(fx, original);
    const updatesBefore = fx.count('doc_updates', 'item_id = ?', original);
    fx.capture.capture(envelope({ url: 'https://quiet.example.net/' }), caller);
    expect(markdownOf(fx, original)).toBe(before);
    expect(fx.count('doc_updates', 'item_id = ?', original)).toBe(updatesBefore);
    expect(fx.count('capture_events', 'item_id = ?', original)).toBe(2);
    expect(JSON.parse(fx.outbox().filter((r) => r.event === 'savesphere.capture-duplicate')[0]!.payload_json)).toMatchObject({ appended: false });
  });

  it('appends the remark as a quote under the dated heading', () => {
    const fx = start();
    const original = fx.capture.capture(envelope({ url: 'https://remark.example.net/' }), caller).result.itemId;
    fx.capture.capture(envelope({ channel: 'quick', url: 'https://remark.example.net/', remark: 'saved this twice' }), caller);
    expect(markdownOf(fx, original)).toMatch(/### Captured again 2026-10-31 \(quick\)[\s\S]*> saved this twice/);
  });

  it('matches a single file by SHA-256 and creates no item for the repeat; the repeat\'s upload is not adopted', async () => {
    const fx = start();
    const payload = bytes('same bytes in two uploads');
    const sha = sha256Of(payload);
    const first = await fx.upload(payload, { name: 'a.txt' });
    const original = fx.capture.capture(envelope({ channel: 'drop', files: [first] }), caller).result.itemId;
    fx.advance();
    const second = await fx.upload(payload, { name: 'renamed.txt' });
    const outcome = fx.capture.capture(envelope({ channel: 'watch-folder', files: [second] }), caller);
    expect(outcome.result).toMatchObject({ itemId: original, outcome: 'seen-again', duplicate: false });
    expect(fx.count('items')).toBe(1);
    expect(fx.count('attachments')).toBe(1);
    expect(fx.rows('SELECT attached_at FROM uploads WHERE id = ?', second)).toEqual([{ attached_at: null }]);
    expect(fx.rows('SELECT DISTINCT owner_kind FROM blob_refs WHERE blob_sha256 = ? ORDER BY owner_kind', sha)).toEqual([{ owner_kind: 'attachment' }, { owner_kind: 'upload' }]);
    expect(itemRow(fx, original)).toMatchObject({ inbox_reason: 'duplicate', revision: 2 });
    expect(fx.count('doc_state', 'item_id = ?', original)).toBe(0);
    expect(JSON.parse(fx.outbox().filter((r) => r.event === 'savesphere.capture-duplicate')[0]!.payload_json)).toMatchObject({ via: 'sha256', appended: false });
  });

  it('does not match a trashed original (a capture never resurfaces the trash), a different URL or different bytes, and never dedupes text or several files', async () => {
    const fx = start();
    const url = 'https://trash.example.net/x';
    const trashed = fx.capture.capture(envelope({ url }), caller).result.itemId;
    fx.items.trash(trashed, OWNER);
    const fresh = fx.capture.capture(envelope({ url }), caller);
    expect(fresh.result.outcome).toBe('created');
    expect(fresh.result.itemId).not.toBe(trashed);
    expect(itemRow(fx, trashed).trashed_at).not.toBeNull();
    expect(fx.capture.capture(envelope({ url: `${url}?page=2` }), caller).result.outcome).toBe('created');

    const a = await fx.upload(bytes('file a'), { name: 'a.txt' });
    expect(fx.capture.capture(envelope({ files: [a] }), caller).result.outcome).toBe('created');
    const b = await fx.upload(bytes('file b'), { name: 'b.txt' });
    expect(fx.capture.capture(envelope({ files: [b] }), caller).result.outcome).toBe('created');

    expect(fx.capture.capture(envelope({ text: 'same text' }), caller).result.outcome).toBe('created');
    expect(fx.capture.capture(envelope({ text: 'same text' }), caller).result.outcome).toBe('created');
    expect(fx.count('items', "type = 'note'")).toBe(2);
  });

  it('records the repeat but skips the text when the original document is too full for it', () => {
    const fx = start({ stateLimit: 6000 });
    const original = fx.capture.capture(envelope({ url: 'https://full.example.net/', text: 'x '.repeat(1500) }), caller).result.itemId;
    const stateBefore = fx.docs.getState(original).bytes;
    expect(stateBefore).toBeLessThan(6000);
    const outcome = fx.capture.capture(envelope({ url: 'https://full.example.net/', text: 'y '.repeat(3000) }), caller);
    expect(outcome.result.outcome).toBe('seen-again');
    expect(fx.docs.getState(original).bytes).toBe(stateBefore);
    expect(fx.count('capture_events', 'item_id = ?', original)).toBe(2);
    expect(JSON.parse(fx.outbox().filter((r) => r.event === 'savesphere.capture-duplicate')[0]!.payload_json)).toMatchObject({ appended: false });
  });
});

describe('capture: refusals and atomicity', () => {
  it('refuses an invalid envelope with the closed code and writes only a capture-refused audit row without any content', () => {
    const fx = start();
    const before = snapshot(fx);
    const secretText = 'SECRET-BODY-TEXT';
    const cases: Array<[string, unknown]> = [
      ['no key', { channel: 'quick', text: secretText }],
      ['short key', { idempotencyKey: 'short', channel: 'quick', text: secretText }],
      ['bad characters in the key', { idempotencyKey: 'has spaces in the key!!', channel: 'quick', text: secretText }],
      ['unknown channel', { idempotencyKey: nextKey(), channel: 'sms-gateway', text: secretText }],
      ['nothing captured', { idempotencyKey: nextKey(), channel: 'quick' }],
      ['only whitespace', { idempotencyKey: nextKey(), channel: 'quick', text: '  \n\t' }],
      ['only a remark', { idempotencyKey: nextKey(), channel: 'quick', remark: secretText }],
      ['bad time', { idempotencyKey: nextKey(), channel: 'quick', text: secretText, clientAt: 'yesterday' }],
      ['long title', { idempotencyKey: nextKey(), channel: 'quick', text: secretText, title: 'x'.repeat(301) }],
      ['long remark', { idempotencyKey: nextKey(), channel: 'quick', text: secretText, remark: 'x'.repeat(4001) }],
      ['bad source', { idempotencyKey: nextKey(), channel: 'quick', text: secretText, source: { deviceId: 'd'.repeat(65) } }],
      ['text not a string', { idempotencyKey: nextKey(), channel: 'quick', text: 42 }],
      ['not an object', null],
    ];
    for (const [label, input] of cases) expect(refusal(() => fx.capture.capture(input as CaptureEnvelope, caller)).code, label).toBe('invalid');
    expect(withoutAudit(snapshot(fx), before['audit_outbox'])).toEqual(before);
    const audit = fx.outbox().filter((r) => r.event === 'savesphere.capture-refused');
    expect(audit).toHaveLength(cases.length);
    for (const row of audit) {
      expect(Object.keys(JSON.parse(row.payload_json)).sort()).toEqual(['channel', 'reason']);
      expect(row.payload_json).not.toContain(secretText);
    }
    expect(JSON.parse(audit[3]!.payload_json)).toEqual({ channel: 'unknown', reason: 'invalid' }); // an unknown channel string is never echoed
    expect(fx.rows("SELECT outcome FROM audit_outbox WHERE event = 'savesphere.capture-refused' LIMIT 1")).toEqual([{ outcome: 'denied' }]);
  });

  it('audits an over-limit text as limit-exceeded with the channel and nothing else', () => {
    const fx = start();
    refusal(() => fx.capture.capture(envelope({ channel: 'drop', text: 'é'.repeat(CAPTURE_TEXT_MAX_BYTES / 2 + 1) }), caller));
    const audit = fx.outbox().filter((r) => r.event === 'savesphere.capture-refused');
    expect(audit.map((r) => JSON.parse(r.payload_json))).toEqual([{ channel: 'drop', reason: 'limit-exceeded' }]);
  });

  it('rolls back every row of a capture that fails after the item, the body and the attachments are written, and the same envelope then succeeds', async () => {
    let fail = true;
    const fx = start({ hooks: { beforeCommit: () => { if (fail) throw new Error('boom: a content-free fault'); } } });
    const upload = await fx.upload(bytes('atomic file'), { name: 'atomic.txt' });
    const sha = sha256Of(bytes('atomic file'));
    const before = snapshot(fx);
    const refs = fx.rows('SELECT blob_sha256, owner_kind, owner_id FROM blob_refs ORDER BY blob_sha256, owner_kind');
    const attachedAt = fx.rows('SELECT attached_at FROM uploads WHERE id = ?', upload);

    const request = envelope({ text: '# Will roll back\n\nbody', url: 'https://atomic.example.net/', files: [upload] });
    expect(() => fx.capture.capture(request, caller)).toThrow(/boom/);
    expect(snapshot(fx)).toEqual(before);
    expect(fx.rows('SELECT blob_sha256, owner_kind, owner_id FROM blob_refs ORDER BY blob_sha256, owner_kind')).toEqual(refs);
    expect(fx.rows('SELECT attached_at FROM uploads WHERE id = ?', upload)).toEqual(attachedAt);
    expect(fx.rows('SELECT owner_kind FROM blob_refs WHERE blob_sha256 = ?', sha)).toEqual([{ owner_kind: 'upload' }]);
    expect(fx.docs.materializer.pending()).toBe(0);

    fail = false;
    const retried = fx.capture.capture(request, caller);
    expect(retried.result).toMatchObject({ outcome: 'created', duplicate: false });
    expect(fx.count('items')).toBe(1);
    expect(markdownOf(fx, retried.result.itemId)).toContain('# Will roll back');
  });

  it('rolls back the whole capture when a LATER file is unusable, so the first file\'s blob reference is not taken', async () => {
    const fx = start();
    const good = await fx.upload(bytes('good file'), { name: 'good.txt' });
    const bad = await fx.upload(bytes('unfinished'), { name: 'bad.txt', complete: false });
    const before = snapshot(fx);
    expect(refusal(() => fx.capture.capture(envelope({ text: 'with files', files: [good, bad] }), caller)).code).toBe('upload-not-complete');
    expect(withoutAudit(snapshot(fx), before['audit_outbox'])).toEqual(before);
    expect(fx.rows('SELECT owner_kind FROM blob_refs WHERE blob_sha256 = ?', sha256Of(bytes('good file')))).toEqual([{ owner_kind: 'upload' }]);
  });

  it('rolls back a duplicate bump that fails after the event, the inbox change and the appended block', () => {
    let fail = false;
    const fx = start({ hooks: { beforeCommit: () => { if (fail) throw new Error('boom: a content-free fault'); } } });
    const original = fx.capture.capture(envelope({ url: 'https://bump.example.net/', text: 'kept' }), caller).result.itemId;
    fx.db.prepare('UPDATE items SET inbox_at = NULL, inbox_reason = NULL WHERE id = ?').run(original);
    const before = snapshot(fx);
    const row = itemRow(fx, original);
    const body = markdownOf(fx, original);
    fail = true;
    expect(() => fx.capture.capture(envelope({ url: 'https://bump.example.net/', text: 'lost' }), caller)).toThrow(/boom/);
    expect(snapshot(fx)).toEqual(before);
    expect(itemRow(fx, original)).toEqual(row);
    expect(markdownOf(fx, original)).toBe(body);
  });
});

describe('capture: the vault is never touched (PD-138)', () => {
  it('writes no vault row, no vault item type and imports nothing from the vault', async () => {
    const fx = start();
    const upload = await fx.upload(bytes('vault check'), { name: 'v.txt' });
    for (const channel of CAPTURE_CHANNELS) {
      fx.capture.capture({
        idempotencyKey: nextKey(), channel, text: `text for ${channel}`, ...(channel === 'quick' ? { url: 'https://vault.example.net/' } : {}), ...(channel === 'drop' ? { files: [upload] } : {}),
      }, caller);
    }
    for (const table of ['vault_header', 'vault_primary_wrap', 'vault_items', 'vault_revisions']) expect(fx.count(table), table).toBe(0);
    expect(fx.rows<{ type: string }>('SELECT DISTINCT type FROM items ORDER BY type').map((r) => r.type).every((type) => ['note', 'file', 'bookmark'].includes(type))).toBe(true);
    expect(fx.count('items')).toBe(CAPTURE_CHANNELS.length);

    for (const file of ['capture-service.ts', 'capture-body.ts']) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
      const imports = source.split('\n').filter((line) => /^\s*(import|export)\b.*\bfrom\b/.test(line));
      expect(imports.filter((line) => /vault/i.test(line)), file).toEqual([]);
      expect(imports.filter((line) => /['"]node:(fs|path|os)['"]/.test(line)), file).toEqual([]); // no filesystem access at all
    }
  });
});

describe('capture: the bookmark hook and the final URL (Milestone 896)', () => {
  it('calls onBookmarkCreated once, after the commit, for a created bookmark only (not a note, a replay or a repeat)', () => {
    const created: string[] = [];
    let inTransaction: boolean | undefined;
    const holder: { fx?: CaptureFixture } = {};
    const fx = start({ onBookmarkCreated: (id) => { created.push(id); inTransaction = holder.fx!.db.isTransaction; } });
    holder.fx = fx;
    fx.capture.capture(envelope({ text: 'a note' }), caller);
    const key = nextKey();
    const first = fx.capture.capture({ idempotencyKey: key, channel: 'quick', url: 'https://example.com/hook' }, caller);
    fx.capture.capture({ idempotencyKey: key, channel: 'quick', url: 'https://example.com/hook' }, caller); // replay
    fx.capture.capture(envelope({ url: 'https://example.com/hook?utm_source=x' }), caller); // repeat
    expect(created).toEqual([first.result.itemId]);
    expect(inTransaction).toBe(false);
  });

  it('calls the onCaptured listeners once, after the commit, with the created item ids only (not a replay or a repeat) and survives a throwing listener (Milestone 1027)', () => {
    const seen: string[][] = [];
    const fx = start();
    fx.capture.onCaptured(() => { throw new Error('listener down'); });
    fx.capture.onCaptured((ids) => { seen.push([...ids]); });
    const key = nextKey();
    const first = fx.capture.capture({ idempotencyKey: key, channel: 'quick', text: 'a note to organize' }, caller);
    fx.capture.capture({ idempotencyKey: key, channel: 'quick', text: 'a note to organize' }, caller); // replay
    expect(first.result.outcome).toBe('created');
    expect(seen).toEqual([[first.result.itemId]]);
  });

  it('keeps the capture when the hook throws', () => {
    const fx = start({ onBookmarkCreated: () => { throw new Error('queue down'); } });
    const outcome = fx.capture.capture(envelope({ url: 'https://example.com/boom' }), caller);
    expect(outcome.result.outcome).toBe('created');
    expect(fx.count('bookmarks')).toBe(1);
  });

  it('resolveFinalUrl changes nothing for an unknown or trashed item, an unparseable URL or the same normalized URL', () => {
    const fx = start();
    const id = fx.capture.capture(envelope({ url: 'https://example.com/same' }), caller).result.itemId;
    const before = snapshot(fx);
    expect(fx.capture.resolveFinalUrl('missing', 'https://example.com/other', OWNER)).toEqual({ folded: false });
    expect(fx.capture.resolveFinalUrl(id, 'ftp://example.com/x', OWNER)).toEqual({ folded: false });
    expect(fx.capture.resolveFinalUrl(id, 'https://EXAMPLE.com/same?utm_source=x#top', OWNER)).toEqual({ folded: false });
    expect(snapshot(fx)).toEqual(before);
    fx.items.trash(id, OWNER);
    expect(fx.capture.resolveFinalUrl(id, 'https://example.com/elsewhere', OWNER)).toEqual({ folded: false });
    expect(fx.rows<{ normalized_url: string }>('SELECT normalized_url FROM bookmarks WHERE item_id = ?', id)[0]!.normalized_url).toBe('https://example.com/same');
  });

  it('resolveFinalUrl folds into the oldest live original in one transaction (event, inbox, receipt, trash)', () => {
    const fx = start();
    const original = fx.capture.capture(envelope({ url: 'https://example.com/target' }), caller).result.itemId;
    fx.advance();
    const key = nextKey();
    const dupe = fx.capture.capture({ idempotencyKey: key, channel: 'bookmarklet', url: 'https://bit.ly/zz', source: { deviceId: 'dev-1' } }, caller).result.itemId;
    expect(fx.capture.resolveFinalUrl(dupe, 'https://example.com/target', OWNER)).toEqual({ folded: true, originalId: original });
    expect(itemRow(fx, dupe).trashed_at).not.toBeNull();
    expect(itemRow(fx, original).inbox_reason).toBe('duplicate');
    expect(fx.rows('SELECT item_id, kind, channel, device_id FROM capture_events WHERE item_id = ? AND kind = ?', original, 'seen-again')).toEqual([{ item_id: original, kind: 'seen-again', channel: 'bookmarklet', device_id: 'dev-1' }]);
    expect(fx.rows('SELECT item_id, outcome FROM capture_receipts WHERE key = ?', key)).toEqual([{ item_id: original, outcome: 'seen-again' }]);
    // a second call finds the new item in the trash and does nothing
    expect(fx.capture.resolveFinalUrl(dupe, 'https://example.com/target', OWNER)).toEqual({ folded: false });
  });
});
