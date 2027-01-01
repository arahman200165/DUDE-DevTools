import { LINKS_PER_ITEM_MAX, SYSTEM_LINK_KINDS, isBlockId, isItemId, isLinkKind, isValidLinkLabel, parseWikilinks } from '@dude-devtools/savesphere';
import type { DerivedLink, LinkKind, WikilinkToken } from '@dude-devtools/savesphere';
import { appendFeed } from './change-feed.js';
import { SaveSphereError, clampLimit, commit, decodeCursor, encodeCursor } from './context.js';
import type { SaveSphereContext } from './context.js';
import { isGuestTypedTitle } from './sharing/guest-records.js';

/**
 * Typed links and wikilink resolution (32-SS2, Milestone 865, PD-128, PD-159, PD-162). A link is a row of `links`: `source = 'manual'`
 * for an owner-authored `related` or `source` link and for the system `conflict-of` and `derived-from` links, `source = 'wikilink'` for
 * a link the writer of a document derived from its body. Derived links are replaced by `replaceDerivedLinks` and nothing else touches
 * them; an unresolved wikilink keeps `target_text` with a null target and is resolved when an item with that title appears or is
 * renamed to it. Link changes feed (revision 0) but write no audit event: they carry no security meaning of their own.
 *
 * Title matching is `COLLATE NOCASE`, which folds ASCII only, and scans `items` (no title index exists in migration 0006): fine at the
 * scale measured so far, an index belongs to a later migration if a measurement asks for it.
 */
export interface LinkView {
  id: string;
  kind: LinkKind;
  source: 'wikilink' | 'manual';
  fromItemId: string;
  fromBlockId: string | null;
  /** Null for an unresolved wikilink. */
  toItemId: string | null;
  toBlockId: string | null;
  targetText: string | null;
  label: string | null;
  createdAt: string;
}

export interface BacklinkView {
  linkId: string;
  kind: LinkKind;
  source: 'wikilink' | 'manual';
  label: string | null;
  fromItemId: string;
  fromTitle: string;
  fromTrashed: boolean;
  /** The block in the source that holds the link: the anchor a backlink panel scrolls to. */
  fromBlockId: string | null;
  /** The block in this item the link points at, when it names one. */
  toBlockId: string | null;
  createdAt: string;
  /** The start of the source block's text, so a backlink reads in context. The vault has no passages, so none can come from it. */
  passage: string | null;
}

export interface CreateLinkInput {
  /** A replica's own id for a link it made offline; minted when absent. */
  id?: string;
  fromItemId: string;
  toItemId: string;
  /** `related` or `source`; the system kinds are written by the services only. */
  kind: LinkKind;
  fromBlockId?: string | null;
  toBlockId?: string | null;
  label?: string | null;
}

/** A wikilink the writer could not resolve to an item id, as text (a plain-text `[[Title]]`). */
export interface UnresolvedDerivedLink {
  blockId: string;
  targetText: string;
  label?: string;
}

export interface ReplaceDerivedResult {
  added: number;
  removed: number;
  kept: number;
  /** Inputs dropped: a target that does not exist, a malformed block id or label, a duplicate, or past the per-item limit. */
  skipped: number;
}

export interface ResolvedWikilink {
  token: WikilinkToken;
  itemId: string | null;
}

export interface BacklinkQuery {
  /** Only links that point at this block of the item. */
  blockId?: string;
  includeTrashed?: boolean;
  limit?: number;
  cursor?: string;
}

export interface BacklinkPage {
  links: BacklinkView[];
  nextCursor: string | null;
}

interface LinkRow {
  id: string;
  from_item_id: string;
  from_block_id: string | null;
  to_item_id: string | null;
  to_block_id: string | null;
  target_text: string | null;
  kind: string;
  label: string | null;
  source: 'wikilink' | 'manual';
  created_at: string;
}

const LINK_COLUMNS = 'id, from_item_id, from_block_id, to_item_id, to_block_id, target_text, kind, label, source, created_at';
const BACKLINKS_DEFAULT = 100;
const BACKLINKS_MAX = 500;

const toView = (row: LinkRow): LinkView => ({
  id: row.id,
  kind: row.kind as LinkKind,
  source: row.source,
  fromItemId: row.from_item_id,
  fromBlockId: row.from_block_id,
  toItemId: row.to_item_id,
  toBlockId: row.to_block_id,
  targetText: row.target_text,
  label: row.label,
  createdAt: row.created_at,
});

/** The item a title names: case-insensitive, never a trashed item, the original before a conflict copy, then the oldest. */
export function resolveTitleRow(ctx: Pick<SaveSphereContext, 'db'>, title: string): string | null {
  if (title.trim().length === 0) return null;
  const row = ctx.db.prepare(
    'SELECT id FROM items WHERE title = ? COLLATE NOCASE AND trashed_at IS NULL ORDER BY (conflict_of IS NOT NULL), created_at, id LIMIT 1',
  ).get(title) as { id: string } | undefined;
  return row?.id ?? null;
}

/** The current title of an item, for the OWNER's own text views and copies: a wikilink by ID stores none (PD-273). Never for anything a guest reads. */
export function ownerTitleOf(db: SaveSphereContext['db']): (itemId: string) => string | undefined {
  return (itemId) => (db.prepare('SELECT title FROM items WHERE id = ?').get(itemId) as { title: string } | undefined)?.title;
}

/**
 * Resolves the unresolved wikilinks whose text is `title` to `itemId`, when that item is what the title now resolves to. Called by the items
 * service in the transaction that creates, renames or restores an item. Returns the links resolved.
 */
export function relinkUnresolved(ctx: SaveSphereContext, itemId: string, title: string, at: number, deviceId: string | null): number {
  if (resolveTitleRow(ctx, title) !== itemId) return 0;
  // A title a guest typed in an item's documents never resolves there (Milestone 1068).
  const rows = ctx.db.prepare(
    'SELECT id FROM links l WHERE l.to_item_id IS NULL AND l.target_text = ? COLLATE NOCASE AND NOT EXISTS (SELECT 1 FROM guest_typed_links g WHERE g.item_id = l.from_item_id AND g.title = l.target_text)',
  ).all(title) as unknown as { id: string }[];
  const update = ctx.db.prepare('UPDATE links SET to_item_id = ? WHERE id = ? AND to_item_id IS NULL');
  let resolved = 0;
  for (const { id } of rows) {
    if (Number(update.run(itemId, id).changes) === 0) continue;
    appendFeed(ctx.db, { kind: 'link', id, op: 'upsert', revision: 0, at, deviceId });
    resolved += 1;
  }
  return resolved;
}

/** Writes a system `conflict-of` or `derived-from` link from a copy to what it came from. Call inside the creating transaction. */
export function insertSystemLink(
  ctx: SaveSphereContext,
  link: { kind: Extract<LinkKind, 'conflict-of' | 'derived-from'>; fromItemId: string; toItemId: string },
  at: number,
  deviceId: string | null,
): string {
  const id = ctx.newId();
  ctx.db.prepare(
    "INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, ?, 'manual', ?)",
  ).run(id, link.fromItemId, link.toItemId, link.kind, new Date(at).toISOString());
  appendFeed(ctx.db, { kind: 'link', id, op: 'upsert', revision: 0, at, deviceId });
  return id;
}

export interface LinksService {
  /** An owner-authored typed link. Idempotent: the same link again returns the existing one. */
  create(input: CreateLinkInput, actor?: { deviceId?: string | null }): LinkView;
  get(id: string): LinkView | undefined;
  /** The links an item owns (derived and manual), oldest first. */
  listFrom(itemId: string): LinkView[];
  /** Changes a manual link's label (null clears it). Derived links are owned by their document. */
  updateLabel(id: string, label: string | null, actor?: { deviceId?: string | null }): LinkView;
  /** Removes a manual link; a derived link goes with the wikilink in its document (`invalid`). */
  remove(id: string, actor?: { deviceId?: string | null }): boolean;
  /** The item a title names (see `resolveTitleRow`), or null. */
  resolveTitle(title: string): string | null;
  /** Resolves one wikilink's text (`[[Title#^block|label]]`); null when the text is not exactly one wikilink. */
  resolveWikilink(raw: string): ResolvedWikilink | null;
  /** Every wikilink in a text with its resolution, in order (plain-text sources and Markdown import). */
  resolveWikilinksIn(text: string): ResolvedWikilink[];
  /**
   * Replaces an item's derived links (`source = 'wikilink'`) with the writer's list and nothing else: manual links stay. Unchanged
   * links keep their id, so only a real difference writes a feed row. Text-only entries are resolved by title first.
   */
  replaceDerivedLinks(itemId: string, links: readonly (DerivedLink | UnresolvedDerivedLink)[], at?: number): ReplaceDerivedResult;
  /** Links that point at an item (or one of its blocks), newest first, with the source's block as the anchor. */
  backlinks(itemId: string, query?: BacklinkQuery): BacklinkPage;
}

/** At most 240 characters, marked when cut; null for an empty block. */
const backlinkPassage = (text: string | null): string | null => (text === null || text.trim() === '' ? null : text.length > 240 ? `${text.slice(0, 240)}…` : text);

export function createLinksService(ctx: SaveSphereContext): LinksService {
  const { db } = ctx;
  const itemExists = (id: string): boolean => db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(id) !== undefined;
  const itemTitle = (id: string): string | undefined => (db.prepare('SELECT title FROM items WHERE id = ?').get(id) as { title: string } | undefined)?.title;
  // The `property` links of relation values (Milestone 1007) have their own limit (100 per relation property) and never crowd out the links an owner writes.
  const linkCount = (itemId: string): number => (db.prepare("SELECT COUNT(*) AS n FROM links WHERE from_item_id = ? AND kind <> 'property'").get(itemId) as { n: number }).n;
  const getRow = (id: string): LinkRow | undefined => db.prepare(`SELECT ${LINK_COLUMNS} FROM links WHERE id = ?`).get(id) as LinkRow | undefined;
  const deviceOf = (actor?: { deviceId?: string | null }): string | null => actor?.deviceId ?? null;

  function validateEndpoints(blockIds: (string | null | undefined)[], label: string | null | undefined): void {
    for (const blockId of blockIds) if (blockId !== null && blockId !== undefined && !isBlockId(blockId)) throw new SaveSphereError('invalid', 'A block id is not valid.');
    if (label !== null && label !== undefined && !isValidLinkLabel(label)) throw new SaveSphereError('invalid', 'The link label is not valid.');
  }

  function resolveWikilinksIn(text: string): ResolvedWikilink[] {
    return parseWikilinks(text).map((token) => ({ token, itemId: resolveTitleRow(ctx, token.title) }));
  }

  return {
    create(input, actor) {
      if (!isLinkKind(input.kind) || SYSTEM_LINK_KINDS.includes(input.kind)) throw new SaveSphereError('invalid', 'That link kind is written by the system.');
      if (!isItemId(input.fromItemId) || !isItemId(input.toItemId) || input.fromItemId === input.toItemId) throw new SaveSphereError('invalid', 'A link joins two different items.');
      validateEndpoints([input.fromBlockId, input.toBlockId], input.label);
      return commit(ctx, () => {
        if (!itemExists(input.fromItemId) || !itemExists(input.toItemId)) throw new SaveSphereError('not-found', 'That item does not exist.');
        const existing = db.prepare(
          `SELECT ${LINK_COLUMNS} FROM links WHERE from_item_id = ? AND to_item_id = ? AND kind = ? AND source = 'manual' AND from_block_id IS ? AND to_block_id IS ?`,
        ).get(input.fromItemId, input.toItemId, input.kind, input.fromBlockId ?? null, input.toBlockId ?? null) as LinkRow | undefined;
        if (existing !== undefined) return toView(existing);
        if (linkCount(input.fromItemId) >= LINKS_PER_ITEM_MAX) throw new SaveSphereError('limit-exceeded', `An item owns at most ${LINKS_PER_ITEM_MAX} links.`);
        if (input.id !== undefined && (!isItemId(input.id) || getRow(input.id) !== undefined)) throw new SaveSphereError('exists', 'A link with that id already exists.');
        const at = ctx.now();
        const id = input.id ?? ctx.newId();
        db.prepare(
          "INSERT INTO links(id, from_item_id, from_block_id, to_item_id, to_block_id, kind, label, source, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, 'manual', ?)",
        ).run(id, input.fromItemId, input.fromBlockId ?? null, input.toItemId, input.toBlockId ?? null, input.kind, input.label ?? null, new Date(at).toISOString());
        appendFeed(db, { kind: 'link', id, op: 'upsert', revision: 0, at, deviceId: deviceOf(actor) });
        return toView(getRow(id)!);
      });
    },

    get: (id) => {
      const row = getRow(id);
      return row === undefined ? undefined : toView(row);
    },

    listFrom: (itemId) => (db.prepare(`SELECT ${LINK_COLUMNS} FROM links WHERE from_item_id = ? ORDER BY created_at, id`).all(itemId) as unknown as LinkRow[]).map(toView),

    updateLabel(id, label, actor) {
      validateEndpoints([], label);
      return commit(ctx, () => {
        const row = getRow(id);
        if (row === undefined) throw new SaveSphereError('not-found', 'That link does not exist.');
        if (row.source !== 'manual') throw new SaveSphereError('invalid', 'A derived link is edited in its document.');
        if (row.kind === 'property') throw new SaveSphereError('invalid', 'A property link follows its relation value.');
        if (row.label === label) return toView(row);
        db.prepare('UPDATE links SET label = ? WHERE id = ?').run(label, id);
        appendFeed(db, { kind: 'link', id, op: 'upsert', revision: 0, at: ctx.now(), deviceId: deviceOf(actor) });
        return toView(getRow(id)!);
      });
    },

    remove(id, actor) {
      return commit(ctx, () => {
        const row = getRow(id);
        if (row === undefined) return false;
        if (row.source !== 'manual') throw new SaveSphereError('invalid', 'A derived link goes with the wikilink in its document.');
        if (row.kind === 'property') throw new SaveSphereError('invalid', 'A property link follows its relation value.');
        db.prepare('DELETE FROM links WHERE id = ?').run(id);
        appendFeed(db, { kind: 'link', id, op: 'delete', revision: 0, at: ctx.now(), deviceId: deviceOf(actor) });
        return true;
      });
    },

    resolveTitle: (title) => resolveTitleRow(ctx, title),

    resolveWikilink(raw) {
      const tokens = parseWikilinks(raw);
      const token = tokens[0];
      if (tokens.length !== 1 || token === undefined || token.start !== 0 || token.end !== raw.length) return null;
      return { token, itemId: resolveTitleRow(ctx, token.title) };
    },

    resolveWikilinksIn,

    replaceDerivedLinks(itemId, links, at = ctx.now()) {
      return commit(ctx, () => {
        if (!itemExists(itemId)) throw new SaveSphereError('not-found', 'That item does not exist.');
        const result: ReplaceDerivedResult = { added: 0, removed: 0, kept: 0, skipped: 0 };
        interface Wanted { signature: string; blockId: string; toItemId: string | null; toBlockId: string | null; targetText: string; label: string | null }
        const wanted = new Map<string, Wanted>();
        const manualCount = (db.prepare("SELECT COUNT(*) AS n FROM links WHERE from_item_id = ? AND source = 'manual' AND kind <> 'property'").get(itemId) as { n: number }).n;
        for (const link of links) {
          let toItemId: string | null;
          let toBlockId: string | null = null;
          let targetText: string;
          if ('targetItemId' in link) {
            const title = itemTitle(link.targetItemId);
            if (title === undefined) { result.skipped += 1; continue; }
            toItemId = link.targetItemId;
            toBlockId = link.targetBlockId ?? null;
            targetText = title;
          } else {
            toItemId = isGuestTypedTitle(db, itemId, link.targetText) ? null : resolveTitleRow(ctx, link.targetText);
            targetText = link.targetText;
          }
          const label = link.label ?? null;
          const valid = isBlockId(link.blockId) && (toBlockId === null || isBlockId(toBlockId)) && (label === null || isValidLinkLabel(label)) && targetText.length > 0;
          if (!valid) { result.skipped += 1; continue; }
          const signature = toItemId === null
            ? `u|${link.blockId}|${targetText.toLowerCase()}|${label ?? ''}`
            : `r|${link.blockId}|${toItemId}|${toBlockId ?? ''}|${label ?? ''}`;
          if (wanted.has(signature) || manualCount + wanted.size >= LINKS_PER_ITEM_MAX) { result.skipped += 1; continue; }
          wanted.set(signature, { signature, blockId: link.blockId, toItemId, toBlockId, targetText, label });
        }

        const existing = db.prepare(`SELECT ${LINK_COLUMNS} FROM links WHERE from_item_id = ? AND source = 'wikilink' ORDER BY created_at, id`).all(itemId) as unknown as LinkRow[];
        const keep = new Set<string>();
        const remove = db.prepare('DELETE FROM links WHERE id = ?');
        for (const row of existing) {
          const signature = row.to_item_id === null
            ? `u|${row.from_block_id ?? ''}|${(row.target_text ?? '').toLowerCase()}|${row.label ?? ''}`
            : `r|${row.from_block_id ?? ''}|${row.to_item_id}|${row.to_block_id ?? ''}|${row.label ?? ''}`;
          if (wanted.has(signature) && !keep.has(signature)) {
            keep.add(signature);
            result.kept += 1;
            continue;
          }
          remove.run(row.id);
          appendFeed(db, { kind: 'link', id: row.id, op: 'delete', revision: 0, at, deviceId: null });
          result.removed += 1;
        }
        const insert = db.prepare(
          "INSERT INTO links(id, from_item_id, from_block_id, to_item_id, to_block_id, target_text, kind, label, source, created_at) VALUES(?, ?, ?, ?, ?, ?, 'wikilink', ?, 'wikilink', ?)",
        );
        for (const want of wanted.values()) {
          if (keep.has(want.signature)) continue;
          const id = ctx.newId();
          insert.run(id, itemId, want.blockId, want.toItemId, want.toBlockId, want.targetText, want.label, new Date(at).toISOString());
          appendFeed(db, { kind: 'link', id, op: 'upsert', revision: 0, at, deviceId: null });
          result.added += 1;
        }
        return result;
      });
    },

    backlinks(itemId, query = {}) {
      if (query.blockId !== undefined && !isBlockId(query.blockId)) throw new SaveSphereError('invalid', 'A block id is not valid.');
      const limit = clampLimit(query.limit, BACKLINKS_DEFAULT, BACKLINKS_MAX);
      const after = decodeCursor(query.cursor, (v): v is { c: string; id: string } => typeof v === 'object' && v !== null && typeof (v as { c?: unknown }).c === 'string' && typeof (v as { id?: unknown }).id === 'string');
      const where = ['l.to_item_id = ?'];
      const params: (string | number)[] = [itemId];
      if (query.blockId !== undefined) { where.push('l.to_block_id = ?'); params.push(query.blockId); }
      if (query.includeTrashed !== true) where.push('i.trashed_at IS NULL');
      if (after !== undefined) { where.push('(l.created_at < ? OR (l.created_at = ? AND l.id < ?))'); params.push(after.c, after.c, after.id); }
      const rows = db.prepare(
        `SELECT l.id, l.kind, l.source, l.label, l.from_item_id, l.from_block_id, l.to_block_id, l.created_at, i.title AS from_title, i.trashed_at AS from_trashed_at,
                (SELECT substr(d.text, 1, 241) FROM doc_blocks d WHERE d.item_id = l.from_item_id AND d.block_id = l.from_block_id ORDER BY d.ordinal LIMIT 1) AS passage
           FROM links l JOIN items i ON i.id = l.from_item_id
          WHERE ${where.join(' AND ')} ORDER BY l.created_at DESC, l.id DESC LIMIT ?`,
      ).all(...params, limit + 1) as unknown as {
        id: string; kind: string; source: 'wikilink' | 'manual'; label: string | null; from_item_id: string; from_block_id: string | null;
        to_block_id: string | null; created_at: string; from_title: string; from_trashed_at: string | null; passage: string | null;
      }[];
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        links: page.map((row) => ({
          linkId: row.id,
          kind: row.kind as LinkKind,
          source: row.source,
          label: row.label,
          fromItemId: row.from_item_id,
          fromTitle: row.from_title,
          fromTrashed: row.from_trashed_at !== null,
          fromBlockId: row.from_block_id,
          toBlockId: row.to_block_id,
          createdAt: row.created_at,
          passage: backlinkPassage(row.passage),
        })),
        nextCursor: rows.length > limit && last !== undefined ? encodeCursor({ c: last.created_at, id: last.id }) : null,
      };
    },
  };
}
