import { MIRROR_BASE_BODY_MAX_CHARS, MIRROR_FRONT_MATTER_STORE_MAX, isMirrorGrantId, isMirrorItemId } from '@dude-devtools/contracts';
import { DESKTOP_MIRROR_CANVAS_JSON_MAX_CHARS, DESKTOP_MIRROR_CANVAS_SVG_MAX_CHARS, DESKTOP_MIRROR_INK_SIDECARS_MAX, DESKTOP_MIRROR_INK_SVG_MAX_CHARS } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { DesktopMirrorIncomingResult, DesktopMirrorPushInkSidecar, DesktopMirrorPushPayload, DesktopMirrorScope } from '@dude-devtools/contracts/shared/models/platform-bridge.model';

/**
 * Strict parsers for every argument the renderer can send to a mirror channel (32-SS3, Milestone 919 part B). A parser returns the cleaned value or null; nothing is coerced, an unknown key is a
 * refusal, a plain object is required, and every string and list has a bound. `mirror-bridge.spec.ts` drives them with hostile values.
 */

export const MIRROR_BODY_MAX_CHARS = 8_000_000;
export const MIRROR_TITLE_MAX_CHARS_IN = 1000;
export const MIRROR_SCOPE_NOTEBOOKS_MAX = 500;
export const MIRROR_PUSH_LIST_MAX = 200;
export const MIRROR_INITIAL_BATCH_MAX = 100;
export const MIRROR_INITIAL_BATCH_DEFAULT = 50;

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const closed = (v: unknown, allowed: readonly string[]): Record<string, unknown> | null => {
  if (!isPlain(v)) return null;
  for (const key of Object.keys(v)) if (!allowed.includes(key)) return null;
  return v;
};
const str = (v: unknown, max: number, min = 0): v is string => typeof v === 'string' && v.length >= min && v.length <= max;
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const SHA = /^[0-9a-f]{64}$/;
const COLLECTION_ID = /^[A-Za-z0-9_-]{8,64}$/;
const INK_BLOCK_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function parseScope(value: unknown): DesktopMirrorScope | null {
  const o = closed(value, ['all', 'notebookIds']);
  if (o === null) return null;
  if (o['all'] === true) return o['notebookIds'] === undefined ? { all: true } : null;
  if (o['all'] !== undefined && o['all'] !== false) return null;
  const ids = o['notebookIds'];
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MIRROR_SCOPE_NOTEBOOKS_MAX || !ids.every((id) => typeof id === 'string' && COLLECTION_ID.test(id))) return null;
  return { notebookIds: [...new Set(ids as string[])].sort() };
}

export function parsePreviewParams(value: unknown): { rootPath: string; scope: DesktopMirrorScope } | null {
  const o = closed(value, ['rootPath', 'scope']);
  if (o === null || !str(o['rootPath'], 1024, 1)) return null;
  const scope = parseScope(o['scope']);
  return scope === null ? null : { rootPath: o['rootPath'], scope };
}

export function parseConfirmParams(value: unknown): { token: string } | null {
  const o = closed(value, ['token']);
  return o !== null && str(o['token'], 128, 8) ? { token: o['token'] } : null;
}

export function parseRevokeParams(value: unknown): { grantId: string } | null {
  const o = closed(value, ['grantId']);
  return o !== null && isMirrorGrantId(o['grantId']) ? { grantId: o['grantId'] } : null;
}

export function parseInitialSyncParams(value: unknown): { grantId: string; completedThrough?: string; limit: number; restart: boolean } | null {
  const o = closed(value, ['grantId', 'completedThrough', 'limit', 'restart']);
  if (o === null || !isMirrorGrantId(o['grantId'])) return null;
  if (o['completedThrough'] !== undefined && !isMirrorItemId(o['completedThrough'])) return null;
  if (o['limit'] !== undefined && !isInt(o['limit'], 1, MIRROR_INITIAL_BATCH_MAX)) return null;
  if (o['restart'] !== undefined && typeof o['restart'] !== 'boolean') return null;
  return {
    grantId: o['grantId'],
    ...(o['completedThrough'] === undefined ? {} : { completedThrough: o['completedThrough'] as string }),
    limit: (o['limit'] as number | undefined) ?? MIRROR_INITIAL_BATCH_DEFAULT,
    restart: o['restart'] === true,
  };
}

export function parsePushPayload(value: unknown): DesktopMirrorPushPayload | null {
  const o = closed(value, ['itemId', 'type', 'title', 'trashed', 'body', 'tags', 'notebooks', 'collectionIds', 'created', 'updated', 'url', 'attachments', 'inkSidecars', 'canvas']);
  if (o === null || !isMirrorItemId(o['itemId']) || (o['type'] !== 'note' && o['type'] !== 'bookmark' && o['type'] !== 'canvas' && o['type'] !== 'file') || !str(o['title'], MIRROR_TITLE_MAX_CHARS_IN) || typeof o['trashed'] !== 'boolean') return null;
  if (!str(o['body'], MIRROR_BODY_MAX_CHARS) || !str(o['created'], 64) || !str(o['updated'], 64)) return null;
  if (o['url'] !== undefined && o['url'] !== null && !str(o['url'], 4096)) return null;
  const tags = o['tags'];
  if (!Array.isArray(tags) || tags.length > MIRROR_PUSH_LIST_MAX || !tags.every((t) => str(t, 200))) return null;
  const collectionIds = o['collectionIds'];
  if (!Array.isArray(collectionIds) || collectionIds.length > MIRROR_PUSH_LIST_MAX || !collectionIds.every((id) => typeof id === 'string' && COLLECTION_ID.test(id))) return null;
  const notebooksIn = o['notebooks'];
  if (!Array.isArray(notebooksIn) || notebooksIn.length > MIRROR_PUSH_LIST_MAX) return null;
  const notebooks: DesktopMirrorPushPayload['notebooks'][number][] = [];
  for (const n of notebooksIn) {
    const e = closed(n, ['id', 'name', 'parentId']);
    if (e === null || typeof e['id'] !== 'string' || !COLLECTION_ID.test(e['id']) || !str(e['name'], 500)) return null;
    if (e['parentId'] !== null && !(typeof e['parentId'] === 'string' && COLLECTION_ID.test(e['parentId']))) return null;
    notebooks.push({ id: e['id'], name: e['name'], parentId: e['parentId'] as string | null });
  }
  const attIn = o['attachments'];
  if (!Array.isArray(attIn) || attIn.length > MIRROR_PUSH_LIST_MAX) return null;
  const attachments: DesktopMirrorPushPayload['attachments'][number][] = [];
  for (const a of attIn) {
    const e = closed(a, ['id', 'sha256', 'name', 'size']);
    if (e === null || !isMirrorItemId(e['id']) || typeof e['sha256'] !== 'string' || !SHA.test(e['sha256']) || !str(e['name'], 500) || !isInt(e['size'], 0, Number.MAX_SAFE_INTEGER)) return null;
    attachments.push({ id: e['id'], sha256: e['sha256'], name: e['name'], size: e['size'] });
  }
  const inkIn = o['inkSidecars'];
  const inkSidecars: DesktopMirrorPushInkSidecar[] = [];
  if (inkIn !== undefined) {
    if (!Array.isArray(inkIn) || inkIn.length > DESKTOP_MIRROR_INK_SIDECARS_MAX) return null;
    for (const s of inkIn) {
      const e = closed(s, ['blockId', 'svg']);
      if (e === null || typeof e['blockId'] !== 'string' || !INK_BLOCK_ID.test(e['blockId']) || !str(e['svg'], DESKTOP_MIRROR_INK_SVG_MAX_CHARS) || !(e['svg'] as string).startsWith('<svg ')) return null;
      inkSidecars.push({ blockId: e['blockId'], svg: e['svg'] as string });
    }
  }
  // A canvas item's two read-only files: required for a live canvas, refused on any other type. Both must look like what the exporter writes (an SVG document and a JSON object).
  let canvas: DesktopMirrorPushPayload['canvas'];
  if (o['canvas'] !== undefined) {
    const e = closed(o['canvas'], ['svg', 'json']);
    if (o['type'] !== 'canvas' || e === null || !str(e['svg'], DESKTOP_MIRROR_CANVAS_SVG_MAX_CHARS) || !(e['svg'] as string).startsWith('<svg ') || !str(e['json'], DESKTOP_MIRROR_CANVAS_JSON_MAX_CHARS) || !(e['json'] as string).startsWith('{')) return null;
    canvas = { svg: e['svg'] as string, json: e['json'] as string };
  } else if (o['type'] === 'canvas' && o['trashed'] === false) return null;
  if (o['type'] === 'canvas' && o['body'] !== '') return null;
  return {
    itemId: o['itemId'], type: o['type'], title: o['title'], trashed: o['trashed'], body: o['body'], tags: [...(tags as string[])], notebooks, collectionIds: [...(collectionIds as string[])],
    created: o['created'], updated: o['updated'], ...(o['url'] === undefined ? {} : { url: o['url'] as string | null }), attachments, ...(inkSidecars.length === 0 ? {} : { inkSidecars }), ...(canvas === undefined ? {} : { canvas }),
  };
}

// ---- Milestone 920: the incoming side -----------------------------------------------------------------------------------------------------------

export const MIRROR_TAKE_DEFAULT = 20;
export const MIRROR_TAKE_MAX = 50;
export const MIRROR_ATTENTION_PARSE_MAX = 50;
const EVENT_ID = /^[0-9a-f-]{36}$/;
const REFUSALS: readonly string[] = ['too-large', 'not-note', 'invalid', 'unavailable'];

export function parseTakeParams(value: unknown): { limit: number } | null {
  if (value === undefined) return { limit: MIRROR_TAKE_DEFAULT };
  const o = closed(value, ['limit']);
  if (o === null) return null;
  if (o['limit'] !== undefined && !isInt(o['limit'], 1, MIRROR_TAKE_MAX)) return null;
  return { limit: (o['limit'] as number | undefined) ?? MIRROR_TAKE_DEFAULT };
}

export function parseAttentionParams(value: unknown): { grantId: string; limit: number } | null {
  const o = closed(value, ['grantId', 'limit']);
  if (o === null || !isMirrorGrantId(o['grantId'])) return null;
  if (o['limit'] !== undefined && !isInt(o['limit'], 1, MIRROR_ATTENTION_PARSE_MAX)) return null;
  return { grantId: o['grantId'], limit: (o['limit'] as number | undefined) ?? 20 };
}

export function parseShowConflictParams(value: unknown): { grantId: string; itemId: string } | null {
  const o = closed(value, ['grantId', 'itemId']);
  return o !== null && isMirrorGrantId(o['grantId']) && isMirrorItemId(o['itemId']) ? { grantId: o['grantId'], itemId: o['itemId'] } : null;
}

/** The renderer's answer to an incoming event: a closed shape, every string bounded (the base body at most 2 MiB characters, the raw front matter at most 64 KiB). */
export function parseIncomingResult(value: unknown): DesktopMirrorIncomingResult | null {
  if (!isPlain(value) || typeof value['eventId'] !== 'string' || !EVENT_ID.test(value['eventId'])) return null;
  const eventId = value['eventId'];
  switch (value['outcome']) {
    case 'applied':
    case 'created': {
      const o = closed(value, ['eventId', 'outcome', 'itemId', 'base', 'frontMatterRaw', 'warning']);
      if (o === null || !isMirrorItemId(o['itemId']) || typeof o['base'] !== 'string' || o['base'].length > MIRROR_BASE_BODY_MAX_CHARS) return null;
      if (o['frontMatterRaw'] !== null && !(typeof o['frontMatterRaw'] === 'string' && o['frontMatterRaw'].length <= MIRROR_FRONT_MATTER_STORE_MAX)) return null;
      if (o['warning'] !== undefined && o['warning'] !== 'front-matter-refused') return null;
      const common = { eventId, itemId: o['itemId'], base: o['base'], frontMatterRaw: o['frontMatterRaw'] as string | null, ...(o['warning'] === undefined ? {} : { warning: 'front-matter-refused' as const }) };
      return value['outcome'] === 'applied' ? { ...common, outcome: 'applied' } : { ...common, outcome: 'created' };
    }
    case 'trashed':
    case 'conflict': {
      const o = closed(value, ['eventId', 'outcome', 'itemId']);
      if (o === null || !isMirrorItemId(o['itemId'])) return null;
      return { eventId, outcome: value['outcome'], itemId: o['itemId'] };
    }
    case 'ignored':
    case 'retry': return closed(value, ['eventId', 'outcome']) === null ? null : { eventId, outcome: value['outcome'] };
    case 'refused': {
      const o = closed(value, ['eventId', 'outcome', 'reason']);
      if (o === null || typeof o['reason'] !== 'string' || !REFUSALS.includes(o['reason'])) return null;
      return { eventId, outcome: 'refused', reason: o['reason'] as 'too-large' | 'not-note' | 'invalid' | 'unavailable' };
    }
    default: return null;
  }
}
