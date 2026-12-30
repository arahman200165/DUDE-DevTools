import { SHARING_LIMITS, itemTypeRowId } from '@dude-devtools/savesphere';
import type { PropertyKind, SelectOption, ShareAction } from '@dude-devtools/savesphere';
import type {
  SaveSphereGuestAttachment, SaveSphereGuestEditableProperty, SaveSphereGuestItem, SaveSphereGuestItemsResponse, SaveSphereGuestNotebook,
  SaveSphereGuestPropertyUpdateRequest, SaveSphereGuestTask, SaveSphereGuestTaskUpdateRequest,
} from '@dude-devtools/contracts/hub';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor } from '../context.js';
import type { DocStore } from '../docs/doc-store.js';
import type { NotesServices } from '../index.js';
import { clearedRevision, loadLiveDefs, readPropertyValues, readStoredValue } from '../structure/store.js';
import { createGrantResolver } from './grant-resolver.js';
import type { GuestAccess } from './grant-resolver.js';
import { guestAttachmentList } from './guest-files.js';
import { markGuestAttachment, markGuestName, markGuestProperties, markGuestTitle, propertyRevisions } from './provenance.js';
import type { GuestAuthor } from './provenance.js';
import { describeGuestItem, guestItemPage, guestTask } from './guest-read-model.js';

/**
 * What a guest changes outside documents (32-SS6, Milestone 1069, PD-274): the owner's own services, called as the guest after the ONE grant resolver has allowed it. A refusal is `not-found` whether the
 * thing does not exist, is not shared or the capability is missing. A guest never purges, never creates a top-level notebook, never changes sharing and never files anything outside their share; their
 * changes never triage the inbox, pin a field or make an unresolved link resolve (`context.ts`).
 *
 * Task work (Milestone 1070) is the owner's task service and property write path: a recurring task stays one item and advances in the owner's time zone, and the owner's derived reminders follow the task.
 */
export const GUEST_WRITES_PER_HOUR = 300;
export const GUEST_ACTIVITY_MAX = 10_000;
/** Stored values read per select property to find the option names a guest can already see (Milestone 1071). */
export const GUEST_OPTION_SCAN_MAX = 2_000;
const HOUR_MS = 60 * 60 * 1000;

/** At most `GUEST_WRITES_PER_HOUR` changes per guest and hour, so one guest cannot push security events out of the audit log (PD-281). `take` answers 0, or the seconds to wait. */
export function createGuestWriteBudget(now: () => number): { take(guestId: string): number } {
  const budgets = new Map<string, { since: number; used: number }>();
  return {
    take(guestId) {
      const at = now();
      let budget = budgets.get(guestId);
      if (budget === undefined || at - budget.since >= HOUR_MS) budgets.set(guestId, budget = { since: at, used: 0 });
      if (budget.used >= GUEST_WRITES_PER_HOUR) return Math.max(1, Math.ceil((budget.since + HOUR_MS - at) / 1000));
      budget.used += 1;
      return 0;
    },
  };
}

const notFound = (): never => { throw new SaveSphereError('not-found', 'Not found.'); };
const invalid = (): never => { throw new SaveSphereError('invalid', 'The request is not valid.'); };

/** Task fields are task work (their own capability and routes). */
const isTaskProperty = (id: string): boolean => id.startsWith('builtin:task:');
const optionsOf = (config: unknown): SelectOption[] => (config as { options?: SelectOption[] }).options ?? [];

export function createGuestActions(options: { services: NotesServices; now: () => number }) {
  const { services } = options;
  const { ctx, items, collections, tags, attachments, structure } = services;
  const { db } = ctx;

  const access = (guestId: string, trashed = false): GuestAccess => createGrantResolver({ db, now: options.now, engine: () => structure }).access(guestId, { trashed });
  const actorOf = (guestId: string): SaveSphereActor => ({ kind: 'guest', id: guestId });
  /** The resolver's answer for one item and capability, else `not-found`. */
  const require = (granted: GuestAccess, itemId: string, action: ShareAction): void => { if (!granted.can(itemId, action)) notFound(); };
  const described = (guestId: string, itemId: string): SaveSphereGuestItem => describeGuestItem(db, access(guestId), itemId)?.item ?? notFound();
  const typeOf = (itemId: string): { type: string; typeId: string | null } => {
    const row = db.prepare('SELECT type, type_id FROM items WHERE id = ?').get(itemId) as { type: string; type_id: string | null } | undefined;
    return row === undefined ? notFound() : { type: row.type, typeId: row.type_id };
  };

  /** Who a change is recorded for (PD-280): the shares that reach the item as it is now. */
  const authorOf = (guestId: string, itemId: string): GuestAuthor => ({ guestId, shares: access(guestId).shareIdsOfItem(itemId) });
  const notebookAuthor = (guestId: string, notebookId: string): GuestAuthor => ({ guestId, shares: access(guestId).shareIdsOfNotebook(notebookId) });

  /** Runs a property or task change and records the values it wrote as the guest's. */
  function markedValues<T>(guestId: string, itemId: string, change: () => T): T {
    const author = authorOf(guestId, itemId);
    const before = propertyRevisions(db, itemId);
    const result = change();
    markGuestProperties(db, itemId, before, author);
    return result;
  }

  /** Runs a change and names the guest on every metadata revision it made of the item. */
  function attributed<T>(guestId: string, itemId: string, change: () => T): T {
    const before = (db.prepare('SELECT COALESCE(MAX(revision), 0) AS n FROM item_revisions WHERE item_id = ?').get(itemId) as { n: number }).n;
    const result = change();
    db.prepare('UPDATE item_revisions SET guest_id = ? WHERE item_id = ? AND revision > ?').run(guestId, itemId, before);
    return result;
  }

  /** The activity row and the `guest.*` audit event of one change (ids and counts only). Call inside the change's transaction. */
  function record(
    guestId: string, event: 'guest.item-created' | 'guest.item-trashed' | 'guest.item-moved' | 'guest.item-restored' | 'guest.item-updated', action: string,
    target: { itemId?: string; collectionId?: string }, detail: Record<string, string | number> = {},
  ): void {
    const at = ctx.now();
    db.prepare('INSERT INTO guest_activity(guest_id, item_id, collection_id, action, at) VALUES(?, ?, ?, ?, ?)').run(guestId, target.itemId ?? null, target.collectionId ?? null, action, iso(at));
    db.prepare('DELETE FROM guest_activity WHERE seq <= (SELECT MAX(seq) FROM guest_activity) - ?').run(GUEST_ACTIVITY_MAX);
    auditEvent(ctx, { event, actor: actorOf(guestId), at, dedupeKey: `${event}:${ctx.newId()}`, detail: { ...target, action, ...detail } });
  }

  const notebookOf = (id: string): SaveSphereGuestNotebook => {
    const row = db.prepare('SELECT id, name, parent_id FROM collections WHERE id = ?').get(id) as { id: string; name: string; parent_id: string | null };
    return { id: row.id, name: row.name, parentId: row.parent_id };
  };

  // ---- properties ------------------------------------------------------------------------------------------------------------------------

  const editableDefs = (itemId: string) => {
    const { type, typeId } = typeOf(itemId);
    const typeRowId = itemTypeRowId({ type, typeId });
    // Computed values are never stored, so they are not edited (the item read tells them).
    return typeRowId === null ? [] : loadLiveDefs(db, typeRowId).filter((def) => def.kind !== 'formula' && def.kind !== 'rollup' && !isTaskProperty(def.id));
  };
  type Def = ReturnType<typeof editableDefs>[number];

  /** The option names in use on items this guest reads (Milestone 1071). The option list itself is never told. */
  function seenOptions(granted: GuestAccess, def: Def): string[] {
    const all = optionsOf(def.config);
    const seen = new Set<unknown>();
    for (const stored of readPropertyValues(db, def.id, def.kind as PropertyKind).slice(0, GUEST_OPTION_SCAN_MAX)) {
      const ids = (Array.isArray(stored.value) ? stored.value : [stored.value]) as unknown[];
      if (ids.every((id) => seen.has(id)) || granted.item(stored.itemId) === null) continue;
      for (const id of ids) seen.add(id);
    }
    return all.filter((option) => seen.has(option.id)).map((option) => option.name);
  }

  function propertyOf(granted: GuestAccess, itemId: string, def: Def): SaveSphereGuestEditableProperty {
    const stored = readStoredValue(db, itemId, def.id, def.kind as PropertyKind);
    const head = {
      propertyId: def.id, name: def.name, kind: def.kind as PropertyKind, revision: stored?.revision ?? clearedRevision(db, itemId, def.id),
      ...(def.kind === 'select' || def.kind === 'multi-select' ? { options: seenOptions(granted, def) } : {}),
    };
    const value = stored?.value;
    if (value === undefined) return { ...head, value: null, ...(def.kind === 'relation' ? { related: [] } : {}) };
    const nameOf = (id: unknown): string | undefined => optionsOf(def.config).find((option) => option.id === id)?.name;
    if (def.kind === 'relation') {
      const related = (value as string[]).map((id) => {
        const title = granted.item(id) === null ? undefined : (db.prepare('SELECT title FROM items WHERE id = ?').get(id) as { title: string } | undefined)?.title;
        return title === undefined ? { private: true as const } : { itemId: id, title };
      });
      return { ...head, value: null, related };
    }
    if (def.kind === 'select') return { ...head, value: nameOf(value) ?? null };
    if (def.kind === 'multi-select') return { ...head, value: (value as string[]).flatMap((id) => nameOf(id) ?? []) };
    return { ...head, value };
  }

  /** The stored form of a value a guest sent. */
  function incoming(granted: GuestAccess, itemId: string, def: Def, value: SaveSphereGuestPropertyUpdateRequest['value']): unknown {
    const optionId = (name: unknown): string => optionsOf(def.config).find((option) => option.name === name)?.id ?? invalid();
    if (def.kind === 'select') return value === null ? null : optionId(value);
    if (def.kind === 'multi-select') {
      if (value === null) return null;
      if (!Array.isArray(value)) return invalid();
      return value.length === 0 ? null : value.map(optionId);
    }
    if (def.kind === 'relation') {
      if (value !== null && !Array.isArray(value)) return invalid();
      const wanted = value ?? [];
      // An id that does not exist and one that is not shared are refused alike.
      if (wanted.some((id) => granted.item(id) === null)) return invalid();
      // What the guest cannot read is not theirs to remove. A target that was purged has nothing left to keep.
      const stored = (readStoredValue(db, itemId, def.id, 'relation')?.value ?? []) as string[];
      const kept = stored.filter((id) => granted.item(id) === null && db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(id) !== undefined);
      const next = [...wanted, ...kept];
      return next.length === 0 ? null : next;
    }
    return value;
  }

  // ---- task work ---------------------------------------------------------------------------------------------------------------------------

  /** A task the guest may work: a missing capability answers like a missing item. */
  function requireTaskWork(guestId: string, itemId: string): void {
    require(access(guestId), itemId, 'tasks');
    if (typeOf(itemId).type !== 'task') invalid();
  }

  return {
    updateTask(guestId: string, itemId: string, change: SaveSphereGuestTaskUpdateRequest): SaveSphereGuestTask {
      return commit(ctx, () => {
        requireTaskWork(guestId, itemId);
        const current = guestTask(db, itemId);
        const changes: Array<{ propertyId: string; value: string | null; basedOnRevision: number }> = [];
        const set = (key: string, kind: 'select' | 'date', value: string | null): void => {
          const propertyId = `builtin:task:${key}`;
          const stored = readStoredValue(db, itemId, propertyId, kind);
          if ((stored?.value ?? null) !== value) changes.push({ propertyId, value, basedOnRevision: stored?.revision ?? clearedRevision(db, itemId, propertyId) });
        };
        if (change.status !== undefined && change.status !== current.status) {
          set('status', 'select', change.status);
          // Reopening: the completion stays in the log, the task is no longer completed.
          if (current.status === 'done') set('completed_at', 'date', null);
        }
        if (change.due !== undefined) set('due', 'date', change.due);
        if (change.priority !== undefined) set('priority', 'select', change.priority);
        if (changes.length > 0) {
          const { results } = markedValues(guestId, itemId, () => attributed(guestId, itemId, () => structure.itemProperties.write(itemId, changes, actorOf(guestId))));
          if (results.some((result) => result.status !== 'unchanged')) record(guestId, 'guest.item-updated', 'task', { itemId });
        }
        return guestTask(db, itemId);
      });
    },

    completeTask(guestId: string, itemId: string): SaveSphereGuestTask {
      return commit(ctx, () => {
        requireTaskWork(guestId, itemId);
        const { completion } = markedValues(guestId, itemId, () => attributed(guestId, itemId, () => structure.tasks.complete(itemId, {}, actorOf(guestId))));
        record(guestId, 'guest.item-updated', 'task-complete', { itemId }, { completionId: completion.id });
        return guestTask(db, itemId);
      });
    },

    createItem(guestId: string, notebookId: string, input: { type: string; title?: string }): SaveSphereGuestItem {
      const id = commit(ctx, () => {
        if (!access(guestId).canInNotebook(notebookId, 'add', input.type)) notFound();
        const item = items.create({ type: input.type, ...(input.title === undefined ? {} : { title: input.title }), collectionIds: [notebookId] }, actorOf(guestId));
        db.prepare('UPDATE item_revisions SET guest_id = ? WHERE item_id = ?').run(guestId, item.id);
        if (input.title !== undefined) markGuestTitle(db, item.id, item.title, authorOf(guestId, item.id));
        record(guestId, 'guest.item-created', 'create', { itemId: item.id });
        return item.id;
      });
      return described(guestId, id);
    },

    createNotebook(guestId: string, parentId: string, name: string): SaveSphereGuestNotebook {
      return commit(ctx, () => {
        // Never top-level (there is always a parent), and not in a task list (it takes tasks only).
        if (!access(guestId).canInNotebook(parentId, 'add', 'note')) notFound();
        const created = collections.create({ name, parentId }, actorOf(guestId));
        markGuestName(db, 'collections', created.id, created.name, null, notebookAuthor(guestId, parentId));
        record(guestId, 'guest.item-created', 'create', { collectionId: created.id });
        return notebookOf(created.id);
      });
    },

    renameNotebook(guestId: string, notebookId: string, name: string): SaveSphereGuestNotebook {
      return commit(ctx, () => {
        if (!access(guestId).canRenameNotebook(notebookId)) notFound();
        if (notebookOf(notebookId).name !== name.trim()) {
          collections.rename(notebookId, name, actorOf(guestId));
          markGuestName(db, 'collections', notebookId, name.trim(), null, notebookAuthor(guestId, notebookId));
        }
        record(guestId, 'guest.item-updated', 'rename', { collectionId: notebookId });
        return notebookOf(notebookId);
      });
    },

    renameItem(guestId: string, itemId: string, title: string): SaveSphereGuestItem {
      commit(ctx, () => {
        require(access(guestId), itemId, 'edit');
        const current = items.get(itemId) ?? notFound();
        if (current.title === title) return;
        attributed(guestId, itemId, () => items.update(itemId, { basedOnRevision: current.revision, patch: { title } }, actorOf(guestId)));
        markGuestTitle(db, itemId, title, authorOf(guestId, itemId));
        record(guestId, 'guest.item-updated', 'rename', { itemId });
      });
      return described(guestId, itemId);
    },

    /** Gentle (PD-274): an item also filed outside what the guest may delete from is only taken out of those shared notebooks. Both answer the same. */
    trash(guestId: string, itemId: string): void {
      commit(ctx, () => {
        const granted = access(guestId);
        require(granted, itemId, 'trash');
        const scope = granted.trashScope(typeOf(itemId).type);
        const filed = (db.prepare('SELECT m.collection_id AS id FROM collection_members m JOIN collections c ON c.id = m.collection_id WHERE m.item_id = ? AND c.trashed_at IS NULL')
          .all(itemId) as unknown as Array<{ id: string }>).map((row) => row.id);
        const shared = filed.filter((id) => scope.has(id));
        if (shared.length > 0 && shared.length < filed.length) {
          attributed(guestId, itemId, () => { for (const id of shared) collections.removeItem(id, itemId, actorOf(guestId)); });
          record(guestId, 'guest.item-moved', 'remove', { itemId }, { notebooks: shared.length });
          return;
        }
        attributed(guestId, itemId, () => items.trash(itemId, actorOf(guestId)));
        record(guestId, 'guest.item-trashed', 'trash', { itemId });
      });
    },

    restore(guestId: string, itemId: string): void {
      commit(ctx, () => {
        require(access(guestId, true), itemId, 'trash');
        if ((items.get(itemId) ?? notFound()).trashedAt === null) return;
        attributed(guestId, itemId, () => items.restore(itemId, actorOf(guestId)));
        record(guestId, 'guest.item-restored', 'restore', { itemId });
      });
    },

    /** The trashed items a share reaches, for a share that grants `trash`; null otherwise. */
    trashed(guestId: string, shareId: string, query: { cursor?: string | undefined; limit?: number | undefined }): SaveSphereGuestItemsResponse | null {
      return guestItemPage(db, () => access(guestId, true), shareId, query);
    },

    move(guestId: string, itemId: string, fromNotebookId: string, toNotebookId: string): void {
      if (fromNotebookId === toNotebookId) invalid();
      commit(ctx, () => {
        const granted = access(guestId);
        const found = granted.item(itemId);
        if (found === null || !found.notebooks.some((n) => n.id === fromNotebookId)) notFound();
        if (!granted.canMoveWithin(fromNotebookId, toNotebookId, typeOf(itemId).type)) notFound();
        attributed(guestId, itemId, () => {
          collections.addItem(toNotebookId, itemId, actorOf(guestId));
          collections.removeItem(fromNotebookId, itemId, actorOf(guestId));
        });
        record(guestId, 'guest.item-moved', 'move', { itemId });
      });
    },

    /** Adds or removes one tag and answers the item's tags: the same answer whether the tag was new to the library or not. */
    tag(guestId: string, itemId: string, name: string, add: boolean): string[] {
      return commit(ctx, () => {
        require(access(guestId), itemId, 'organize');
        const existing = new Set((db.prepare('SELECT id FROM tags').all() as unknown as Array<{ id: string }>).map((t) => t.id));
        const changed = attributed(guestId, itemId, () => (add ? tags.addToItem(itemId, name, actorOf(guestId)).added : tags.removeFromItem(itemId, name, actorOf(guestId)).removed));
        // Only a name the guest brought into the library is a guest's; an existing tag stays the owner's.
        if (add && changed) {
          const made = db.prepare('SELECT t.id, t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = ?').all(itemId) as unknown as Array<{ id: string; name: string }>;
          for (const tag of made) if (!existing.has(tag.id)) markGuestName(db, 'tags', tag.id, tag.name, itemId, authorOf(guestId, itemId));
        }
        if (changed) record(guestId, 'guest.item-updated', 'tag', { itemId });
        return tags.forItem(itemId);
      });
    },

    properties(guestId: string, itemId: string): SaveSphereGuestEditableProperty[] {
      const granted = access(guestId);
      require(granted, itemId, 'organize');
      return editableDefs(itemId).map((def) => propertyOf(granted, itemId, def));
    },

    setProperty(guestId: string, itemId: string, change: SaveSphereGuestPropertyUpdateRequest): SaveSphereGuestEditableProperty {
      return commit(ctx, () => {
        const granted = access(guestId);
        require(granted, itemId, 'organize');
        const def = editableDefs(itemId).find((d) => d.id === change.propertyId) ?? notFound();
        const value = incoming(granted, itemId, def, change.value);
        const [result] = markedValues(guestId, itemId, () => attributed(guestId, itemId, () => structure.itemProperties.write(itemId, [{ propertyId: def.id, value, basedOnRevision: change.basedOnRevision }], actorOf(guestId)))).results;
        if (result!.status !== 'unchanged') record(guestId, 'guest.item-updated', 'property', { itemId });
        return propertyOf(granted, itemId, def);
      });
    },

    /** Whether a new upload of `size` bytes may start: null, or why not. */
    uploadRefusal(guestId: string, size: number): 'forbidden' | 'too-large' | 'quota' | null {
      // Nothing to add anywhere: there is no reason to take bytes.
      if (!access(guestId).shares.some((share) => share.capabilities.includes('add'))) return 'forbidden';
      if (size > SHARING_LIMITS.guestFileMaxBytes) return 'too-large';
      return guestStoredBytes(guestId) + size > SHARING_LIMITS.guestStorageMaxBytes ? 'quota' : null;
    },

    /**
     * The annotation layer of a PDF of an item the guest may edit (Milestone 1071), registered when it has none: the guest document socket opens only layers that exist. Needs `edit`; a file that is
     * not a live PDF of this item answers like a missing one.
     */
    annotationLayer(guestId: string, itemId: string, attachmentId: string, docs: Pick<DocStore, 'ensurePdfAnnotationLayer'>): string {
      return commit(ctx, () => {
        require(access(guestId), itemId, 'edit');
        if (guestAttachmentList(db, itemId).find((a) => a.id === attachmentId)?.mediaType !== 'application/pdf') notFound();
        const layer = docs.ensurePdfAnnotationLayer(itemId, attachmentId, null, guestId);
        if (layer.created) record(guestId, 'guest.item-updated', 'annotation-layer', { itemId }, { attachmentId });
        return layer.docId;
      });
    },

    /** Adopts one of the guest's OWN completed uploads; a hash, or anyone else's upload, attaches nothing. */
    attach(guestId: string, itemId: string, uploadId: string): SaveSphereGuestAttachment {
      return commit(ctx, () => {
        require(access(guestId), itemId, 'add');
        // A file item holds only its own file, which the owner chose.
        if (typeOf(itemId).type === 'file') invalid();
        // One upload, one file: a second adoption would be stored bytes the quota never admitted.
        const upload = db.prepare("SELECT 1 AS x FROM uploads WHERE id = ? AND principal_kind = 'guest' AND principal_id = ? AND attached_at IS NULL").get(uploadId, guestId);
        if (upload === undefined) notFound();
        const added = attachments.add(itemId, { uploadId }, actorOf(guestId), { kind: 'guest', id: guestId });
        markGuestAttachment(db, itemId, added, authorOf(guestId, itemId));
        record(guestId, 'guest.item-updated', 'upload', { itemId }, { attachmentId: added.id });
        return guestAttachmentList(db, itemId).find((a) => a.id === added.id)!;
      });
    },
  };

  /** A guest's stored bytes: every file they attached that still exists, and every upload of theirs that holds or reserves bytes. */
  function guestStoredBytes(guestId: string): number {
    const attached = db.prepare('SELECT COALESCE(SUM(a.size), 0) AS n FROM guest_attachments g JOIN attachments a ON a.id = g.attachment_id WHERE g.guest_id = ?').get(guestId) as { n: number };
    const pending = db.prepare(
      "SELECT COALESCE(SUM(declared_size), 0) AS n FROM uploads WHERE principal_kind = 'guest' AND principal_id = ? AND (state IN ('open', 'completing') OR (completed_at IS NOT NULL AND attached_at IS NULL))",
    ).get(guestId) as { n: number };
    return Number(attached.n) + Number(pending.n);
  }
}

export type GuestActions = ReturnType<typeof createGuestActions>;
