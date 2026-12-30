import { WIKILINK_NODE_NAME, contentFragment } from '@dude-devtools/savesphere-doc';
import * as Y from 'yjs';
import type { Db } from '@dude-devtools/sqlite-store';
import { ownerTitleOf, resolveTitleRow } from '../links-service.js';

/**
 * Link pinning (32-SS6, Milestone 1058, PD-273 as amended by spike 1049): a wikilink typed as `[[Title]]` keeps that title in the document, so before the document is served to a guest every one that resolves is
 * rewritten to the by-ID form, which stores no title. It runs inside a Hub edit of the OWNER's own content; no guest writes a document yet, and the milestone that lets one must keep its links out of here
 * (a guest's typed title must never resolve: it would tell them whether a title exists).
 */
export interface PinnedLinks {
  /** Links rewritten to the by-ID form, or cleared of a stored title. */
  changed: number;
  /** The titles that name no item. They stay as typed, and the guest sees them (the owner's own words; the share dialog lists them). */
  unresolved: string[];
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const same = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

/** Pins the typed links of a note body in place. Call inside a transaction of `doc` (a Hub edit). */
export function pinTitleLinks(doc: Y.Doc, db: Db): PinnedLinks {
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
      const target = current ?? (typed === undefined ? undefined : resolveTitleRow({ db }, typed) ?? undefined);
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
