import * as Y from 'yjs';
import { transaction } from '@dude-devtools/sqlite-store';
import { DEFAULT_TIER_SETTINGS, MS_PER_DAY, TIER_LIMITS, diffLines, noteBodyDocId, planThinning, validateTierSettings, isNoteLikeItemType } from '@dude-devtools/savesphere';
import type { HistorySnapshot, TierSettings } from '@dude-devtools/savesphere';
import { createNoteDoc, extractPassages } from '@dude-devtools/savesphere-doc';
import type {
  SaveSphereHistoryCompareResponse, SaveSphereHistoryContent, SaveSphereHistoryKind, SaveSphereHistoryResponse, SaveSphereHistoryRestoreResponse, SaveSphereHistorySettings,
  SaveSphereHistorySource, SaveSphereHistoryVersion,
} from '@dude-devtools/contracts/hub';
import { SAVESPHERE_HISTORY_DEFAULT_LIMIT, SAVESPHERE_HISTORY_MAX_LIMIT, SAVESPHERE_HISTORY_TEXT_MAX_BYTES, SAVESPHERE_NAMED_VERSIONS_MAX, SAVESPHERE_HISTORY_TIERS_KEY } from '@dude-devtools/contracts/hub';
import { SaveSphereError, auditEvent, clampLimit, commit, decodeCursor, encodeCursor, iso } from './context.js';
import type { SaveSphereActor, SaveSphereContext } from './context.js';
import type { DocStore } from './docs/doc-store.js';
import type { ItemsService } from './items-service.js';
import { ownerTitleOf } from './links-service.js';

/**
 * Version history (32-SS2, Milestone 873, PD-165, PD-166, PD-170): the owner's view of an item's past, its restore, the tier setting and the daily thinning.
 * Online-only (PD-170): nothing here reaches a replica.
 *
 * A VERSION is either a document snapshot (`doc.<snapshotId>`: an `idle`, `named`, `pre-restore` or `restore-base` full state, PD-166) or a metadata revision
 * (`meta.<revision>`: the title, pin, archive and trash state as of that revision, recorded by migration 0011's triggers). `list` merges both, newest first.
 * `compare` returns the plain text of two versions of the same source (or of one and `current`) with a line diff; the Hub does no heavier diff than that.
 * `restore` of a document version delegates to `DocStore.restoreSnapshot` (a `pre-restore` snapshot first, then forward updates of at most 64 KiB, PD-161); a
 * restore of a metadata version re-applies title, pin and archive through the items service as a NEW revision, so the state it replaces is itself a version.
 * Neither deletes anything: history only grows, and only `thin` removes (idle snapshots and metadata revisions past the keep-all tier, never `named` or
 * `pre-restore` snapshots, and no blob: attachments are never read here, so an `original` file is out of reach by construction).
 *
 * Audit rows carry ids, source and counts only (`savesphere.version-restored`, `savesphere.history-thinned`, `savesphere.settings-changed`); a title or a body never.
 */
export interface HistoryListQuery {
  limit?: number;
  cursor?: string;
}

export interface ThinResult {
  /** Items whose history was examined. */
  items: number;
  /** Document snapshots and metadata revisions removed. */
  snapshots: number;
  revisions: number;
}

export interface HistoryService {
  list(itemId: string, query?: HistoryListQuery): SaveSphereHistoryResponse;
  compare(itemId: string, from: string, to: string): SaveSphereHistoryCompareResponse;
  restore(itemId: string, versionId: string, actor: SaveSphereActor): SaveSphereHistoryRestoreResponse;
  /** Saves the note body as it is now under `label` (kept for ever by thinning); `not-found` for an item without a note body. */
  nameVersion(itemId: string, label: string, actor: SaveSphereActor): SaveSphereHistoryVersion;
  getSettings(): SaveSphereHistorySettings;
  /** Validates against the floors of PD-165 (`invalid` with every reason), stores the tiers and audits `settings-changed`. */
  updateSettings(input: unknown, actor: SaveSphereActor): SaveSphereHistorySettings;
  /** The `savesphere.history-thin` job's run: applies the owner's tiers to every item whose oldest history is past the keep-all tier. */
  thin(): ThinResult;
}

interface SnapshotRow { id: string; seq: number; bytes: number; kind: string; label: string | null; created_at: string }
interface RevisionRow { revision: number; title: string; pinned: number; archived: number; trashed: number; created_at: string; actor?: string | null }
interface Cursor { at: string; key: string }

const isCursor = (value: unknown): value is Cursor => typeof value === 'object' && value !== null && typeof (value as Cursor).at === 'string' && typeof (value as Cursor).key === 'string';
const docKey = (id: string): string => `d${id}`;
const metaKey = (revision: number): string => `m${String(revision).padStart(10, '0')}`;

/** Cuts `text` to at most `maxBytes` of UTF-8 without splitting a character. */
function clipUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return { text, truncated: false };
  let end = Math.min(text.length, maxBytes);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > maxBytes) end = Math.floor(end * 0.9);
  const cut = text.slice(0, end);
  return { text: /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut, truncated: true };
}

const textOfState = (state: Uint8Array, titleOf: (itemId: string) => string | undefined): string => {
  const doc = createNoteDoc();
  try {
    Y.applyUpdate(doc, state);
    // The history is the owner's: a link by ID reads as the linked item's title now.
    return extractPassages(doc, { titleOf }).map((passage) => passage.text).join('\n');
  } finally {
    doc.destroy();
  }
};

const yesNo = (value: boolean | number): string => (value === true || value === 1 ? 'yes' : 'no');
const metadataText = (row: { title: string; pinned: boolean | number; archived: boolean | number; trashed: boolean | number }): string =>
  [`Title: ${row.title}`, `Pinned: ${yesNo(row.pinned)}`, `Archived: ${yesNo(row.archived)}`, `In trash: ${yesNo(row.trashed)}`].join('\n');

export function createHistoryService(ctx: SaveSphereContext, deps: { items: ItemsService; docs: DocStore }): HistoryService {
  const { db } = ctx;
  const { items, docs } = deps;

  const requireItem = (itemId: string) => {
    const item = items.get(itemId);
    if (item === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
    return item;
  };

  const versionOfSnapshot = (row: SnapshotRow): SaveSphereHistoryVersion => ({
    id: `doc.${row.id}`, source: 'document', kind: row.kind as SaveSphereHistoryKind, createdAt: row.created_at, label: row.label, seq: row.seq, revision: null, bytes: row.bytes,
  });
  const versionOfRevision = (itemId: string, row: RevisionRow): SaveSphereHistoryVersion => ({
    id: `meta.${row.revision}`, source: 'metadata', kind: 'metadata', createdAt: row.created_at, label: null, seq: null, revision: row.revision, bytes: null, ...(row.actor === 'ai' ? { actor: 'ai' as const } : {}),
  });

  function list(itemId: string, query: HistoryListQuery = {}): SaveSphereHistoryResponse {
    const item = requireItem(itemId);
    const limit = clampLimit(query.limit, SAVESPHERE_HISTORY_DEFAULT_LIMIT, SAVESPHERE_HISTORY_MAX_LIMIT);
    const cursor = decodeCursor(query.cursor, isCursor);
    const entries: Array<{ at: string; key: string; version: SaveSphereHistoryVersion }> = [];
    if (isNoteLikeItemType(item.type)) {
      // The version history is the note body's (PD-218): the snapshots of an item's other documents (a canvas, an annotation layer) are not listed here.
      const docId = noteBodyDocId(itemId);
      const rows = (cursor === undefined
        ? db.prepare("SELECT id, seq, bytes, kind, label, created_at FROM doc_snapshots WHERE doc_id = ? ORDER BY created_at DESC, id DESC LIMIT ?").all(docId, limit + 1)
        : db.prepare("SELECT id, seq, bytes, kind, label, created_at FROM doc_snapshots WHERE doc_id = ? AND (created_at < ? OR (created_at = ? AND ('d' || id) < ?)) ORDER BY created_at DESC, id DESC LIMIT ?")
          .all(docId, cursor.at, cursor.at, cursor.key, limit + 1)) as unknown as SnapshotRow[];
      for (const row of rows) entries.push({ at: row.created_at, key: docKey(row.id), version: versionOfSnapshot(row) });
    }
    const revisions = (cursor === undefined
      ? db.prepare('SELECT revision, title, pinned, archived, trashed, created_at, actor FROM item_revisions WHERE item_id = ? ORDER BY created_at DESC, revision DESC LIMIT ?').all(itemId, limit + 1)
      : db.prepare("SELECT revision, title, pinned, archived, trashed, created_at, actor FROM item_revisions WHERE item_id = ? AND (created_at < ? OR (created_at = ? AND printf('m%010d', revision) < ?)) ORDER BY created_at DESC, revision DESC LIMIT ?")
        .all(itemId, cursor.at, cursor.at, cursor.key, limit + 1)) as unknown as RevisionRow[];
    for (const row of revisions) entries.push({ at: row.created_at, key: metaKey(row.revision), version: versionOfRevision(itemId, row) });
    entries.sort((a, b) => (a.at === b.at ? (a.key < b.key ? 1 : a.key > b.key ? -1 : 0) : a.at < b.at ? 1 : -1));
    const page = entries.slice(0, limit);
    const last = page[page.length - 1];
    return { itemId, versions: page.map((entry) => entry.version), nextCursor: entries.length > limit && last !== undefined ? encodeCursor({ at: last.at, key: last.key }) : null };
  }

  function snapshotRow(itemId: string, snapshotId: string): (SnapshotRow & { state: Uint8Array }) | undefined {
    return db.prepare('SELECT id, seq, bytes, kind, label, created_at, state FROM doc_snapshots WHERE id = ? AND doc_id = ?').get(snapshotId, noteBodyDocId(itemId)) as (SnapshotRow & { state: Uint8Array }) | undefined;
  }
  function revisionRow(itemId: string, revision: number): RevisionRow | undefined {
    return db.prepare('SELECT revision, title, pinned, archived, trashed, created_at, actor FROM item_revisions WHERE item_id = ? AND revision = ?').get(itemId, revision) as RevisionRow | undefined;
  }

  /** `doc.<id>` or `meta.<n>` to its parts; anything else is `invalid`. */
  function parseVersion(versionId: string): { source: SaveSphereHistorySource; key: string } {
    const match = /^(doc|meta)\.([A-Za-z0-9_-]{1,64})$/.exec(versionId);
    if (match === null) throw new SaveSphereError('invalid', 'That is not a version id.');
    return { source: match[1] === 'doc' ? 'document' : 'metadata', key: match[2] as string };
  }

  function resolve(itemId: string, ref: string, source: SaveSphereHistorySource): SaveSphereHistoryContent {
    if (ref === 'current') {
      if (source === 'document') {
        const clipped = clipUtf8(textOfState(docs.getState(itemId).state, ownerTitleOf(db)), SAVESPHERE_HISTORY_TEXT_MAX_BYTES);
        return { id: 'current', source, kind: 'current', createdAt: null, label: null, text: clipped.text, truncated: clipped.truncated };
      }
      const now = requireItem(itemId);
      return { id: 'current', source, kind: 'current', createdAt: null, label: null, text: metadataText({ title: now.title, pinned: now.pinned, archived: now.archived, trashed: now.trashedAt !== null }), truncated: false };
    }
    const parsed = parseVersion(ref);
    if (parsed.source === 'document') {
      const row = snapshotRow(itemId, parsed.key);
      if (row === undefined) throw new SaveSphereError('not-found', 'That version does not exist.');
      const clipped = clipUtf8(textOfState(row.state, ownerTitleOf(db)), SAVESPHERE_HISTORY_TEXT_MAX_BYTES);
      return { id: ref, source, kind: row.kind as SaveSphereHistoryKind, createdAt: row.created_at, label: row.label, text: clipped.text, truncated: clipped.truncated };
    }
    const row = /^[0-9]{1,9}$/.test(parsed.key) ? revisionRow(itemId, Number(parsed.key)) : undefined;
    if (row === undefined) throw new SaveSphereError('not-found', 'That version does not exist.');
    return { id: ref, source, kind: 'metadata', createdAt: row.created_at, label: null, text: metadataText({ title: row.title, pinned: row.pinned, archived: row.archived, trashed: row.trashed }), truncated: false };
  }

  function compare(itemId: string, from: string, to: string): SaveSphereHistoryCompareResponse {
    const item = requireItem(itemId);
    if (from === 'current' && to === 'current') throw new SaveSphereError('invalid', 'Choose at least one saved version to compare.');
    const sources = [from, to].filter((ref) => ref !== 'current').map((ref) => parseVersion(ref).source);
    const source: SaveSphereHistorySource = sources[0] ?? 'document';
    if (sources.some((s) => s !== source)) throw new SaveSphereError('invalid', 'Compare two document versions or two metadata versions, not one of each.');
    if (source === 'document' && !isNoteLikeItemType(item.type)) throw new SaveSphereError('not-found', 'That version does not exist.');
    const left = resolve(itemId, from, source);
    const right = resolve(itemId, to, source);
    const diff = diffLines(left.text, right.text);
    return { itemId, from: left, to: right, lines: diff.lines, added: diff.added, removed: diff.removed, approximate: diff.approximate };
  }

  function restore(itemId: string, versionId: string, actor: SaveSphereActor): SaveSphereHistoryRestoreResponse {
    const item = requireItem(itemId);
    const parsed = parseVersion(versionId);
    let changed: boolean;
    let preRestoreVersionId: string | null = null;
    let seq: number | null = null;
    if (parsed.source === 'document') {
      if (!isNoteLikeItemType(item.type) || snapshotRow(itemId, parsed.key) === undefined) throw new SaveSphereError('not-found', 'That version does not exist.');
      const result = docs.restoreSnapshot(itemId, parsed.key);
      changed = result.changed;
      preRestoreVersionId = result.preRestoreId === null ? null : `doc.${result.preRestoreId}`;
      seq = result.seq;
    } else {
      const row = /^[0-9]{1,9}$/.test(parsed.key) ? revisionRow(itemId, Number(parsed.key)) : undefined;
      if (row === undefined) throw new SaveSphereError('not-found', 'That version does not exist.');
      const result = items.update(itemId, { basedOnRevision: item.revision, patch: { title: row.title, pinned: row.pinned === 1, archived: row.archived === 1 } }, actor);
      changed = result.status !== 'unchanged';
    }
    if (changed) {
      commit(ctx, () => auditEvent(ctx, {
        event: 'savesphere.version-restored', actor, at: ctx.now(), dedupeKey: `version.restored:${ctx.newId()}`,
        detail: { itemId, versionId, source: parsed.source, ...(preRestoreVersionId === null ? {} : { preRestoreVersionId }) },
      }));
    }
    return { itemId, restoredVersionId: versionId, preRestoreVersionId, changed, seq };
  }

  function nameVersion(itemId: string, label: string, actor: SaveSphereActor): SaveSphereHistoryVersion {
    const item = requireItem(itemId);
    if (!isNoteLikeItemType(item.type) || item.trashedAt !== null) throw new SaveSphereError('not-found', 'That item has no note to save a version of.');
    const name = label.trim();
    if (name === '') throw new SaveSphereError('invalid', 'Give the version a name.');
    const named = db.prepare("SELECT COUNT(*) AS n FROM doc_snapshots WHERE doc_id = ? AND kind = 'named'").get(noteBodyDocId(itemId)) as { n: number };
    if (Number(named.n) >= SAVESPHERE_NAMED_VERSIONS_MAX) throw new SaveSphereError('invalid', `An item keeps at most ${SAVESPHERE_NAMED_VERSIONS_MAX} named versions.`);
    const snapshotId = commit(ctx, () => {
      const id = docs.createSnapshot(itemId, 'named', { label: name });
      auditEvent(ctx, { event: 'savesphere.version-named', actor, at: ctx.now(), dedupeKey: `version.named:${ctx.newId()}`, detail: { itemId, versionId: `doc.${id}` } });
      return id;
    });
    return versionOfSnapshot(snapshotRow(itemId, snapshotId) as SnapshotRow);
  }

  function getSettings(): SaveSphereHistorySettings {
    const row = db.prepare('SELECT value, updated_at FROM settings WHERE key = ?').get(SAVESPHERE_HISTORY_TIERS_KEY) as { value: string; updated_at: string } | undefined;
    let tiers: TierSettings = DEFAULT_TIER_SETTINGS;
    let updatedAt: string | null = null;
    if (row !== undefined) {
      try {
        const checked = validateTierSettings(JSON.parse(row.value));
        // A stored value that no longer passes the floors (an older build, a hand edit) never weakens history: the defaults apply.
        if (checked.ok) { tiers = checked.settings; updatedAt = row.updated_at; }
      } catch { /* unreadable: defaults */ }
    }
    return {
      tiers: { ...tiers },
      defaults: { ...DEFAULT_TIER_SETTINGS },
      limits: { keepAllDays: { ...TIER_LIMITS.keepAllDays }, dailyUntilDays: { ...TIER_LIMITS.dailyUntilDays }, minDailySpanDays: TIER_LIMITS.minDailySpanDays },
      updatedAt,
    };
  }

  function updateSettings(input: unknown, actor: SaveSphereActor): SaveSphereHistorySettings {
    const checked = validateTierSettings(input);
    if (!checked.ok) throw new SaveSphereError('invalid', checked.errors.join('. ') + '.');
    commit(ctx, () => {
      const at = ctx.now();
      db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
        .run(SAVESPHERE_HISTORY_TIERS_KEY, JSON.stringify(checked.settings), iso(at));
      auditEvent(ctx, {
        event: 'savesphere.settings-changed', actor, at, dedupeKey: `settings.changed:${ctx.newId()}`,
        detail: { setting: SAVESPHERE_HISTORY_TIERS_KEY, keepAllDays: checked.settings.keepAllDays, dailyUntilDays: checked.settings.dailyUntilDays },
      });
    });
    return getSettings();
  }

  function thin(): ThinResult {
    const at = ctx.now();
    const tiers = getSettings().tiers;
    const cutoff = iso(at - tiers.keepAllDays * MS_PER_DAY);
    const candidates = db.prepare("SELECT item_id FROM doc_snapshots WHERE kind = 'idle' AND created_at < ? UNION SELECT item_id FROM item_revisions WHERE created_at < ? ORDER BY 1")
      .all(cutoff, cutoff) as unknown as Array<{ item_id: string }>;
    const result: ThinResult = { items: candidates.length, snapshots: 0, revisions: 0 };
    for (const { item_id: itemId } of candidates) {
      const snapshots = db.prepare('SELECT id, doc_id, kind, created_at FROM doc_snapshots WHERE item_id = ?').all(itemId) as unknown as Array<{ id: string; doc_id: string; kind: string; created_at: string }>;
      const revisions = db.prepare('SELECT revision, created_at FROM item_revisions WHERE item_id = ?').all(itemId) as unknown as Array<{ revision: number; created_at: string }>;
      // Each document is thinned on its own (PD-218), so thinning one never removes the only recent snapshot of another; the metadata revisions are thinned with the note body.
      const bodyId = noteBodyDocId(itemId);
      const groups = new Map<string, HistorySnapshot[]>([[bodyId, revisions.map((row): HistorySnapshot => ({ id: `m:${row.revision}`, kind: 'metadata', createdAt: Date.parse(row.created_at) }))]]);
      for (const row of snapshots) {
        const group = groups.get(row.doc_id) ?? [];
        group.push({ id: `d:${row.id}`, kind: row.kind === 'idle' ? 'idle' : row.kind === 'named' ? 'named' : 'pre-restore', createdAt: Date.parse(row.created_at) });
        groups.set(row.doc_id, group);
      }
      for (const history of groups.values()) {
        const plan = planThinning(history, at, tiers);
        if (plan.remove.length === 0) continue;
        transaction(db, () => {
          for (const id of plan.remove) {
            if (id.startsWith('d:')) { db.prepare('DELETE FROM doc_snapshots WHERE id = ? AND item_id = ?').run(id.slice(2), itemId); result.snapshots += 1; }
            else { db.prepare('DELETE FROM item_revisions WHERE item_id = ? AND revision = ?').run(itemId, Number(id.slice(2))); result.revisions += 1; }
          }
        });
      }
    }
    if (result.snapshots + result.revisions > 0) {
      commit(ctx, () => auditEvent(ctx, {
        event: 'savesphere.history-thinned', actor: { kind: 'system' }, at, dedupeKey: `history.thinned:${ctx.newId()}`,
        detail: { items: result.items, snapshots: result.snapshots, revisions: result.revisions },
      }));
    }
    return result;
  }

  return { list, compare, restore, nameVersion, getSettings, updateSettings, thin };
}
