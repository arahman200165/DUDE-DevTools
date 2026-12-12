import { isBlockId, isItemId, isSha256Hex } from '../ids.js';
import { isAttachmentRole } from '../attachment.js';
import { isLinkKind } from '../item.js';
import { EXPORT_STATE_FORMAT_ID, EXPORT_STRUCTURE_FORMAT_ID, EXPORT_FORMAT_VERSION } from './format.js';
import type { ExportNoteState, ExportStructure } from './format.js';
import { isSafeExportPath } from './paths.js';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isStr = (value: unknown): value is string => typeof value === 'string';
const isNullableStr = (value: unknown): value is string | null => value === null || typeof value === 'string';
const isBool = (value: unknown): value is boolean => typeof value === 'boolean';
const isInstant = (value: unknown): value is string => isStr(value) && !Number.isNaN(Date.parse(value));
const isNullableInstant = (value: unknown): value is string | null => value === null || isInstant(value);
const isId = (value: unknown): value is string => isStr(value) && value.length > 0 && value.length <= 64 && /^[A-Za-z0-9_-]+$/.test(value);
const isNullableId = (value: unknown): value is string | null => value === null || isId(value);

export interface StructureProblem { path: string; message: string }

/**
 * Validates the parsed `structure.json` shape (an import must not trust a package that passed its checksums but was made by a buggy writer): closed
 * enums, safe paths, ids, no duplicate ids, every membership, link, attachment and conflict reference pointing at something present. Returns every problem.
 */
export function validateExportStructure(json: unknown, exportId: string): StructureProblem[] {
  const problems: StructureProblem[] = [];
  const bad = (path: string, message: string): void => { problems.push({ path, message }); };
  if (!isRecord(json) || json['format'] !== EXPORT_STRUCTURE_FORMAT_ID || json['version'] !== EXPORT_FORMAT_VERSION) return [{ path: '$', message: 'Not a structure document.' }];
  if (json['exportId'] !== exportId) bad('exportId', 'Belongs to another export.');
  const list = (key: string): unknown[] => {
    const value = json[key];
    if (Array.isArray(value)) return value;
    bad(key, 'Must be a list.');
    return [];
  };
  const itemIds = new Set<string>();
  const collectionIds = new Set<string>();
  const items = list('items');
  const collections = list('collections');
  const tags = list('tags');
  const links = list('links');
  const attachments = list('attachments');
  collections.forEach((raw, i) => {
    const at = `collections[${i}]`;
    if (!isRecord(raw) || !isId(raw['id']) || !isStr(raw['name']) || !isNullableId(raw['parentId']) || typeof raw['sort'] !== 'number' || !isNullableInstant(raw['trashedAt']) || !isInstant(raw['createdAt']) || !isInstant(raw['updatedAt'])) { bad(at, 'Malformed collection.'); return; }
    if (collectionIds.has(raw['id'])) bad(at, 'Duplicate collection id.');
    collectionIds.add(raw['id']);
  });
  collections.forEach((raw, i) => { if (isRecord(raw) && isStr(raw['parentId']) && !collectionIds.has(raw['parentId'])) bad(`collections[${i}].parentId`, 'Unknown parent.'); });
  tags.forEach((raw, i) => { if (!isRecord(raw) || !isId(raw['id']) || !isStr(raw['name']) || raw['name'].length === 0) bad(`tags[${i}]`, 'Malformed tag.'); });
  items.forEach((raw, i) => {
    const at = `items[${i}]`;
    if (!isRecord(raw)) { bad(at, 'Malformed item.'); return; }
    const ok = isItemId(raw['id']) && (raw['type'] === 'note' || raw['type'] === 'file' || raw['type'] === 'canvas') && isStr(raw['title']) && isInstant(raw['createdAt']) && isInstant(raw['updatedAt'])
      && isBool(raw['pinned']) && isBool(raw['archived']) && isNullableInstant(raw['trashedAt']) && isBool(raw['needsReview']) && isBool(raw['deletedEdit']) && isNullableId(raw['conflictOf'])
      && Array.isArray(raw['tags']) && raw['tags'].every(isStr) && Array.isArray(raw['collectionIds']) && raw['collectionIds'].every(isId)
      && isStr(raw['markdownPath']) && isSafeExportPath(raw['markdownPath']) && (raw['statePath'] === null || (isStr(raw['statePath']) && isSafeExportPath(raw['statePath'])));
    if (!ok) { bad(at, 'Malformed item.'); return; }
    if (itemIds.has(raw['id'] as string)) bad(at, 'Duplicate item id.');
    itemIds.add(raw['id'] as string);
    if ((raw['type'] === 'note' || raw['type'] === 'canvas') !== (raw['statePath'] !== null)) bad(at, 'Only a note or a canvas has a state part.');
  });
  items.forEach((raw, i) => {
    if (!isRecord(raw)) return;
    if (isStr(raw['conflictOf']) && !itemIds.has(raw['conflictOf'])) bad(`items[${i}].conflictOf`, 'Unknown original.');
    if (Array.isArray(raw['collectionIds'])) for (const id of raw['collectionIds']) if (isStr(id) && !collectionIds.has(id)) bad(`items[${i}].collectionIds`, 'Unknown collection.');
  });
  links.forEach((raw, i) => {
    const at = `links[${i}]`;
    if (!isRecord(raw) || !isId(raw['id']) || !isLinkKind(raw['kind']) || (raw['source'] !== 'wikilink' && raw['source'] !== 'manual') || !isId(raw['fromItemId']) || !isNullableId(raw['toItemId'])
      || !isNullableStr(raw['targetText']) || !isNullableStr(raw['label']) || !isInstant(raw['createdAt'])
      || !(raw['fromBlockId'] === null || isBlockId(raw['fromBlockId'])) || !(raw['toBlockId'] === null || isBlockId(raw['toBlockId']))) { bad(at, 'Malformed link.'); return; }
    if (!itemIds.has(raw['fromItemId'] as string)) bad(at, 'Link from an unknown item.');
    if (isStr(raw['toItemId']) && !itemIds.has(raw['toItemId'])) bad(at, 'Link to an unknown item.');
  });
  attachments.forEach((raw, i) => {
    const at = `attachments[${i}]`;
    if (!isRecord(raw) || !isId(raw['id']) || !isId(raw['itemId']) || !isStr(raw['name']) || !isStr(raw['mediaType']) || typeof raw['size'] !== 'number' || raw['size'] < 0 || !isAttachmentRole(raw['role'])
      || !isSha256Hex(raw['sha256']) || !isNullableInstant(raw['trashedAt']) || !isInstant(raw['createdAt']) || !isStr(raw['path']) || !isSafeExportPath(raw['path']) || !(raw['path'] as string).startsWith('originals/')) { bad(at, 'Malformed attachment.'); return; }
    if (!itemIds.has(raw['itemId'] as string)) bad(at, 'Attachment of an unknown item.');
  });
  return problems;
}

/** Validates the parsed content of `states/<itemId>.json`. */
export function validateExportNoteState(json: unknown, itemId: string): json is ExportNoteState {
  return isRecord(json) && json['format'] === EXPORT_STATE_FORMAT_ID && json['version'] === EXPORT_FORMAT_VERSION && json['itemId'] === itemId
    && (json['docKind'] === undefined || json['docKind'] === 'canvas') && isStr(json['yjsStateBase64']) && /^[A-Za-z0-9+/]*={0,2}$/.test(json['yjsStateBase64']) && json['yjsStateBase64'].length % 4 === 0;
}

export type { ExportStructure };
