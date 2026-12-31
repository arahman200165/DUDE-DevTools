import { ATTACHMENTS_PER_ITEM_MAX, isAttachmentRole } from '@dude-devtools/savesphere';
import type { AttachmentRecord, AttachmentRole } from '@dude-devtools/savesphere';
import { addBlobRef, recordBlob, removeOwnerBlobRefs } from '../blobs/registry.js';
import { UploadAttachError, attachUploadBlob } from '../uploads/attach.js';
import { sanitizeUploadMime, sanitizeUploadName } from '../uploads/upload-service.js';
import { appendFeed } from './change-feed.js';
import { SaveSphereError, auditEvent, commit, deviceIdOf, iso } from './context.js';
import type { SaveSphereActor, SaveSphereContext } from './context.js';
import type { CreateItemInput, ItemView, ItemsService } from './items-service.js';
import { markAttachmentThreads } from './sharing/comment-service.js';

/**
 * Attachments (32-SS2, Milestone 868, PD-156, PD-158, PD-167, PD-174). An attachment is a named, typed reference from an item to a blob that a COMPLETED
 * upload of the same owner put in the content-addressed store (`uploads/attach.ts` swaps the upload's blob reference for the attachment's, in the same
 * transaction, so the blob is never unreferenced in between and nothing is copied). A File item holds exactly one, its `original`, which is created with the
 * item or later (once); a note holds any number of `attachment`s. The other pairing is refused, so the list of a file is always its one file.
 *
 * Soft remove only: `trash` and `restore` move `trashed_at` and the attachment's revision and write a feed row; nothing here deletes an attachment or
 * releases its blob reference (PD-167: deletion happens only through the previewed purge of Milestone 874, which calls `releaseItemBlobRefs` first and
 * then lets the item's cascade remove the rows). An `original` cannot be trashed alone: it leaves with its item. Adding, trashing and restoring all need a
 * LIVE item (a trashed item is restored first); this is the owner's own action on the Hub, and the offline-edit rule of PD-159 does not arise because a
 * replica cannot attach in this phase (PD-174: Android views and downloads only).
 *
 * Every mutation is one transaction: the row, its `change_feed` row (an `attachment` upsert at the attachment's revision), the item's `updated_at`, and its
 * audit row (`savesphere.attachment-*`: ids, the role and the size, never the name or the type), then one drain. A name is display data (the upload
 * sanitizer: control and bidirectional-override characters go, directories are dropped, 255 characters), never a path.
 */
export interface AddAttachmentInput {
  /** A completed upload of the same principal. */
  uploadId: string;
  /** Defaults to the name the upload recorded; one of the two is required. */
  name?: string;
  /** Defaults to the upload's media type, then `application/octet-stream`; parameters are dropped. */
  mediaType?: string;
  /** Default: `original` on a file, `attachment` on a note. */
  role?: AttachmentRole;
}

export interface CreateFileItemInput extends Omit<CreateItemInput, 'type'> {
  file: Omit<AddAttachmentInput, 'role'>;
}

/** A blob a Hub job already put in the blob store (`BlobStore.put`), to be attached as a file of an item (the archive job of Milestone 897). */
export interface AddStoredBlobInput {
  sha256: string;
  size: number;
  /** `BlobStore.put`'s `created`: false for a dedupe hit. */
  created: boolean;
  /** A display name (sanitised like an upload's) and a media type. */
  name: string;
  mediaType: string;
  role: AttachmentRole;
  /**
   * Milestone 912 (the import framework, PD-204): on a FILE item, `original` is allowed (a note too large to build is stored as a file whose original is its Markdown). With `replaceOriginal`, a file item that
   * already has an original keeps it as an ordinary attachment and this blob becomes the new original (a new version, like `addOriginalVersion` for an upload).
   */
  replaceOriginal?: boolean;
}

export type AttachmentPrincipal = { kind: string; id: string };

export interface ListAttachmentsOptions {
  /** Default `false`: the trash is hidden. `true` lists only trashed attachments, `'any'` both. */
  trashed?: boolean | 'any';
}

export interface AttachmentsService {
  /** Adopts a completed upload as the item's attachment (or, on a file without one, its original). */
  add(itemId: string, input: AddAttachmentInput, actor: SaveSphereActor, principal: AttachmentPrincipal): AttachmentRecord;
  /**
   * Attaches a blob a Hub job stored itself (no upload session): records the blob, adds the attachment's own reference and the row in one transaction, like `add`. The item must be a live
   * `bookmark` or `note` for `attachment`, and a `bookmark` for `original` (a bookmark's original is the archived video; one per item, `exists` when it already has one).
   */
  addStoredBlob(itemId: string, input: AddStoredBlobInput, actor: SaveSphereActor): AttachmentRecord;
  /** Creates a File item and its original in one transaction; a refusal of either leaves neither. The title defaults to the file name. */
  createFileItem(input: CreateFileItemInput, actor: SaveSphereActor, principal: AttachmentPrincipal): { item: ItemView; attachment: AttachmentRecord };
  /**
   * A new version of a File item's file (a watched file saved again, Milestone 910, PD-185): in the CALLER's transaction, the current `original` becomes an ordinary `attachment` (revision bumped, a feed
   * row, nothing deleted: its blob keeps its reference) and the completed upload becomes the new `original`, so the earlier bytes stay on the item. The title is unchanged. `invalid` on anything but a
   * live file item, `limit-exceeded` (before any write) when the item already holds the most files it may. Never use it for a normal add: `add` keeps the one-file rule of a File item.
   */
  addOriginalVersion(itemId: string, input: Omit<AddAttachmentInput, 'role'>, actor: SaveSphereActor, principal: AttachmentPrincipal): AttachmentRecord;
  get(id: string): AttachmentRecord | undefined;
  /** The item's attachments, oldest first. */
  list(itemId: string, options?: ListAttachmentsOptions): AttachmentRecord[];
  /**
   * Registers a listener for every `original` stored on a FILE item (Milestone 917, PD-198): a capture, an upload, a watched file, an import commit or a new version of the file. It runs inside the
   * transaction that stored it, so what it queues is undone with it, and a listener that throws never fails the storing (the error is swallowed). The text-extraction job is queued through it.
   */
  onOriginalStored(listener: (event: { itemId: string; attachmentId: string; sha256: string }) => void): void;
  /**
   * Registers a listener for every `attachment` stored on a NOTE (32-SS4, Milestone 986, PD-230 amending PD-198): a file added to a note, a scan, a mail attachment. Same rules as `onOriginalStored`: it runs inside the
   * transaction that stored it and a listener that throws never fails the storing. The text-extraction job (and through it recognition) is queued through it.
   */
  onNoteAttachmentStored(listener: (event: { itemId: string; attachmentId: string; sha256: string }) => void): void;
  /** Soft remove (an `original` is refused). Already trashed is a no-op. */
  trash(itemId: string, attachmentId: string, actor: SaveSphereActor): AttachmentRecord;
  /** Undo a trash. Not trashed is a no-op. */
  restore(itemId: string, attachmentId: string, actor: SaveSphereActor): AttachmentRecord;
  /**
   * The attachment that makes a blob servable, a live one before a trashed one and the oldest first; undefined when no attachment references the hash (then
   * `GET /blobs/:sha` is 404, whatever the store holds).
   */
  findByBlob(sha256: string): AttachmentRecord | undefined;
  /**
   * For the purge (Milestone 874): releases the blob reference of every attachment an item holds (live or trashed), so the blobs start their grace period.
   * It does not delete the rows; the purge removes the item and the cascade takes them. Run it in the purge's transaction. Returns how many references went.
   */
  releaseItemBlobRefs(itemId: string): number;
}

interface AttachmentRow {
  id: string;
  item_id: string;
  blob_sha256: string;
  name: string;
  media_type: string;
  size: number;
  role: AttachmentRole;
  trashed_at: string | null;
  revision: number;
  created_at: string;
}

const COLUMNS = 'id, item_id, blob_sha256, name, media_type, size, role, trashed_at, revision, created_at';

const toRecord = (row: AttachmentRow): AttachmentRecord => ({
  id: row.id, itemId: row.item_id, sha256: row.blob_sha256, name: row.name, mediaType: row.media_type, size: Number(row.size), role: row.role,
  trashedAt: row.trashed_at, revision: row.revision, createdAt: row.created_at,
});

export function createAttachmentsService(ctx: SaveSphereContext, deps: { items: Pick<ItemsService, 'get' | 'create' | 'touchContent'> }): AttachmentsService {
  const { db } = ctx;
  const { items } = deps;
  const originalListeners: Array<(event: { itemId: string; attachmentId: string; sha256: string }) => void> = [];
  const noteAttachmentListeners: Array<(event: { itemId: string; attachmentId: string; sha256: string }) => void> = [];
  function originalStored(itemType: string, role: AttachmentRole, itemId: string, attachmentId: string, sha256: string): void {
    const listeners = role === 'original' && itemType === 'file' ? originalListeners : role === 'attachment' && itemType === 'note' ? noteAttachmentListeners : undefined;
    if (listeners === undefined) return;
    for (const listener of listeners) {
      try { listener({ itemId, attachmentId, sha256 }); } catch { /* a hook never fails the storing */ }
    }
  }

  const rowOf = (id: string): AttachmentRow | undefined => db.prepare(`SELECT ${COLUMNS} FROM attachments WHERE id = ?`).get(id) as AttachmentRow | undefined;

  function requireOwnRow(itemId: string, attachmentId: string): AttachmentRow {
    const row = db.prepare(`SELECT ${COLUMNS} FROM attachments WHERE id = ? AND item_id = ?`).get(attachmentId, itemId) as AttachmentRow | undefined;
    if (row === undefined) throw new SaveSphereError('not-found', 'That attachment does not exist.');
    return row;
  }

  function requireLiveItem(itemId: string): ItemView {
    const item = items.get(itemId);
    if (item === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
    if (item.trashedAt !== null) throw new SaveSphereError('invalid', 'Restore the item before changing its files.');
    return item;
  }

  /** The display name and media type of a file: what the caller said, else what the upload recorded. Refuses an unknown upload. */
  function describeSource(source: Omit<AddAttachmentInput, 'role'>): { name: string; mediaType: string } {
    const upload = db.prepare('SELECT name, mime FROM uploads WHERE id = ?').get(source.uploadId) as { name: string | null; mime: string | null } | undefined;
    if (upload === undefined) throw new SaveSphereError('not-found', 'That upload does not exist.');
    const name = sanitizeUploadName(source.name) ?? upload.name;
    if (name === null) throw new SaveSphereError('invalid', 'A file needs a name.');
    let mediaType = upload.mime;
    if (source.mediaType !== undefined) {
      const given = sanitizeUploadMime(source.mediaType);
      if (given === undefined) throw new SaveSphereError('invalid', 'The media type is not valid.');
      mediaType = given ?? upload.mime;
    }
    return { name, mediaType: mediaType ?? 'application/octet-stream' };
  }

  function attach(uploadId: string, attachmentId: string, at: number, principal: AttachmentPrincipal): { sha256: string; size: number } {
    try {
      return attachUploadBlob(db, uploadId, 'attachment', attachmentId, at, principal);
    } catch (error) {
      if (!(error instanceof UploadAttachError)) throw error;
      // Another principal's upload is indistinguishable from none: the answer never confirms that an upload exists.
      if (error.code === 'not-complete') throw new SaveSphereError('upload-not-complete', 'That upload has not finished.');
      throw new SaveSphereError('not-found', 'That upload does not exist.');
    }
  }

  function adopt(
    item: Pick<ItemView, 'id' | 'type'>, source: Omit<AddAttachmentInput, 'role'>, wanted: AttachmentRole | undefined,
    actor: SaveSphereActor, principal: AttachmentPrincipal, touch: boolean,
  ): AttachmentRecord {
    if (wanted !== undefined && !isAttachmentRole(wanted)) throw new SaveSphereError('invalid', 'The role must be original or attachment.');
    const role: AttachmentRole = wanted ?? (item.type === 'file' ? 'original' : 'attachment');
    if (item.type === 'file' && role !== 'original') throw new SaveSphereError('invalid', 'A file item holds only its own file.');
    if (item.type === 'note' && role !== 'attachment') throw new SaveSphereError('invalid', 'A note holds attachments, not an original file.');
    const { name, mediaType } = describeSource(source);
    // Attaching the same bytes under the same name again (Milestone 1089) answers the attachment already there: a client whose answer was lost uploads and attaches once more. A guest and the owner never share one.
    const same = db.prepare(
      `SELECT a.id AS id FROM attachments a JOIN uploads u ON u.id = ? AND u.blob_sha256 = a.blob_sha256
       WHERE a.item_id = ? AND a.role = ? AND a.name = ? AND a.trashed_at IS NULL
         AND (SELECT g.guest_id FROM guest_attachments g WHERE g.attachment_id = a.id) IS ?`,
    ).get(source.uploadId, item.id, role, name, actor.kind === 'guest' ? actor.id ?? '' : null) as { id: string } | undefined;
    if (same !== undefined) {
      attach(source.uploadId, same.id, ctx.now(), principal);
      return toRecord(rowOf(same.id)!);
    }
    const held = Number((db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE item_id = ?').get(item.id) as { n: number }).n);
    if (held >= ATTACHMENTS_PER_ITEM_MAX) throw new SaveSphereError('limit-exceeded', 'The item already holds the most files it may.');
    if (role === 'original' && (db.prepare("SELECT 1 FROM attachments WHERE item_id = ? AND role = 'original'").get(item.id) !== undefined)) {
      throw new SaveSphereError('exists', 'That file item already has its file.');
    }

    const id = ctx.newId();
    const at = ctx.now();
    const adopted = attach(source.uploadId, id, at, principal);
    db.prepare(
      `INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, revision, created_at, created_by_device)
       VALUES(?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(id, item.id, adopted.sha256, name, mediaType, adopted.size, role, iso(at), deviceIdOf(actor));
    appendFeed(db, { kind: 'attachment', id, op: 'upsert', revision: 1, at, deviceId: deviceIdOf(actor) });
    // Recorded before the stored-file listeners run, which skip the AI work of a guest's file (Milestone 1069).
    if (actor.kind === 'guest') db.prepare('INSERT INTO guest_attachments(attachment_id, guest_id, added_at) VALUES(?, ?, ?)').run(id, actor.id ?? '', iso(at));
    if (touch) items.touchContent(item.id, actor, iso(at));
    auditEvent(ctx, { event: 'savesphere.attachment-added', actor, at, dedupeKey: `attachment.added:${id}`, detail: { itemId: item.id, attachmentId: id, role, size: adopted.size } });
    originalStored(item.type, role, item.id, id, adopted.sha256);
    return toRecord(rowOf(id)!);
  }

  function setTrashed(itemId: string, attachmentId: string, trashed: boolean, actor: SaveSphereActor): AttachmentRecord {
    return commit(ctx, () => {
      const row = requireOwnRow(itemId, attachmentId);
      if ((row.trashed_at !== null) === trashed) return toRecord(row);
      if (trashed && row.role === 'original') throw new SaveSphereError('invalid', 'A file item\'s own file leaves with the item: move the item to the trash.');
      requireLiveItem(itemId);
      const at = ctx.now();
      const revision = row.revision + 1;
      db.prepare('UPDATE attachments SET trashed_at = ?, revision = ? WHERE id = ?').run(trashed ? iso(at) : null, revision, attachmentId);
      markAttachmentThreads(db, attachmentId, trashed, at);
      appendFeed(db, { kind: 'attachment', id: attachmentId, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
      items.touchContent(itemId, actor, iso(at));
      const event = trashed ? 'savesphere.attachment-trashed' : 'savesphere.attachment-restored';
      auditEvent(ctx, { event, actor, at, dedupeKey: `${event}:${attachmentId}:${revision}`, detail: { itemId, attachmentId, size: Number(row.size) } });
      return toRecord(rowOf(attachmentId)!);
    });
  }

  return {
    add(itemId, input, actor, principal) {
      return commit(ctx, () => adopt(requireLiveItem(itemId), input, input.role, actor, principal, true));
    },

    createFileItem(input, actor, principal) {
      const { file, ...rest } = input;
      return commit(ctx, () => {
        // Resolve the file first so a bad upload refuses before the item exists (the transaction would undo it anyway).
        const described = describeSource(file);
        const item = items.create({ ...rest, type: 'file', title: rest.title ?? described.name }, actor);
        const attachment = adopt(item, file, 'original', actor, principal, false);
        return { item: items.get(item.id)!, attachment };
      });
    },

    addStoredBlob(itemId, input, actor) {
      return commit(ctx, () => {
        const item = requireLiveItem(itemId);
        if (item.type === 'file' && input.role !== 'original') throw new SaveSphereError('invalid', 'A file item holds only its own file.');
        if (input.role === 'original' && item.type !== 'bookmark' && item.type !== 'file') throw new SaveSphereError('invalid', 'Only a bookmark or a file item holds a stored original.');
        const heldOriginal = input.role === 'original' ? db.prepare("SELECT id, revision FROM attachments WHERE item_id = ? AND role = 'original'").get(itemId) as { id: string; revision: number } | undefined : undefined;
        if (heldOriginal !== undefined && !(input.replaceOriginal === true && item.type === 'file')) throw new SaveSphereError('exists', 'That item already has its original.');
        if (Number((db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE item_id = ?').get(itemId) as { n: number }).n) >= ATTACHMENTS_PER_ITEM_MAX) throw new SaveSphereError('limit-exceeded', 'The item already holds the most files it may.');
        const name = sanitizeUploadName(input.name);
        const mediaType = sanitizeUploadMime(input.mediaType);
        if (name === null || mediaType === null || mediaType === undefined) throw new SaveSphereError('invalid', 'The file needs a valid name and media type.');
        const id = ctx.newId();
        const at = ctx.now();
        if (heldOriginal !== undefined) {
          const revision = heldOriginal.revision + 1;
          db.prepare("UPDATE attachments SET role = 'attachment', revision = ? WHERE id = ?").run(revision, heldOriginal.id);
          appendFeed(db, { kind: 'attachment', id: heldOriginal.id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
        }
        recordBlob(db, { sha256: input.sha256, size: input.size, now: at, created: input.created });
        addBlobRef(db, { sha256: input.sha256, ownerKind: 'attachment', ownerId: id, now: at });
        db.prepare(
          `INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, revision, created_at, created_by_device)
           VALUES(?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        ).run(id, itemId, input.sha256, name, mediaType, input.size, input.role, iso(at), deviceIdOf(actor));
        appendFeed(db, { kind: 'attachment', id, op: 'upsert', revision: 1, at, deviceId: deviceIdOf(actor) });
        items.touchContent(itemId, actor, iso(at));
        auditEvent(ctx, { event: 'savesphere.attachment-added', actor, at, dedupeKey: `attachment.added:${id}`, detail: { itemId, attachmentId: id, role: input.role, size: input.size } });
        originalStored(item.type, input.role, itemId, id, input.sha256);
        return toRecord(rowOf(id)!);
      });
    },

    addOriginalVersion(itemId, input, actor, principal) {
      return commit(ctx, () => {
        const item = requireLiveItem(itemId);
        if (item.type !== 'file') throw new SaveSphereError('invalid', 'Only a file item has versions of its file.');
        const current = db.prepare("SELECT id, revision FROM attachments WHERE item_id = ? AND role = 'original'").get(itemId) as { id: string; revision: number } | undefined;
        if (current === undefined) throw new SaveSphereError('not-found', 'That file item has no file to replace.');
        // Refuse before the first write: the capture service answers this one by recording the version without a new file, and nothing may be half done.
        if (Number((db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE item_id = ?').get(itemId) as { n: number }).n) >= ATTACHMENTS_PER_ITEM_MAX) {
          throw new SaveSphereError('limit-exceeded', 'The item already holds the most files it may.');
        }
        const at = ctx.now();
        const revision = current.revision + 1;
        db.prepare("UPDATE attachments SET role = 'attachment', revision = ? WHERE id = ?").run(revision, current.id);
        appendFeed(db, { kind: 'attachment', id: current.id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
        return adopt(item, input, 'original', actor, principal, true);
      });
    },

    get: (id) => {
      const row = rowOf(id);
      return row === undefined ? undefined : toRecord(row);
    },

    list(itemId, options = {}) {
      const trashed = options.trashed ?? false;
      const where = trashed === 'any' ? '' : trashed ? ' AND trashed_at IS NOT NULL' : ' AND trashed_at IS NULL';
      return (db.prepare(`SELECT ${COLUMNS} FROM attachments WHERE item_id = ?${where} ORDER BY created_at, id`).all(itemId) as unknown as AttachmentRow[]).map(toRecord);
    },

    onOriginalStored(listener) { originalListeners.push(listener); },
    onNoteAttachmentStored(listener) { noteAttachmentListeners.push(listener); },

    trash: (itemId, attachmentId, actor) => setTrashed(itemId, attachmentId, true, actor),
    restore: (itemId, attachmentId, actor) => setTrashed(itemId, attachmentId, false, actor),

    findByBlob(sha256) {
      const row = db.prepare(`SELECT ${COLUMNS} FROM attachments WHERE blob_sha256 = ? ORDER BY (trashed_at IS NOT NULL), created_at, id LIMIT 1`).get(sha256) as AttachmentRow | undefined;
      return row === undefined ? undefined : toRecord(row);
    },

    releaseItemBlobRefs(itemId) {
      const now = ctx.now();
      let released = 0;
      for (const { id } of db.prepare('SELECT id FROM attachments WHERE item_id = ?').all(itemId) as unknown as Array<{ id: string }>) {
        released += removeOwnerBlobRefs(db, 'attachment', id, now);
      }
      return released;
    },
  };
}
