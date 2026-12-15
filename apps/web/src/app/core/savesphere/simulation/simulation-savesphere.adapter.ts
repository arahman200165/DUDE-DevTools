import type { SaveSphereAttachment, SaveSphereBacklink, SaveSphereCollection, SaveSphereInboxEntry, SaveSphereInboxListOptions, SaveSphereInboxTriageAction, SaveSphereItem, SaveSphereItemPatch, SaveSphereLink, SaveSphereTag } from '@dude-devtools/contracts/hub';
import type { SampleDataset } from '@dude-devtools/sample-data';
import { COLLECTION_DEPTH_MAX, normalizeTagName } from '@dude-devtools/savesphere';
import { SaveSphereError, type SaveSpherePort } from '../savesphere.port';
import { createUnavailableSaveSphere } from '../unavailable-savesphere.adapter';
import { collectionTree, itemPage, list, search } from './simulation-query';
import { assetOf, cursor, newAttachment, newId, newItem, now, page, requireRow, sampleBookmark, simulationState, tagsOf, type SimulationAsset, type SimulationState } from './simulation-state';
import { createSimulationHistory } from './simulation-history';
export { disposeSimulationSaveSphere } from './simulation-state';

const refuse = (message: string, reason?: string): never => { throw new SaveSphereError('rejected', message, reason); };
const off = 'This action is unavailable in a sample session.';
const leaveInbox = { inboxAt: null, inboxReason: null, snoozedUntil: null } as const;

export function createSimulationSaveSphere(storage: Storage, dataset: SampleDataset): SaveSpherePort {
  const state = simulationState(storage, dataset);
  const read = async <T>(action: () => T): Promise<Awaited<T>> => {
    try {
      await state.ready;
      return await action();
    } catch (error) {
      if (error instanceof SaveSphereError) throw error;
      throw new SaveSphereError('unavailable', 'The sample session could not complete this action.');
    }
  };
  const item = (id: string): SaveSphereItem => requireRow(state.items.get(id));
  const collection = (id: string): SaveSphereCollection => requireRow(state.collections.get(id));
  const attachment = (id: string, attachmentId: string): SaveSphereAttachment => {
    const row = requireRow(state.attachments.get(attachmentId));
    return requireRow(row.itemId === id ? row : undefined);
  };
  const update = (id: string, patch: Partial<SaveSphereItem>): SaveSphereItem => {
    const previous = item(id);
    if (Object.entries(patch).every(([key, value]) => JSON.stringify(previous[key as keyof SaveSphereItem]) === JSON.stringify(value))) return previous;
    return state.putItem({ ...previous, ...patch, revision: previous.revision + 1, updatedAt: now() });
  };
  const addFile = (id: string, uploadId: string, role: SaveSphereAttachment['role'], name?: string): SaveSphereAttachment => {
    const upload = requireRow(state.uploads.get(uploadId));
    const asset = name === undefined ? upload : { ...upload, name };
    return state.putAttachment(newAttachment(newId(), id, asset, role, now()), asset);
  };
  const saveCollection = (row: SaveSphereCollection, change: Partial<SaveSphereCollection>) =>
    state.putCollection({ ...row, ...change, updatedAt: now(), revision: row.revision + 1 });
  const depth = (id: string | null, avoid?: string): number => {
    let count = 0;
    for (let current = id; current !== null; current = collection(current).parentId) {
      if (current === avoid) refuse('A collection cannot be moved into itself.', 'cycle');
      count++;
    }
    return count;
  };
  const descendants = (id: string) => [...state.collections.values()].filter(row => {
    let current: SaveSphereCollection | undefined = row;
    while (current?.parentId != null) {
      if (current.parentId === id) return true;
      current = state.collections.get(current.parentId);
    }
    return false;
  });
  const tags = (): SaveSphereTag[] => {
    const counts = new Map<string, number>();
    for (const row of state.items.values()) {
      if (row.trashedAt) continue;
      row.tags.forEach(name => counts.set(name, (counts.get(name) ?? 0) + 1));
    }
    return [...counts].sort(([left], [right]) => left.localeCompare(right))
      .map(([name, itemCount]) => ({ id: 'tag-' + [...name].map(char => char.codePointAt(0)?.toString(16)).join('-'), name, itemCount, createdAt: state.referenceDate }));
  };
  const inboxEntries = (options: SaveSphereInboxListOptions = {}) => [...state.items.values()]
    .filter(row => row.inboxAt != null && !row.trashedAt).sort((left, right) => (right.inboxAt ?? '').localeCompare(left.inboxAt ?? ''))
    .map((row): SaveSphereInboxEntry => ({
      item: row, channel: state.journal.channels[row.id] ?? (state.records.get(row.id)?.group === 'captures' ? 'quick' : null),
      bookmark: state.bookmarks.get(row.id)?.bookmark ?? null, seenAgainCount: row.inboxReason === 'duplicate' ? 1 : 0,
      lastSeenAt: row.inboxReason === 'duplicate' ? row.updatedAt : null,
    }))
    .filter(entry => {
      const row = entry.item;
      const snoozed = Boolean(row.snoozedUntil && row.snoozedUntil > now());
      return (options.snoozed === 'show' || snoozed === (options.snoozed === 'only')) &&
        (options.tab !== 'needs-review' || row.needsReview) &&
        (options.tab !== 'duplicates' || entry.seenAgainCount > 0) &&
        (!options.type || row.type === options.type) && (!options.channel || entry.channel === options.channel) &&
        (!options.from || (row.inboxAt ?? '') >= options.from) && (!options.to || (row.inboxAt ?? '') < options.to);
    });
  const bulk = (action: SaveSphereInboxTriageAction, ids: string[], change: (row: SaveSphereItem) => Partial<SaveSphereItem>) => {
    const results = ids.map(id => {
      const row = state.items.get(id);
      if (!row || row.trashedAt) return { itemId: id, status: 'failed' as const, reason: 'not-found' as const };
      const updated = update(id, change(row));
      return { itemId: id, status: updated === row ? 'unchanged' as const : 'applied' as const };
    });
    return {
      action, results, applied: results.filter(row => row.status === 'applied').length,
      unchanged: results.filter(row => row.status === 'unchanged').length, failed: results.filter(row => row.status === 'failed').length,
    };
  };
  const port: SaveSpherePort = {
    ...createUnavailableSaveSphere('unavailable', off),
    ...createSimulationHistory(state),
    kind: 'hub-web',
    available: true,
    ready: state.ready,
    capabilities: { history: true, purge: false, markReviewed: true, vault: false, inbox: true, structure: true },
    blobUrl: sha => state.blobUrl(sha),
    localWrites: true,
    listItems: options => read(() => itemPage(list(state, options), options)),
    getItem: id => read(() => item(id)),
    createItem: body => read(() => {
      const id = body.id ?? newId();
      if (state.items.has(id)) refuse('This sample item already exists.', 'exists');
      if (body.type !== 'note' && body.type !== 'file') refuse(off, 'unsupported-type');
      if ((body.type === 'file') !== Boolean(body.file)) refuse('Choose a file for this sample item.', 'invalid');
      const file = body.file;
      const upload = file === undefined ? undefined : requireRow(state.uploads.get(file.uploadId));
      const row = newItem(id, body.type as 'note' | 'file', body.title ?? file?.name ?? upload?.name ?? '', now());
      row.archived = body.archived ?? false;
      row.pinned = body.pinned ?? false;
      row.collectionIds = [...new Set(body.collectionIds ?? [])];
      row.collectionIds.forEach(collection);
      row.tags = tagsOf(body.tags ?? []);
      if (file) addFile(id, file.uploadId, 'original', file.name);
      return state.putItem(row);
    }),
    updateItem: (id, body) => read(() => {
      const previous = item(id);
      const patch: SaveSphereItemPatch = { ...body.patch };
      if (patch.tags) patch.tags = tagsOf(patch.tags);
      if (patch.collectionIds) patch.collectionIds.forEach(collection);
      const leaves = patch.inboxAt === null || patch.archived === true ||
        patch.tags?.some(tag => !previous.tags.includes(tag)) ||
        patch.collectionIds?.some(collectionId => !previous.collectionIds.includes(collectionId));
      const updated = update(id, leaves ? { ...patch, ...leaveInbox } : patch);
      return { item: updated, status: updated === previous ? 'unchanged' : body.basedOnRevision === previous.revision ? 'applied' : 'merged' };
    }),
    trashItem: id => read(() => update(id, { trashedAt: now() })),
    restoreItem: id => read(() => update(id, { trashedAt: null, purgeEligible: false })),
    resolveReview: id => read(() => update(id, { needsReview: false, deletedEdit: false })),
    listNeedsReview: options => read(() => itemPage(list(state, { archived: 'any', trashed: 'any', needsReview: true }), options)),
    collectionTree: () => read(() => ({ collections: collectionTree(state) })),
    listCollections: options => read(() => ({ collections: [...state.collections.values()].filter(row => options?.includeTrashed || row.trashedAt === null) })),
    createCollection: body => read(() => {
      const id = body.id ?? newId();
      if (state.collections.has(id)) refuse('This sample collection already exists.', 'exists');
      const parentId = body.parentId ?? null;
      if (depth(parentId) >= COLLECTION_DEPTH_MAX) refuse('This collection would be nested too deeply.', 'depth-exceeded');
      const at = now();
      return state.putCollection({ id, name: body.name, parentId, kind: parentId === null ? 'notebook' : 'collection',
        sort: state.collections.size, revision: 1, createdAt: at, updatedAt: at, trashedAt: null });
    }),
    updateCollection: (id, body) => read(() => {
      const row = collection(id);
      const parentId = body.parentId !== undefined ? body.parentId : row.parentId;
      const above = depth(parentId, id) + 1;
      const below = Math.max(0, ...descendants(id).map(child => depth(child.id) - depth(id)));
      if (above + below > COLLECTION_DEPTH_MAX) refuse('This collection would be nested too deeply.', 'depth-exceeded');
      return saveCollection(row, { ...body, parentId, kind: parentId === null ? 'notebook' : 'collection' });
    }),
    reorderCollections: body => read(() => {
      const rows = body.orderedIds.map(collection);
      if (rows.some(row => row.parentId !== body.parentId)) refuse('These sample collections are in different notebooks.', 'invalid');
      return { collections: rows.map((row, sort) => saveCollection(row, { sort })) };
    }),
    trashCollection: id => read(() => {
      const row = collection(id);
      const trashedAt = now();
      descendants(id).filter(child => !child.trashedAt).forEach(child => saveCollection(child, { trashedAt }));
      return saveCollection(row, { trashedAt });
    }),
    restoreCollection: id => read(() => {
      const row = collection(id);
      descendants(id).filter(child => child.trashedAt === row.trashedAt).forEach(child => saveCollection(child, { trashedAt: null }));
      return saveCollection(row, { trashedAt: null });
    }),
    listTags: () => read(() => ({ tags: tags() })),
    renameTag: (id, name) => read(() => {
      const source = requireRow(tags().find(row => row.id === id));
      const normalized = normalizeTagName(name);
      if (normalized === null) return refuse('Enter a valid tag name.');
      if (tags().some(row => row.name === normalized && row.id !== id)) refuse('This tag already exists.', 'tag-exists');
      return replaceTag(state, update, tags, source, normalized).tag;
    }),
    mergeTags: (sourceId, targetId) => read(() => {
      const available = tags();
      const source = requireRow(available.find(row => row.id === sourceId));
      const target = requireRow(available.find(row => row.id === targetId));
      return replaceTag(state, update, tags, source, target.name);
    }),
    search: (query, options) => read(() => search(state, query, options)),
    createLink: body => read(() => {
      item(body.fromItemId);
      item(body.toItemId);
      const link: SaveSphereLink = { ...body, id: newId(), source: 'manual', createdAt: now(), label: body.label ?? null,
        fromBlockId: body.fromBlockId ?? null, toBlockId: body.toBlockId ?? null, targetText: null };
      state.putLink(link.id, link);
      return link;
    }),
    updateLinkLabel: (id, label) => read(() => {
      const link = { ...requireRow(state.links.get(id)), label };
      state.putLink(id, link);
      return link;
    }),
    deleteLink: id => read(() => state.putLink(id, null)),
    listLinks: id => read(() => {
      item(id);
      return { links: state.outgoing(id) };
    }),
    listBacklinks: (id, options) => read(() => {
      item(id);
      const links: SaveSphereBacklink[] = [];
      for (const source of state.items.values()) {
        if (source.trashedAt && !options?.includeTrashed) continue;
        for (const link of state.outgoing(source.id)) {
          if (link.toItemId !== id || (options?.blockId && link.toBlockId !== options.blockId)) continue;
          links.push({ linkId: link.id, kind: link.kind, source: link.source, label: link.label, fromItemId: source.id,
            fromTitle: source.title, fromTrashed: source.trashedAt !== null, fromBlockId: link.fromBlockId,
            toBlockId: link.toBlockId, createdAt: link.createdAt });
        }
      }
      const result = page(links, Number(options?.cursor), options?.limit ?? 50);
      return { links: result.rows, nextCursor: cursor(result.nextOffset) };
    }),
    listAttachments: (id, options) => read(() => {
      item(id);
      return { attachments: [...state.attachments.values()].filter(row => row.itemId === id &&
        (options?.trashed === 'any' || Boolean(row.trashedAt) === (options?.trashed ?? false))) };
    }),
    uploadFile: (file, options) => read(async () => {
      options?.signal?.throwIfAborted();
      const uploadId = options?.uploadId ?? newId();
      if (!file.size || file.size > 32 * 1024 * 1024) refuse('Choose a sample file between 1 byte and 32 MiB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const asset = await assetOf(file.name, file.type || 'application/octet-stream', bytes);
      options?.signal?.throwIfAborted();
      state.uploads.set(uploadId, asset);
      options?.onSession?.(uploadId);
      options?.onProgress?.({ receivedBytes: asset.size, totalBytes: asset.size });
      return { uploadId, sha256: asset.sha256, size: asset.size };
    }),
    abortUpload: id => read(() => { state.uploads.delete(id); }),
    addAttachment: (id, body) => read(() => {
      if (item(id).type !== 'note') refuse('Attachments can only be added to sample notes.');
      return addFile(id, body.uploadId, 'attachment', body.name);
    }),
    trashAttachment: (id, attachmentId) => read(() => {
      const row = attachment(id, attachmentId);
      if (row.role === 'original') refuse('The original file is removed with its item.', 'invalid');
      return state.putAttachment({ ...row, trashedAt: now(), revision: row.revision + 1 });
    }),
    restoreAttachment: (id, attachmentId) => read(() => {
      const row = attachment(id, attachmentId);
      return state.putAttachment({ ...row, trashedAt: null, revision: row.revision + 1 });
    }),
    ensureAnnotationLayer: (id, attachmentId) => read(() => {
      const row = attachment(id, attachmentId);
      if (row.mediaType !== 'application/pdf' || row.trashedAt) refuse('Choose an available sample PDF.');
      const sourceSha256 = row.sha256;
      const docId = 'pdf-annotations:' + attachmentId + ':' + sourceSha256;
      return { itemId: id, attachmentId, sourceSha256, docId, created: state.journal.docs[docId] === undefined };
    }),
    inboxList: options => read(() => {
      const result = page(inboxEntries(options), Number(options?.cursor), options?.limit ?? 30);
      return { entries: result.rows, nextCursor: cursor(result.nextOffset) };
    }),
    inboxCount: () => read(() => {
      const entries = inboxEntries();
      const snoozed = inboxEntries({ snoozed: 'only' });
      const nextWakeAt = snoozed.map(entry => entry.item.snoozedUntil ?? '').sort()[0] ?? null;
      return { total: entries.length, snoozed: snoozed.length, nextWakeAt,
        duplicates: entries.filter(row => row.seenAgainCount > 0).length, needsReview: entries.filter(row => row.item.needsReview).length };
    }),
    inboxTriage: body => read(() => {
      if (body.action === 'file') collection(requireRow(body.collectionId));
      return bulk(body.action, body.itemIds, row => {
        switch (body.action) {
          case 'return': return row.inboxAt ? {} : { inboxAt: now(), inboxReason: 'capture' };
          case 'snooze': return row.inboxAt ? { snoozedUntil: requireRow(body.until) } : {};
          case 'unsnooze': return { snoozedUntil: null };
          case 'tag': return { ...leaveInbox, needsReview: false, tags: tagsOf([...row.tags, ...requireRow(body.tags)]) };
          case 'file': return { ...leaveInbox, needsReview: false, collectionIds: [...new Set([...row.collectionIds, requireRow(body.collectionId)])] };
          case 'archive': return { ...leaveInbox, needsReview: false, archived: true };
          case 'trash': return { ...leaveInbox, needsReview: false, trashedAt: now() };
          case 'done': return { ...leaveInbox, needsReview: false };
        }
      });
    }),
    inboxSnooze: body => read(() => bulk(body.until === null ? 'unsnooze' : 'snooze', body.itemIds, row => row.inboxAt ? { snoozedUntil: body.until } : {})),
    getBookmark: id => read(() => requireRow(state.bookmarks.get(id))),
    refetchBookmark: id => read(() => {
      const view = requireRow(state.bookmarks.get(id));
      const fetched = { ...view.bookmark, fetchState: view.snapshot ? 'done' as const : 'skipped' as const, fetchedAt: now() };
      const next = { ...view, bookmark: fetched };
      state.journal.bookmarks[id] = next;
      state.flush();
      state.bookmarks.set(id, next);
      return fetched;
    }),
    archiveBookmark: id => read(() => {
      const view = requireRow(state.bookmarks.get(id));
      const refused = { ...view.bookmark, archiveState: 'refused' as const, archiveError: 'disabled' };
      const next = { ...view, bookmark: refused };
      state.journal.bookmarks[id] = next;
      state.flush();
      state.bookmarks.set(id, next);
      return refused;
    }),
    capture: body => read(() => {
      const receipt = state.journal.receipts[body.idempotencyKey];
      if (receipt) return { ...receipt, duplicate: true };
      const files = body.files ?? [];
      const uploads: SimulationAsset[] = files.map(id => requireRow(state.uploads.get(id)));
      let safeUrl: string | undefined;
      if (body.url) {
        const parsed = new URL(body.url);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') refuse('Enter an HTTP or HTTPS URL.', 'invalid');
        safeUrl = parsed.href;
      }
      const type = safeUrl ? 'bookmark' : body.text || files.length !== 1 ? 'note' : 'file';
      const row = newItem(newId(), type, body.title ?? safeUrl ?? uploads[0]?.name ?? body.text?.slice(0, 80) ?? 'Capture', now());
      row.inboxAt = row.createdAt;
      row.inboxReason = 'capture';
      state.journal.sources[row.id] = body.text ?? body.remark ?? '';
      state.journal.channels[row.id] = body.channel;
      if (safeUrl) {
        const bookmark = sampleBookmark(row, safeUrl, body.text ?? body.remark ?? '');
        bookmark.bookmark.fetchState = 'skipped';
        state.bookmarks.set(row.id, bookmark);
        state.journal.bookmarks[row.id] = bookmark;
      }
      files.forEach(id => addFile(row.id, id, type === 'file' ? 'original' : 'attachment'));
      const saved = { itemId: row.id, key: body.idempotencyKey, channel: body.channel, duplicate: false, outcome: 'created' as const };
      state.journal.receipts[body.idempotencyKey] = saved;
      state.putItem(row);
      return saved;
    }),
  };
  return port;
}

function replaceTag(state: SimulationState, update: (id: string, patch: Partial<SaveSphereItem>) => SaveSphereItem, tags: () => SaveSphereTag[], source: SaveSphereTag, name: string) {
  if (!name) refuse('Enter a tag name.', 'invalid');
  let moved = 0;
  for (const row of state.items.values()) {
    if (!row.tags.includes(source.name) || source.name === name) continue;
    update(row.id, { tags: tagsOf(row.tags.map(tag => tag === source.name ? name : tag)) });
    moved++;
  }
  return { moved, tag: requireRow(tags().find(row => row.name === name)) };
}
