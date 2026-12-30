import { SAVESPHERE_GUEST_HISTORY_LIMITS } from '@dude-devtools/contracts/hub';
import type { SaveSphereGuestHistoryResponse } from '@dude-devtools/contracts/hub';
import { isNoteLikeItemType } from '@dude-devtools/savesphere';
import { noteBodyDocId } from '@dude-devtools/savesphere/doc-kinds';
import type { Db } from '@dude-devtools/sqlite-store';
import * as Y from 'yjs';
import { clampLimit, decodeCursor, encodeCursor } from '../context.js';
import { guestCopy } from './guest-copy.js';

/**
 * Version history for a guest with the `history` capability (32-SS6, Milestone 1058, PD-272): the saved versions of a note body, as the owner's history lists them (document versions only: a metadata
 * revision holds old titles and is not told), content deleted before sharing included (the owner chose that; the share dialog says so). A version is rebuilt on a THROWAWAY copy and prepared exactly like
 * the live document (`guest-copy.ts`), then encoded again: stored bytes are never returned and stored history is never written. A version is reachable only through its own item. It decides nothing about
 * access; the caller has asked the grant resolver about the item first.
 */
const isKey = (value: unknown): value is [string, string] => Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'string');

/** The note body whose versions the item has, or undefined (a file, a canvas and a bookmark have no history, for the owner either). */
function historyDoc(db: Db, itemId: string): string | undefined {
  const row = db.prepare('SELECT type FROM items WHERE id = ?').get(itemId) as { type: string } | undefined;
  return row !== undefined && isNoteLikeItemType(row.type) ? noteBodyDocId(itemId) : undefined;
}

/** Throws `SaveSphereError('invalid')` for an unreadable cursor. */
export function guestVersions(db: Db, itemId: string, query: { cursor?: string | undefined; limit?: number | undefined }): SaveSphereGuestHistoryResponse {
  const after = decodeCursor(query.cursor, isKey);
  const limit = clampLimit(query.limit, SAVESPHERE_GUEST_HISTORY_LIMITS.default, SAVESPHERE_GUEST_HISTORY_LIMITS.max);
  const docId = historyDoc(db, itemId);
  if (docId === undefined) return { versions: [], nextCursor: null };
  const rows = db.prepare(
    `SELECT id, created_at AS createdAt FROM doc_snapshots WHERE doc_id = ? AND item_id = ? ${after === undefined ? '' : 'AND (created_at < ? OR (created_at = ? AND id < ?))'} ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).all(docId, itemId, ...(after === undefined ? [] : [after[0], after[0], after[1]]), limit + 1) as unknown as Array<{ id: string; createdAt: string }>;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    versions: page.map((row) => ({ versionId: row.id, createdAt: row.createdAt })),
    nextCursor: rows.length > limit && last !== undefined ? encodeCursor([last.createdAt, last.id]) : null,
  };
}

export type GuestVersion =
  | { status: 'ok'; createdAt: string; state: Uint8Array }
  | { status: 'missing' }
  | { status: 'pending' };

export function guestVersion(db: Db, itemId: string, versionId: string): GuestVersion {
  const docId = historyDoc(db, itemId);
  const row = docId === undefined ? undefined : db.prepare('SELECT state, created_at AS createdAt FROM doc_snapshots WHERE id = ? AND doc_id = ? AND item_id = ?').get(versionId, docId, itemId) as
    { state: Uint8Array; createdAt: string } | undefined;
  if (row === undefined) return { status: 'missing' };
  const copy = guestCopy(row.state, 'note-body', db, itemId);
  if (copy === null) return { status: 'pending' };
  try {
    return { status: 'ok', createdAt: row.createdAt, state: Y.encodeStateAsUpdate(copy) };
  } finally {
    copy.destroy();
  }
}
