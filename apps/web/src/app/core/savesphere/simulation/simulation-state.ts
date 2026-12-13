import type { SaveSphereAttachment, SaveSphereBookmarkView, SaveSphereCaptureResponse, SaveSphereCollection, SaveSphereHistorySettingsRequest, SaveSphereHistoryVersion, SaveSphereInboxEntry, SaveSphereItem, SaveSphereLink, SaveSphereSearchSnippet } from '@dude-devtools/contracts/hub';
import type { SampleDataset, SampleRecord } from '@dude-devtools/sample-data';
import { normalizeTagName } from '@dude-devtools/savesphere';
import { SaveSphereError } from '../savesphere.port';

export type SimulationPassage = Omit<SaveSphereSearchSnippet, 'ranges'>;
export interface SimulationDoc {
  state: string;
  seq: number;
  passages: SimulationPassage[];
  links: SaveSphereLink[];
}

export interface SimulationAsset {
  name: string;
  mediaType: string;
  base64: string;
  size: number;
  sha256: string;
}

export interface SimulationVersion {
  version: SaveSphereHistoryVersion;
  text: string;
  state?: string;
}

interface Journal {
  items: Record<string, SaveSphereItem>;
  collections: Record<string, SaveSphereCollection>;
  links: Record<string, SaveSphereLink | null>;
  attachments: Record<string, SaveSphereAttachment>;
  assets: Record<string, SimulationAsset>;
  docs: Record<string, SimulationDoc>;
  versions: Record<string, SimulationVersion[]>;
  sources: Record<string, string>;
  bookmarks: Record<string, SaveSphereBookmarkView>;
  channels: Record<string, SaveSphereInboxEntry['channel']>;
  receipts: Record<string, SaveSphereCaptureResponse>;
  history?: SaveSphereHistorySettingsRequest & { updatedAt: string };
}

const JOURNAL_KEY = 'savesphere-edits';
const SECTIONS = ['items', 'collections', 'links', 'attachments', 'assets', 'docs', 'versions', 'sources', 'bookmarks', 'channels', 'receipts'] as const;
const states = new WeakMap<Storage, SimulationState>();

export const now = (): string => new Date().toISOString();
export const newId = (): string => crypto.randomUUID();

export function requireRow<T>(row: T | undefined | null): T {
  if (row == null) throw new SaveSphereError('not-found', 'This sample entry could not be found.');
  return row;
}

export function page<T>(rows: T[], offset: number, limit: number): { rows: T[]; nextOffset: number | null } {
  offset = Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
  const end = offset + Math.max(1, limit);
  return { rows: rows.slice(offset, end), nextOffset: end < rows.length ? end : null };
}

export function cursor(offset: number | null): string | null {
  return offset === null ? null : String(offset);
}

export function tagsOf(tags: readonly string[]): string[] {
  return [...new Set(tags.map(normalizeTagName).filter((tag): tag is string => tag !== null))];
}

export function newItem(id: string, type: SaveSphereItem['type'], title: string, at: string): SaveSphereItem {
  return {
    id, type, title, createdAt: at, updatedAt: at, revision: 1, collectionIds: [], tags: [],
    pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false,
    deletedEdit: false, conflictOf: null, createdByDevice: null, inboxAt: null, inboxReason: null, snoozedUntil: null,
  };
}

export function toBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let index = 0; index < bytes.length; index += 0x4000) {
    chunks.push(String.fromCharCode(...bytes.subarray(index, index + 0x4000)));
  }
  return btoa(chunks.join(''));
}

export function fromBase64(encoded: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
}

export async function assetOf(name: string, mediaType: string, bytes: Uint8Array): Promise<SimulationAsset> {
  const data = Uint8Array.from(bytes);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const sha256 = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  return { name, mediaType, size: bytes.byteLength, base64: toBase64(bytes), sha256 };
}

export function newAttachment(id: string, itemId: string, asset: SimulationAsset, role: SaveSphereAttachment['role'], createdAt: string): SaveSphereAttachment {
  return { id, itemId, sha256: asset.sha256, name: asset.name, mediaType: asset.mediaType, size: asset.size, role, createdAt, trashedAt: null, revision: 1 };
}

export function sampleBookmark(item: SaveSphereItem, url: string, text: string): SaveSphereBookmarkView {
  return {
    bookmark: {
      itemId: item.id, url, normalizedUrl: url, finalUrl: url, siteName: null, description: null,
      iconSha256: null, imageSha256: null, fetchState: 'done', fetchError: null, fetchedAt: item.updatedAt,
      archiveState: 'none', archiveError: null,
    },
    snapshotError: null,
    snapshot: text ? { markdown: text, truncated: false, snapshotAt: item.updatedAt, title: item.title, byline: null, siteName: null } : null,
  };
}

function loadJournal(storage: Storage): Journal {
  const stored = storage.getItem(JOURNAL_KEY);
  const saved: Partial<Journal> = stored === null ? {} : JSON.parse(stored);
  const journal = { ...saved } as Journal;
  for (const section of SECTIONS) {
    journal[section] = Object.assign(Object.create(null), saved[section]);
  }
  return journal;
}

export class SimulationState {
  readonly items = new Map<string, SaveSphereItem>();
  readonly collections = new Map<string, SaveSphereCollection>();
  readonly attachments = new Map<string, SaveSphereAttachment>();
  readonly assets = new Map<string, SimulationAsset>();
  readonly links = new Map<string, SaveSphereLink>();
  readonly records = new Map<string, SampleRecord>();
  readonly uploads = new Map<string, SimulationAsset>();
  readonly urls = new Map<string, string>();
  readonly bookmarks = new Map<string, SaveSphereBookmarkView>();
  readonly journal: Journal;
  readonly ready: Promise<void>;
  readonly referenceDate: string;
  private disposed = false;
  readonly documentEdits = new Set<(id: string, state: SimulationDoc) => void>();

  constructor(private readonly storage: Storage, dataset: SampleDataset) {
    this.journal = loadJournal(storage);
    this.referenceDate = new Date(dataset.recipe.referenceDate).toISOString();
    this.ready = this.seed(dataset);
  }

  private async seed(dataset: SampleDataset): Promise<void> {
    const groups = dataset.records;
    const records = [...groups.notes, ...groups.captures, ...groups.files, ...groups.ink, ...groups.processing];
    const media = new Map<string, Promise<void>>();
    const paths = new Map<string, string>();
    for (const record of records) {
      this.records.set(record.id, record);
      const isFile = record.media !== undefined && record.kind !== 'note' && record.kind !== 'ink-note';
      const type = record.kind === 'bookmark' ? 'bookmark' : isFile ? 'file' : 'note';
      const item = newItem(record.id, type, record.title, record.createdAt);
      item.updatedAt = record.updatedAt;
      item.tags = tagsOf(record.tags);
      item.pinned = record.pinned;
      item.archived = record.archived;
      item.trashedAt = record.trashed ? item.updatedAt : null;
      item.needsReview = record.state === 'needs-review';
      if (record.group === 'captures' || item.needsReview) {
        item.inboxAt = item.createdAt;
        item.inboxReason = item.needsReview ? 'needs-review' : 'capture';
      }
      if (record.group === 'processing') {
        if (record.state === 'failed') item.notRecognizableReason = 'not-readable';
        else if (record.state === 'ready') item.lowConfidenceRecognition = true;
        else if (record.state !== 'needs-review') item.awaitingTextRecognition = true;
      }
      let parentId: string | null = null;
      const path: string[] = [];
      for (const name of record.collectionPath) {
        path.push(name);
        const key = JSON.stringify(path);
        let id = paths.get(key);
        if (id === undefined) {
          id = 'collection-' + paths.size;
          paths.set(key, id);
          this.collections.set(id, {
            id, name, parentId, kind: parentId === null ? 'notebook' : 'collection', sort: paths.size,
            revision: 1, createdAt: item.createdAt, updatedAt: item.createdAt, trashedAt: null,
          });
        }
        parentId = id;
      }
      if (parentId !== null) item.collectionIds = [parentId];
      this.items.set(item.id, item);
      if (record.url) this.bookmarks.set(item.id, sampleBookmark(item, record.url, record.text));
      if (record.media) {
        const file = record.media;
        media.set(item.id, assetOf(file.filename, file.mimeType, file.bytes).then(asset => {
          this.assets.set(asset.sha256, asset);
          const attachment = newAttachment('attachment-' + item.id, item.id, asset, isFile ? 'original' : 'attachment', item.createdAt);
          this.attachments.set(attachment.id, attachment);
        }));
      }
    }
    for (const record of records) {
      record.linkIds.forEach((toItemId, index) => {
        if (!this.items.has(toItemId)) return;
        const id = 'link-' + record.id + '-' + index;
        this.links.set(id, { id, fromItemId: record.id, fromBlockId: null, toItemId, toBlockId: null, targetText: null,
          kind: 'related', source: 'manual', label: null, createdAt: record.createdAt });
      });
    }
    await Promise.all(media.values());
    for (const [id, item] of Object.entries(this.journal.items)) this.items.set(id, item);
    for (const [id, collection] of Object.entries(this.journal.collections)) this.collections.set(id, collection);
    for (const [id, link] of Object.entries(this.journal.links)) {
      if (link === null) this.links.delete(id);
      else this.links.set(id, link);
    }
    for (const [id, attachment] of Object.entries(this.journal.attachments)) this.attachments.set(id, attachment);
    for (const [sha, asset] of Object.entries(this.journal.assets)) this.assets.set(sha, asset);
    for (const [id, bookmark] of Object.entries(this.journal.bookmarks)) this.bookmarks.set(id, bookmark);
  }

  flush(): void {
    try {
      if (this.disposed) throw new Error('Sample session disposed');
      this.storage.setItem(JOURNAL_KEY, JSON.stringify(this.journal));
    } catch {
      throw new SaveSphereError('unavailable', 'The sample session could not save this change.');
    }
  }

  putItem(item: SaveSphereItem): SaveSphereItem {
    this.journal.items[item.id] = item;
    this.flush();
    this.items.set(item.id, item);
    return item;
  }

  putCollection(collection: SaveSphereCollection): SaveSphereCollection {
    this.journal.collections[collection.id] = collection;
    this.flush();
    this.collections.set(collection.id, collection);
    return collection;
  }

  putLink(id: string, link: SaveSphereLink | null): void {
    this.journal.links[id] = link;
    this.flush();
    if (link === null) this.links.delete(id);
    else this.links.set(id, link);
  }

  putAttachment(attachment: SaveSphereAttachment, asset?: SimulationAsset): SaveSphereAttachment {
    this.journal.attachments[attachment.id] = attachment;
    if (asset) this.journal.assets[asset.sha256] = asset;
    this.flush();
    this.attachments.set(attachment.id, attachment);
    if (asset) this.assets.set(asset.sha256, asset);
    return attachment;
  }

  putDoc(id: string, doc: SimulationDoc): void {
    const previous = this.journal.docs[id];
    this.journal.docs[id] = doc;
    try {
      this.flush();
    } catch (error) {
      if (previous === undefined) delete this.journal.docs[id];
      else this.journal.docs[id] = previous;
      throw error;
    }
    for (const changed of this.documentEdits) changed(id, doc);
  }

  source(id: string): string {
    return this.journal.sources[id] ?? this.records.get(id)?.text ?? '';
  }

  outgoing(id: string): SaveSphereLink[] {
    return [...this.links.values()].filter(link => link.fromItemId === id).concat(this.journal.docs[id]?.links ?? []);
  }

  dispose(): void {
    this.disposed = true;
    this.documentEdits.clear();
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
  }

  blobUrl(sha: string): string | null {
    if (this.disposed) return null;
    const previous = this.urls.get(sha);
    if (previous !== undefined) return previous;
    const asset = this.assets.get(sha);
    if (asset === undefined) return null;
    const type = INLINE_BLOB_TYPES.has(asset.mediaType) ? asset.mediaType : 'application/octet-stream';
    const url = URL.createObjectURL(new Blob([fromBase64(asset.base64)], { type }));
    this.urls.set(sha, url);
    return url;
  }
}

const INLINE_BLOB_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp',
  'text/plain', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/flac', 'video/mp4', 'video/webm', 'video/ogg']);

export function simulationState(storage: Storage, dataset: SampleDataset): SimulationState {
  const existing = states.get(storage);
  if (existing) return existing;
  const state = new SimulationState(storage, dataset);
  states.set(storage, state);
  return state;
}

export function disposeSimulationSaveSphere(storage: Storage): void {
  const state = states.get(storage);
  if (state === undefined) return;
  state.dispose();
  states.delete(storage);
}
