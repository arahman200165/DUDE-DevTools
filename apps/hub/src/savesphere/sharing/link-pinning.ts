import { WIKILINK_NODE_NAME, contentFragment } from '@dude-devtools/savesphere-doc';
import * as Y from 'yjs';
import type { Db } from '@dude-devtools/sqlite-store';
import { ownerTitleOf, resolveTitleRow } from '../links-service.js';
import { isGuestTypedTitle } from './guest-records.js';

/**
 * Link pinning (32-SS6, Milestone 1058, PD-273 as amended by spike 1049): a wikilink typed as `[[Title]]` keeps that title in the document, so before the document is served to a guest every one that resolves is
 * rewritten to the by-ID form, which stores no title. It runs inside a Hub edit of the OWNER's own content; no guest writes a document yet, and the milestone that lets one must keep its links out of here
 * (a guest's typed title must never resolve: it would tell them whether a title exists).
 *
 * A title a guest typed in the item's documents (Milestone 1068, `guest_typed_links`) is never resolved there: it stays as typed, whoever's link carries it now.
 *
 * A typed title no item holds now may be the OLD title of a renamed one, which a guest must not be handed either: it is pinned to that item (`item_former_titles`, migration 0041). A current title always
 * wins; among former holders an item outside the trash comes first, then the latest rename.
 */
export interface PinnedLinks {
  /** Links rewritten to the by-ID form, or cleared of a stored title. */
  changed: number;
  /** The titles that name no item. They stay as typed, and the guest sees them (the owner's own words; the share dialog lists them). */
  unresolved: string[];
}

/** The item that last gave up this title, or null. */
function formerHolderOf(db: Db, title: string): string | null {
  const row = db.prepare('SELECT f.item_id AS id FROM item_former_titles f JOIN items i ON i.id = f.item_id WHERE f.title = ? ORDER BY (i.trashed_at IS NOT NULL), f.renamed_at DESC, f.item_id DESC LIMIT 1')
    .get(title) as { id: string } | undefined;
  return row?.id ?? null;
}

/** The item a typed title in `itemId`'s documents pins to now: a current holder, else the latest former one; never for a title a guest typed there. */
export const titleTarget = (db: Db, itemId: string, title: string): string | undefined =>
  (isGuestTypedTitle(db, itemId, title) ? undefined : (resolveTitleRow({ db }, title) ?? formerHolderOf(db, title) ?? undefined));

const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const same = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

/** Pins the typed links of a note body in place. Call inside a transaction of `doc` (a Hub edit). */
export function pinTitleLinks(doc: Y.Doc, db: Db, itemId: string): PinnedLinks {
  const titleOf = ownerTitleOf(db);
  const unresolved = new Set<string>();
  let changed = 0;
  const walk = (parent: Y.XmlFragment): void => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName !== WIKILINK_NODE_NAME) {
        walk(child);
        continue;
      }
      const typed = str(child.getAttribute('targetText'));
      const current = str(child.getAttribute('targetItemId'));
      const target = current ?? (typed === undefined ? undefined : titleTarget(db, itemId, typed));
      if (target === undefined) {
        if (typed !== undefined) unresolved.add(typed);
        continue;
      }
      if (typed === undefined) continue;
      // An alias that only repeats the title is a copy of it, not words the owner chose.
      const label = str(child.getAttribute('label'));
      if (label !== undefined && (same(label, typed) || (current === undefined && same(label, titleOf(target))))) child.removeAttribute('label');
      child.setAttribute('targetItemId', target);
      child.removeAttribute('targetText');
      changed += 1;
    }
  };
  walk(contentFragment(doc));
  return { changed, unresolved: [...unresolved] };
}
