import type { SaveSphereItem, SaveSphereItemListOptions, SaveSphereSearchOptions, SaveSphereSearchResponse, SaveSphereHighlightRange, SaveSphereCollectionNode } from '@dude-devtools/contracts/hub';
import { normalizeTagName } from '@dude-devtools/savesphere';
import { cursor, page, type SimulationPassage, type SimulationState } from './simulation-state';

function withinCollection(state: SimulationState, item: SaveSphereItem, options: Pick<SaveSphereItemListOptions, 'collectionId' | 'includeDescendants'>): boolean {
  if (!options.collectionId) return true;
  return item.collectionIds.some(id => {
    let current = state.collections.get(id);
    while (current) {
      if (current.trashedAt) return false;
      if (current.id === options.collectionId) return true;
      if (!options.includeDescendants || current.parentId === null) return false;
      current = state.collections.get(current.parentId);
    }
    return false;
  });
}

type SimulationListOptions = Omit<SaveSphereItemListOptions, 'type'> & { type?: SaveSphereItemListOptions['type'] | 'bookmark' };

export function list(state: SimulationState, options: SimulationListOptions = {}) {
  const tag = options.tag ? normalizeTagName(options.tag) : undefined;
  const result = [...state.items.values()].filter(item =>
    (options.archived === 'any' || item.archived === (options.archived ?? false)) &&
    (options.trashed === 'any' || Boolean(item.trashedAt) === (options.trashed ?? false)) &&
    (options.type === undefined || options.type === item.type) &&
    (options.pinned === undefined || options.pinned === item.pinned) &&
    (options.needsReview === undefined || options.needsReview === item.needsReview) &&
    (options.title === undefined || item.title.toLowerCase().includes(options.title.toLowerCase())) &&
    (tag === undefined || (tag !== null && item.tags.includes(tag))) &&
    withinCollection(state, item, options)
  );
  const sort = options.sort ?? 'updated';
  const field = { updated: 'updatedAt', created: 'createdAt', title: 'title', trashed: 'trashedAt' }[sort] as 'updatedAt' | 'createdAt' | 'title' | 'trashedAt';
  const direction = (options.direction ?? (sort === 'title' ? 'asc' : 'desc')) === 'desc' ? -1 : 1;
  return result.sort((left, right) => direction * ((left[field] ?? '').localeCompare(right[field] ?? '') || left.id.localeCompare(right.id)));
}

export function itemPage(rows: SaveSphereItem[], options?: { limit?: number; cursor?: string }) {
  const result = page(rows, Number(options?.cursor), options?.limit ?? 50);
  return { items: result.rows, nextCursor: cursor(result.nextOffset) };
}

export function collectionTree(state: SimulationState, parentId: string | null = null): SaveSphereCollectionNode[] {
  return [...state.collections.values()]
    .filter(row => row.parentId === parentId && row.trashedAt === null)
    .sort((left, right) => left.sort - right.sort || left.name.localeCompare(right.name))
    .map(row => ({ ...row, children: collectionTree(state, row.id) }));
}

const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Keep the UTF-16 coordinates of each folded character so highlights address the original text. */
function findRanges(text: string, terms: string[]): SaveSphereHighlightRange[] | null {
  const offsets: SaveSphereHighlightRange[] = [];
  let folded = '';
  let sourceOffset = 0;
  for (const character of text) {
    const normalized = fold(character);
    const end = sourceOffset + character.length;
    for (let index = 0; index < normalized.length; index++) offsets.push({ start: sourceOffset, end });
    if (!normalized && offsets.length) offsets[offsets.length - 1].end = end;
    folded += normalized;
    sourceOffset = end;
  }
  const ranges: SaveSphereHighlightRange[] = [];
  for (const term of terms) {
    const start = folded.indexOf(term);
    if (start < 0) return null;
    ranges.push({ start: offsets[start].start, end: offsets[start + term.length - 1].end });
  }
  return ranges.sort((left, right) => left.start - right.start);
}

function passages(state: SimulationState, item: SaveSphereItem): SimulationPassage[] {
  const doc = state.journal.docs[item.id];
  if (doc) return doc.passages;
  const text = state.source(item.id);
  if (!text || item.awaitingTextRecognition || item.notRecognizableReason) return [];
  if (item.type === 'file') {
    const attachment = [...state.attachments.values()].find(row => row.itemId === item.id && row.role === 'original');
    const kind = item.lowConfidenceRecognition ? 'ocr' : 'snapshot';
    const annotationDoc = attachment ? state.journal.docs['pdf-annotations:' + attachment.id + ':' + attachment.sha256] : undefined;
    const annotations = annotationDoc?.passages ?? (state.records.get(item.id)?.annotations ?? [])
      .filter(row => row.text).map(row => ({
        text: row.text, kind: 'annotation', blockId: 'p' + row.page + '.comment-' + row.id.slice(0, 28),
        ...(attachment ? { attachmentId: attachment.id } : {}),
      }));
    return [{ text, kind, blockId: kind === 'ocr' ? 'p1.sample' : 'page:1', ...(attachment ? { attachmentId: attachment.id } : {}) }, ...annotations];
  }
  return text.split(/\r?\n\s*\r?\n/u).map((paragraph, index) => ({
    text: paragraph, kind: item.type === 'bookmark' ? 'snapshot' : 'paragraph', blockId: 'sample-' + index,
  }));
}

export function search(state: SimulationState, query: string, options: SaveSphereSearchOptions = {}): SaveSphereSearchResponse {
  const terms = [...fold(query).matchAll(/"([^"]+)"|([\p{L}\p{N}_-]+)/gu)].map(match => match[1] ?? match[2]);
  if (terms.length === 0) return { results: [], nextOffset: null };
  const hits: SaveSphereSearchResponse['results'] = [];
  for (const item of list(state, { archived: 'any', ...options })) {
    const at = options.dateField === 'created' ? item.createdAt : item.updatedAt;
    if ((options.from && at < options.from) || (options.to && at > options.to)) continue;
    const titleRanges = findRanges(item.title, terms);
    let snippet: SaveSphereSearchResponse['results'][number]['snippet'] = null;
    for (const passage of passages(state, item)) {
      const ranges = findRanges(passage.text, terms);
      if (!ranges) continue;
      snippet = { ...passage, ranges };
      break;
    }
    if (titleRanges || snippet) hits.push({ item, titleRanges: titleRanges ?? [], snippet, score: titleRanges ? -2 : -1 });
  }
  const result = page(hits.sort((left, right) => left.score - right.score), options.offset ?? 0, options.limit ?? 20);
  return { results: result.rows, nextOffset: result.nextOffset };
}
