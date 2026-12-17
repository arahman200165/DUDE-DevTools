import * as Y from 'yjs';
import {
  CAPTURE_FILES_MAX, CAPTURE_REMARK_MAX_LENGTH, CAPTURE_SOURCE_FIELD_MAX_LENGTH, CAPTURE_TEXT_MAX_BYTES, CAPTURE_URL_MAX_LENGTH, TITLE_MAX_LENGTH,
  fileDedupeKey, hostOfUrl, isCaptureChannel, isCaptureKey, isCaptureVersionKey, normalizeUrl, soleUrlOf, urlDedupeKey, utf8ByteLength,
} from '@dude-devtools/savesphere';
import {
  RESTORE_ORIGIN, RESTORE_TRANSACTION_BYTES, blockIdOf, collectBlocks, contentFragment, createNoteDoc, randomBlockId, restoreAsBatchedForwardEdit,
} from '@dude-devtools/savesphere-doc';
import type { CaptureChannel, CaptureDedupeKey, CaptureEnvelope, CaptureReceiptOutcome, CaptureResult } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { createHash } from 'node:crypto';
import { SaveSphereError, auditEvent, commit, deviceIdOf, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { feedBookmark } from './bookmark-rows.js';
import type { AttachmentPrincipal, AttachmentsService } from '../attachments-service.js';
import type { DocStore } from '../docs/doc-store.js';
import type { ItemsService } from '../items-service.js';
import { buildCaptureBody, capturedAgainBlocks, cleanTitle, clipText, planAppend, titleFromText } from './capture-body.js';

/**
 * The capture service (32-SS3, Milestone 894, PD-182 to PD-185, PD-199): the ONE entry every capture channel uses. The three routes of Milestone 895 (the owner session, the device
 * credential, the ingest token) resolve who is calling and hand the parsed `CaptureEnvelope` here; nothing below knows about cookies, bearers or tokens.
 *
 * One call is ONE transaction (`commit`): the idempotency lookup, the exact-duplicate check, the item, its `bookmarks` row, its attachments, its document, the inbox fields, the
 * `capture_events` row, the change-feed rows, the receipt and the audit row all commit together or not at all. A refusal rolls everything back and is audited afterwards in a
 * transaction of its own (`savesphere.capture-refused`, a closed reason code only). Nothing here touches the vault (PD-138): there is no vault import, no vault table in any statement and
 * a captured item is only ever a note, a file or a bookmark.
 *
 * What an envelope becomes:
 * - A URL (the `url` field, or a text that is nothing but one http(s) URL) makes a `bookmark` with its `bookmarks` row (`fetch_state` `pending`; the fetch job is Milestone 896). Any other
 *   text is the bookmark's body, and any files are its attachments.
 * - Without a URL, exactly one file and no text or remark makes a `file` item (the file is its `original`).
 * - Everything else (text; text and files; several files) makes a `note`: the owner's remark as a leading quote, then the text read as Markdown (`capture-body.ts`), and each file an attachment.
 * - Every new item enters the inbox with reason `capture` and keeps the channel and source in `source_meta`.
 *
 * Idempotency (PD-184): a receipt is keyed by the envelope's idempotency key. The first post answers `duplicate: false` (a route answers 201); a replay of the key answers the FIRST receipt with
 * `duplicate: true` (200) and changes nothing, not even to re-check the uploads, which the first post consumed.
 *
 * Exact dedupe (PD-185): a bookmark is the same when its normalized URL matches a live bookmark; a single file is the same when its SHA-256 matches a live file item's original. A different key with
 * the same dedupe key creates NO item: a `capture_events` row records the new channel, source and time, the original goes back into the inbox with reason `duplicate`, and any text or remark the
 * capture carries is appended to the original's document as a dated "Captured again" block. A trashed original is not matched (a capture never resurfaces the trash), and a note built from several
 * files or from text is never deduplicated, because PD-185 names no dedupe key for it. The uploads of a repeated file are not adopted: their session keeps its own blob reference until it expires.
 *
 * Versions (Milestone 910, PD-185, PD-194): a `watch-folder` envelope may carry a `versionKey` (the SHA-256 the desktop derives from the device id and the path; no other channel may send one). The
 * table `capture_versions` maps it to the item the file feeds. A key that names a LIVE item of the same kind (a single-file capture to a `file` item, a text-only capture to a `note`) makes the capture
 * a NEW VERSION of that item, decided before the exact-dedupe step and never touching the inbox: a note's document takes the new Markdown as a forward edit (identical text is a no-op, a result over
 * the state ceiling keeps the document as it is), a file whose bytes differ gets the new upload as its `original` and keeps the earlier one as an attachment (identical bytes are a no-op). Either way a
 * `seen-again` event, a `seen-again` receipt and the audit row `savesphere.capture-versioned` (ids and counts only) record it. A key whose item is trashed, gone or of another kind creates a new item and
 * REPLACES the mapping; a new note or file item made from an envelope with a key is mapped; a bookmark, a note with files and several files are never versioned, and an item an exact dedupe matched is
 * never mapped.
 */
export interface CaptureCaller {
  /** Who is capturing: the owner, a device, or `system` for an ingest token (its id is the token's id). Written to the feed and the audit row. */
  actor: SaveSphereActor;
  /** The principal that created the uploads named in `files`; another principal's upload is indistinguishable from none. */
  principal: AttachmentPrincipal;
  /**
   * Scopes the idempotency memory to a credential that must not see another's (Milestone 895): an ingest token passes its own id, so its keys live in a namespace of their own (the
   * receipt is stored under the SHA-256 of `scope:key`) and a key that another principal used is simply a fresh key for it. The owner session and a device are one person's
   * credentials and share the plain namespace, so a retry that moves from one to the other still replays. The answer always carries the caller's own key.
   */
  receiptScope?: string;
}

export interface CaptureOutcome {
  result: CaptureResult;
  /** True when this key was answered before: the route answers 200 instead of 201. */
  replay: boolean;
}

/** What the service needs to know about an upload session (a resolved row of `uploads`). */
export interface CaptureUploadRecord {
  id: string;
  complete: boolean;
  sha256: string | null;
  size: number;
  name: string | null;
  mime: string | null;
}

export interface CaptureUploads {
  /**
   * The session `uploadId` of `principal`, or `undefined` when it does not exist, belongs to another principal, or is over (`expired`, `aborted`, `failed`: the Hub no longer has that
   * upload, which every client answers by sending the file again; a 409 "not finished" would be a dead end for a queue that waited past the 24 hour idle expiry).
   */
  find(uploadId: string, principal: AttachmentPrincipal): CaptureUploadRecord | undefined;
}

/** The uploads of `savesphere.db` (`uploads`, Milestone 845). */
export function createDbCaptureUploads(db: Db): CaptureUploads {
  const select = db.prepare('SELECT id, state, blob_sha256, declared_size, name, mime FROM uploads WHERE id = ? AND principal_kind = ? AND principal_id = ?');
  return {
    find(uploadId, principal) {
      const row = select.get(uploadId, principal.kind, principal.id) as { id: string; state: string; blob_sha256: string | null; declared_size: number; name: string | null; mime: string | null } | undefined;
      if (row === undefined || row.state === 'expired' || row.state === 'aborted' || row.state === 'failed') return undefined;
      return { id: row.id, complete: row.state === 'complete' && row.blob_sha256 !== null, sha256: row.blob_sha256, size: Number(row.declared_size), name: row.name, mime: row.mime };
    },
  };
}

/** What `resolveFinalUrl` decided for a bookmark whose link resolved to another URL. */
export type FinalUrlOutcome =
  | { folded: false }
  /** The resolved URL already had a live bookmark: that original was bumped as "seen again" and the new item went to the trash. */
  | { folded: true; originalId: string };

export interface CaptureService {
  capture(envelope: CaptureEnvelope, caller: CaptureCaller): CaptureOutcome;
  /**
   * PD-185 after a short link resolved (Milestone 896): `finalUrl` is where the bookmark `itemId` really points. When another LIVE bookmark already has that normalized URL, this is a
   * repeat of it: the original gets a `seen-again` event, returns to the inbox with reason `duplicate` and the audit row `savesphere.capture-duplicate` (via `final-url`), the capture's
   * receipt now answers with the original, and the new item (which was created before the link was known) goes to the trash, where nothing is lost for 30 days; its text, if any, stays
   * there. Otherwise the bookmark's `normalized_url` becomes the final URL's, so a later capture of the final URL finds it. One transaction. A trashed or unknown item, or a final URL
   * that normalizes to the same string, changes nothing.
   */
  resolveFinalUrl(itemId: string, finalUrl: string, actor: SaveSphereActor): FinalUrlOutcome;
  /**
   * Registers a listener called AFTER the commit of a capture that created items (never for a replay, a repeat or a new version), with the new item IDs (32-SS5, Milestone 1027, PD-254): the one hook the AI triggers
   * (`ai/pipeline/triggers.ts`) use to queue organization and transcription. A listener that throws is swallowed and never changes the capture's answer.
   */
  onCaptured(listener: (itemIds: readonly string[]) => void): void;
}

export interface CaptureServiceDeps {
  items: Pick<ItemsService, 'createCaptured' | 'returnToInbox' | 'trash' | 'touchContent'>;
  attachments: Pick<AttachmentsService, 'add' | 'addOriginalVersion'>;
  docs: Pick<DocStore, 'importUpdates' | 'applyUpdate' | 'getState' | 'materializer' | 'flushEvents' | 'evict' | 'limits'>;
  /** Defaults to the `uploads` table of the context's database. */
  uploads?: CaptureUploads;
  /** Replaces the block-ID source (specs). */
  makeBlockId?: () => string;
  /** Called after the commit of a capture that created a bookmark (never for a replay or a repeat): the link-fetch job is queued from here (Milestone 896). A throw is swallowed. */
  onBookmarkCreated?: (itemId: string) => void;
  /** Spec seams. */
  hooks?: { beforeCommit?: () => void };
}

interface Prepared {
  key: string;
  channel: CaptureChannel;
  title: string;
  text: string | undefined;
  remark: string | undefined;
  url: { raw: string; normalized: string } | undefined;
  files: string[];
  source: NonNullable<CaptureEnvelope['source']>;
  clientAt: string | null;
  textBytes: number;
  /** A valid `watch-folder` version key (Milestone 910), else undefined. */
  versionKey: string | undefined;
}

type Plan =
  | { type: 'bookmark'; url: { raw: string; normalized: string } }
  | { type: 'file' }
  | { type: 'note' };

interface Touched {
  docItemIds: Set<string>;
  appended: boolean;
  newBookmarks: string[];
  /** Every item this capture created (the AI triggers' hook). */
  created: string[];
}

/** The errors of a refused capture that are audited; anything else is a bug and propagates untouched. */
const AUDITED_REFUSALS: ReadonlySet<string> = new Set(['invalid', 'limit-exceeded', 'not-found', 'upload-not-complete']);

const invalid = (message: string): SaveSphereError => new SaveSphereError('invalid', message);
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;

export function createCaptureService(ctx: SaveSphereContext, deps: CaptureServiceDeps): CaptureService {
  const { db } = ctx;
  const uploads = deps.uploads ?? createDbCaptureUploads(db);
  const capturedListeners: Array<(itemIds: readonly string[]) => void> = [];

  /** Structural validation beyond the wire schema (which counts characters, not bytes, and does not know what makes a capture non-empty). */
  function prepare(envelope: CaptureEnvelope): Prepared {
    if (typeof envelope !== 'object' || envelope === null) throw invalid('The capture is not valid.');
    if (!isCaptureKey(envelope.idempotencyKey)) throw invalid('The idempotency key is not valid.');
    if (!isCaptureChannel(envelope.channel)) throw invalid('The capture channel is not valid.');
    if (envelope.title !== undefined && !isText(envelope.title, TITLE_MAX_LENGTH)) throw invalid('The title is too long.');
    if (envelope.remark !== undefined && !isText(envelope.remark, CAPTURE_REMARK_MAX_LENGTH)) throw invalid('The remark is too long.');
    if (envelope.text !== undefined) {
      if (typeof envelope.text !== 'string') throw invalid('The text is not valid.');
      if (utf8ByteLength(envelope.text) > CAPTURE_TEXT_MAX_BYTES) throw new SaveSphereError('limit-exceeded', 'The text is larger than 256 KiB.');
    }
    if (envelope.url !== undefined && !isText(envelope.url, CAPTURE_URL_MAX_LENGTH)) throw invalid('The link is not valid.');
    if (envelope.versionKey !== undefined) {
      if (!isCaptureVersionKey(envelope.versionKey)) throw invalid('The version key is not valid.');
      if (envelope.channel !== 'watch-folder') throw invalid('Only a watched folder may send a version key.');
    }
    const files = envelope.files ?? [];
    if (!Array.isArray(files) || files.length > CAPTURE_FILES_MAX || files.some((id) => typeof id !== 'string' || id.length === 0 || id.length > 64) || new Set(files).size !== files.length) {
      throw invalid('The files are not valid.');
    }
    const source = envelope.source ?? {};
    if (typeof source !== 'object' || source === null) throw invalid('The source is not valid.');
    for (const [field, max] of [['deviceId', 64], ['account', CAPTURE_SOURCE_FIELD_MAX_LENGTH], ['url', CAPTURE_URL_MAX_LENGTH], ['sourceId', CAPTURE_SOURCE_FIELD_MAX_LENGTH]] as const) {
      const value = (source as Record<string, unknown>)[field];
      if (value !== undefined && !isText(value, max)) throw invalid('The source is not valid.');
    }
    let clientAt: string | null = null;
    if (envelope.clientAt !== undefined) {
      const parsed = typeof envelope.clientAt === 'string' ? Date.parse(envelope.clientAt) : Number.NaN;
      if (Number.isNaN(parsed)) throw invalid('The capture time is not valid.');
      clientAt = iso(parsed);
    }

    let text = envelope.text;
    let url: Prepared['url'];
    if (envelope.url !== undefined) {
      const normalized = normalizeUrl(envelope.url);
      if (normalized === null) throw invalid('The link must be an http or https address.');
      url = { raw: envelope.url.trim(), normalized };
      if (text !== undefined && text.trim() === url.raw) text = undefined;
    } else if (text !== undefined) {
      const sole = soleUrlOf(text);
      if (sole !== null) {
        url = { raw: sole, normalized: normalizeUrl(sole)! };
        text = undefined;
      }
    }
    if (text !== undefined && text.trim().length === 0) text = undefined;
    const remark = envelope.remark !== undefined && envelope.remark.trim().length > 0 ? envelope.remark : undefined;
    if (text === undefined && url === undefined && files.length === 0) throw invalid('A capture needs text, a link or a file.');
    return {
      key: envelope.idempotencyKey, channel: envelope.channel, title: cleanTitle(envelope.title), text, remark, url, files: [...files], source, clientAt,
      textBytes: text === undefined ? 0 : utf8ByteLength(text), versionKey: envelope.versionKey,
    };
  }

  function resolveUploads(prepared: Prepared, principal: AttachmentPrincipal): CaptureUploadRecord[] {
    return prepared.files.map((id) => {
      const record = uploads.find(id, principal);
      // Another principal's upload is indistinguishable from none: the answer never confirms that an upload exists.
      if (record === undefined) throw new SaveSphereError('not-found', 'That upload does not exist.');
      if (!record.complete) throw new SaveSphereError('upload-not-complete', 'That upload has not finished.');
      return record;
    });
  }

  function planOf(prepared: Prepared): Plan {
    if (prepared.url !== undefined) return { type: 'bookmark', url: prepared.url };
    if (prepared.files.length === 1 && prepared.text === undefined && prepared.remark === undefined) return { type: 'file' };
    return { type: 'note' };
  }

  function dedupeKeyOf(plan: Plan, found: CaptureUploadRecord[]): CaptureDedupeKey | null {
    if (plan.type === 'bookmark') return urlDedupeKey(plan.url.raw);
    if (plan.type === 'file') return found[0]!.sha256 === null ? null : fileDedupeKey(found[0]!.sha256);
    return null;
  }

  function findOriginal(key: CaptureDedupeKey): string | undefined {
    const row = key.kind === 'url'
      ? db.prepare('SELECT b.item_id AS id FROM bookmarks b JOIN items i ON i.id = b.item_id WHERE b.normalized_url = ? AND i.trashed_at IS NULL ORDER BY i.created_at, i.id LIMIT 1').get(key.key)
      : db.prepare(
        `SELECT i.id AS id FROM attachments a JOIN items i ON i.id = a.item_id
         WHERE a.blob_sha256 = ? AND a.role = 'original' AND a.trashed_at IS NULL AND i.type = 'file' AND i.trashed_at IS NULL ORDER BY i.created_at, i.id LIMIT 1`,
      ).get(key.key);
    return (row as { id: string } | undefined)?.id;
  }

  const sourceText = (source: Prepared['source']): string | null => {
    const text = source.url ?? source.sourceId ?? source.account;
    return text === undefined ? null : text.slice(0, 2048);
  };

  /** The key a receipt and an event are stored under: the caller's own key, or its hash in the caller's receipt scope. */
  const storedKey = (prepared: Prepared, caller: CaptureCaller): string =>
    caller.receiptScope === undefined ? prepared.key : createHash('sha256').update(`${caller.receiptScope}:${prepared.key}`).digest('hex');

  function insertEvent(itemId: string, prepared: Prepared, kind: 'captured' | 'seen-again', caller: CaptureCaller, at: number): void {
    const actor = caller.actor;
    db.prepare('INSERT INTO capture_events(id, item_id, key, kind, channel, source, device_id, client_at, at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ctx.newId(), itemId, storedKey(prepared, caller), kind, prepared.channel, sourceText(prepared.source), prepared.source.deviceId ?? deviceIdOf(actor), prepared.clientAt, iso(at));
  }

  function insertReceipt(itemId: string, prepared: Prepared, outcome: CaptureReceiptOutcome, caller: CaptureCaller, at: number): void {
    db.prepare('INSERT INTO capture_receipts(key, item_id, channel, outcome, created_at) VALUES(?, ?, ?, ?, ?)').run(storedKey(prepared, caller), itemId, prepared.channel, outcome, iso(at));
  }

  const sourceMetaOf = (prepared: Prepared): Record<string, unknown> => ({
    channel: prepared.channel,
    ...(prepared.source.deviceId === undefined ? {} : { deviceId: prepared.source.deviceId }),
    ...(prepared.source.account === undefined ? {} : { account: prepared.source.account }),
    ...(prepared.source.url === undefined ? {} : { sourceUrl: prepared.source.url }),
    ...(prepared.source.sourceId === undefined ? {} : { sourceId: prepared.source.sourceId }),
    ...(prepared.clientAt === null ? {} : { clientAt: prepared.clientAt }),
  });

  function titleOf(prepared: Prepared, plan: Plan, found: CaptureUploadRecord[]): string {
    if (prepared.title.length > 0) return prepared.title;
    if (plan.type === 'bookmark') return clipText(hostOfUrl(plan.url.raw) ?? plan.url.raw, TITLE_MAX_LENGTH);
    const fromText = titleFromText(prepared.text) || titleFromText(prepared.remark);
    if (fromText.length > 0) return fromText;
    const first = found[0]?.name ?? '';
    if (first.length > 0) return clipText(found.length > 1 ? `${first} and ${found.length - 1} more` : first, TITLE_MAX_LENGTH);
    return 'Untitled capture';
  }

  function createNew(prepared: Prepared, caller: CaptureCaller, found: CaptureUploadRecord[], plan: Plan, touched: Touched, at: number): CaptureOutcome {
    const { actor, principal } = caller;
    const item = deps.items.createCaptured({ type: plan.type, title: titleOf(prepared, plan, found), inboxReason: 'capture', sourceMeta: sourceMetaOf(prepared) }, actor);
    touched.created.push(item.id);
    if (plan.type === 'bookmark') {
      db.prepare("INSERT INTO bookmarks(item_id, url, normalized_url, fetch_state) VALUES(?, ?, ?, 'pending')").run(item.id, plan.url.raw, plan.url.normalized);
      feedBookmark(ctx, item.id);
      touched.newBookmarks.push(item.id);
    }
    for (const upload of found) deps.attachments.add(item.id, { uploadId: upload.id }, actor, principal);
    if (plan.type !== 'file') {
      touched.docItemIds.add(item.id);
      const body = buildCaptureBody({ ...(prepared.text === undefined ? {} : { text: prepared.text }), ...(prepared.remark === undefined ? {} : { remark: prepared.remark }) }, deps.makeBlockId);
      if (body !== null) deps.docs.importUpdates(item.id, body.updates, at);
      deps.docs.materializer.run(item.id);
    }
    insertEvent(item.id, prepared, 'captured', caller, at);
    insertReceipt(item.id, prepared, 'created', caller, at);
    auditEvent(ctx, {
      event: 'savesphere.capture-received', actor, at, dedupeKey: `capture.received:${item.id}`,
      detail: { itemId: item.id, channel: prepared.channel, type: plan.type, files: found.length, textBytes: prepared.textBytes },
    });
    return { result: { itemId: item.id, key: prepared.key, channel: prepared.channel, outcome: 'created', duplicate: false }, replay: false };
  }

  /** Appends the dated "Captured again" block to the original's document. Returns whether anything was added. */
  function appendAgain(originalId: string, prepared: Prepared, touched: Touched, at: number): boolean {
    const hasBody = prepared.text !== undefined || prepared.remark !== undefined;
    if (!hasBody) return false;
    const type = (db.prepare('SELECT type FROM items WHERE id = ?').get(originalId) as { type: string }).type;
    if (type !== 'note' && type !== 'bookmark') return false;
    const parts = { ...(prepared.text === undefined ? {} : { text: prepared.text }), ...(prepared.remark === undefined ? {} : { remark: prepared.remark }) };
    const date = iso(at).slice(0, 10);
    for (const mode of ['markdown', 'plain'] as const) {
      const state = deps.docs.getState(originalId);
      const updates = planAppend(state.state, capturedAgainBlocks(parts, date, prepared.channel, mode), deps.makeBlockId, deps.docs.limits.stateBytes);
      if (updates === null) continue;
      if (updates.length === 0) return false;
      touched.docItemIds.add(originalId);
      for (const update of updates) deps.docs.applyUpdate(originalId, update, null);
      touched.appended = true;
      deps.docs.materializer.run(originalId);
      return true;
    }
    return false;
  }

  /** The kind of item a capture with a version key may become a version of: a single file (a `file` item) or text only (a `note`); anything else is never versioned. */
  function versionKindOf(prepared: Prepared, plan: Plan): 'file' | 'note' | undefined {
    if (prepared.versionKey === undefined) return undefined;
    if (plan.type === 'file') return 'file';
    if (plan.type === 'note' && prepared.files.length === 0) return 'note';
    return undefined;
  }

  function mapVersion(versionKey: string, itemId: string, at: number): void {
    db.prepare('INSERT OR REPLACE INTO capture_versions(version_key, item_id, created_at) VALUES(?, ?, ?)').run(versionKey, itemId, iso(at));
  }

  /** The item a version key names when it can take a new version of `kind`: live, of that kind (and, for a file, still holding its original). */
  function versionTarget(versionKey: string, kind: 'file' | 'note'): string | undefined {
    const row = db.prepare('SELECT i.id AS id, i.type AS type, i.trashed_at AS trashed FROM capture_versions v JOIN items i ON i.id = v.item_id WHERE v.version_key = ?').get(versionKey) as
      { id: string; type: string; trashed: string | null } | undefined;
    if (row === undefined || row.trashed !== null || row.type !== kind) return undefined;
    if (kind === 'file' && db.prepare("SELECT 1 FROM attachments WHERE item_id = ? AND role = 'original' AND trashed_at IS NULL").get(row.id) === undefined) return undefined;
    return row.id;
  }

  /** Whether the upload's bytes are the item's current original; when not, the upload becomes the new original and the earlier one stays as an attachment. */
  function versionFile(itemId: string, upload: CaptureUploadRecord, caller: CaptureCaller): boolean {
    const current = db.prepare("SELECT blob_sha256 FROM attachments WHERE item_id = ? AND role = 'original' AND trashed_at IS NULL").get(itemId) as { blob_sha256: string } | undefined;
    if (current !== undefined && upload.sha256 !== null && current.blob_sha256 === upload.sha256) return false;
    try {
      deps.attachments.addOriginalVersion(itemId, { uploadId: upload.id }, caller.actor, caller.principal);
      return true;
    } catch (error) {
      // The item holds the most files it may: the version is recorded without a new file (the service refuses before it writes anything).
      if (error instanceof SaveSphereError && error.code === 'limit-exceeded') return false;
      throw error;
    }
  }

  /**
   * The capture's text as a forward edit of the item's document (the history restore's pattern: the difference against the live document, stored as updates of at most 64 KiB, origin `restore`).
   * Block IDs of the live document are reused in order, so identical text is an exact no-op and a repeated head or tail keeps its blocks. A document that would pass the state ceiling stays as it is.
   */
  function versionNote(itemId: string, prepared: Prepared, touched: Touched, caller: CaptureCaller): boolean {
    const live = createNoteDoc();
    const target = createNoteDoc();
    try {
      Y.applyUpdate(live, deps.docs.getState(itemId).state);
      const liveIds = collectBlocks(contentFragment(live)).map((block) => blockIdOf(block.element)).filter((id): id is string => id !== undefined);
      const taken = new Set(liveIds);
      let next = 0;
      const fresh = deps.makeBlockId ?? randomBlockId;
      const makeId = (): string => {
        if (next < liveIds.length) return liveIds[next++]!;
        let id = fresh();
        while (taken.has(id)) id = fresh();
        return id;
      };
      let body: ReturnType<typeof buildCaptureBody>;
      try {
        body = buildCaptureBody({ ...(prepared.text === undefined ? {} : { text: prepared.text }), ...(prepared.remark === undefined ? {} : { remark: prepared.remark }) }, makeId, deps.docs.limits.stateBytes);
      } catch (error) {
        if (error instanceof SaveSphereError && error.code === 'limit-exceeded') return false;
        throw error;
      }
      if (body === null) return false;
      for (const update of body.updates) Y.applyUpdate(target, update);
      const planned = restoreAsBatchedForwardEdit(live, Y.encodeStateAsUpdate(target), RESTORE_TRANSACTION_BYTES, RESTORE_ORIGIN);
      if (!planned.changed || Y.encodeStateAsUpdate(live).byteLength > deps.docs.limits.stateBytes) return false;
      touched.docItemIds.add(itemId);
      for (const update of planned.updates) deps.docs.applyUpdate(itemId, update, null, { origin: 'restore' });
      touched.appended = true;
      deps.docs.materializer.run(itemId);
      deps.items.touchContent(itemId, caller.actor);
      return true;
    } finally {
      live.destroy();
      target.destroy();
    }
  }

  /** A capture of a watched file already known: a new version of its item (see the header). Never changes the inbox or the title. */
  function newVersion(itemId: string, kind: 'file' | 'note', prepared: Prepared, caller: CaptureCaller, found: CaptureUploadRecord[], touched: Touched, at: number): CaptureOutcome {
    const changed = kind === 'file' ? versionFile(itemId, found[0]!, caller) : versionNote(itemId, prepared, touched, caller);
    insertEvent(itemId, prepared, 'seen-again', caller, at);
    insertReceipt(itemId, prepared, 'seen-again', caller, at);
    auditEvent(ctx, {
      event: 'savesphere.capture-versioned', actor: caller.actor, at, dedupeKey: `capture.versioned:${ctx.newId()}`,
      detail: { itemId, channel: prepared.channel, type: kind, files: found.length, textBytes: prepared.textBytes, changed },
    });
    return { result: { itemId, key: prepared.key, channel: prepared.channel, outcome: 'seen-again', duplicate: false }, replay: false };
  }

  function seenAgain(prepared: Prepared, caller: CaptureCaller, originalId: string, via: CaptureDedupeKey['kind'], touched: Touched, at: number): CaptureOutcome {
    const { actor } = caller;
    insertEvent(originalId, prepared, 'seen-again', caller, at);
    deps.items.returnToInbox(originalId, 'duplicate', actor);
    const appended = appendAgain(originalId, prepared, touched, at);
    insertReceipt(originalId, prepared, 'seen-again', caller, at);
    auditEvent(ctx, {
      event: 'savesphere.capture-duplicate', actor, at, dedupeKey: `capture.duplicate:${ctx.newId()}`,
      detail: { itemId: originalId, channel: prepared.channel, via, appended, textBytes: prepared.textBytes },
    });
    return { result: { itemId: originalId, key: prepared.key, channel: prepared.channel, outcome: 'seen-again', duplicate: false }, replay: false };
  }

  function run(prepared: Prepared, caller: CaptureCaller, touched: Touched): CaptureOutcome {
    const receipt = db.prepare('SELECT item_id, channel, outcome FROM capture_receipts WHERE key = ?').get(storedKey(prepared, caller)) as { item_id: string; channel: string; outcome: CaptureReceiptOutcome } | undefined;
    if (receipt !== undefined) {
      return { result: { itemId: receipt.item_id, key: prepared.key, channel: receipt.channel as CaptureChannel, outcome: receipt.outcome, duplicate: true }, replay: true };
    }
    const at = ctx.now();
    const found = resolveUploads(prepared, caller.principal);
    const plan = planOf(prepared);
    const versionKind = versionKindOf(prepared, plan);
    if (prepared.versionKey !== undefined && versionKind !== undefined) {
      const target = versionTarget(prepared.versionKey, versionKind);
      if (target !== undefined) {
        const versioned = newVersion(target, versionKind, prepared, caller, found, touched, at);
        deps.hooks?.beforeCommit?.();
        return versioned;
      }
    }
    const dedupe = dedupeKeyOf(plan, found);
    const original = dedupe === null ? undefined : findOriginal(dedupe);
    let outcome: CaptureOutcome;
    if (original !== undefined && dedupe !== null) {
      outcome = seenAgain(prepared, caller, original, dedupe.kind, touched, at);
    } else {
      outcome = createNew(prepared, caller, found, plan, touched, at);
      if (prepared.versionKey !== undefined && versionKind !== undefined) mapVersion(prepared.versionKey, outcome.result.itemId, at);
    }
    deps.hooks?.beforeCommit?.();
    return outcome;
  }

  /** A refused capture is audited in a transaction of its own (the capture's transaction rolled back, and took its audit row with it). Identifiers and the closed reason only. */
  function auditRefusal(envelope: CaptureEnvelope, caller: CaptureCaller, error: SaveSphereError): void {
    try {
      commit(ctx, () => {
        const at = ctx.now();
        auditEvent(ctx, {
          event: 'savesphere.capture-refused', outcome: 'denied', actor: caller.actor, at, dedupeKey: `capture.refused:${ctx.newId()}`,
          detail: { channel: isCaptureChannel(envelope?.channel) ? envelope.channel : 'unknown', reason: error.code },
        });
      });
    } catch { /* auditing a refusal never changes the answer */ }
  }

  return {
    capture(envelope, caller) {
      let prepared: Prepared;
      try {
        prepared = prepare(envelope);
      } catch (error) {
        if (error instanceof SaveSphereError && AUDITED_REFUSALS.has(error.code)) auditRefusal(envelope, caller, error);
        throw error;
      }
      const touched: Touched = { docItemIds: new Set(), appended: false, newBookmarks: [], created: [] };
      try {
        const outcome = commit(ctx, () => run(prepared, caller, touched));
        if (touched.appended) deps.docs.flushEvents();
        for (const itemId of touched.newBookmarks) {
          try { deps.onBookmarkCreated?.(itemId); } catch { /* the bookmark stays pending; the sweep queues it later */ }
        }
        if (touched.created.length > 0) {
          for (const listener of capturedListeners) {
            try { listener(touched.created); } catch { /* a listener never changes the capture's answer */ }
          }
        }
        return outcome;
      } catch (error) {
        for (const id of touched.docItemIds) deps.docs.evict(id);
        if (error instanceof SaveSphereError && AUDITED_REFUSALS.has(error.code)) auditRefusal(envelope, caller, error);
        throw error;
      }
    },

    onCaptured(listener) { capturedListeners.push(listener); },

    resolveFinalUrl(itemId, finalUrl, actor) {
      const normalized = normalizeUrl(finalUrl);
      if (normalized === null) return { folded: false };
      return commit(ctx, (): FinalUrlOutcome => {
        const mine = db.prepare('SELECT b.normalized_url AS normalized, i.trashed_at AS trashed FROM bookmarks b JOIN items i ON i.id = b.item_id WHERE b.item_id = ?').get(itemId) as { normalized: string; trashed: string | null } | undefined;
        if (mine === undefined || mine.trashed !== null || mine.normalized === normalized) return { folded: false };
        const original = (db.prepare('SELECT b.item_id AS id FROM bookmarks b JOIN items i ON i.id = b.item_id WHERE b.normalized_url = ? AND b.item_id <> ? AND i.trashed_at IS NULL ORDER BY i.created_at, i.id LIMIT 1')
          .get(normalized, itemId) as { id: string } | undefined)?.id;
        if (original === undefined) {
          db.prepare('UPDATE bookmarks SET normalized_url = ? WHERE item_id = ?').run(normalized, itemId);
          feedBookmark(ctx, itemId);
          return { folded: false };
        }
        const at = ctx.now();
        const first = db.prepare("SELECT channel, source, device_id, client_at FROM capture_events WHERE item_id = ? AND kind = 'captured' ORDER BY at, id LIMIT 1").get(itemId) as
          { channel: string; source: string | null; device_id: string | null; client_at: string | null } | undefined;
        const channel = first?.channel ?? 'unknown';
        // The capture that made the new item is now known to be a repeat of the original: record it there, with a key of its own (the event key is unique and derived, never a client's key).
        db.prepare('INSERT OR IGNORE INTO capture_events(id, item_id, key, kind, channel, source, device_id, client_at, at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(ctx.newId(), original, createHash('sha256').update(`final-url:${itemId}`).digest('hex'), 'seen-again', channel, first?.source ?? null, first?.device_id ?? null, first?.client_at ?? null, iso(at));
        deps.items.returnToInbox(original, 'duplicate', actor);
        db.prepare("UPDATE capture_receipts SET item_id = ?, outcome = 'seen-again' WHERE item_id = ?").run(original, itemId);
        deps.items.trash(itemId, actor);
        auditEvent(ctx, {
          event: 'savesphere.capture-duplicate', actor, at, dedupeKey: `capture.duplicate:${ctx.newId()}`,
          detail: { itemId: original, channel, via: 'final-url', appended: false, textBytes: 0 },
        });
        return { folded: true, originalId: original };
      });
    },
  };
}
