import * as Y from 'yjs';
import { textHunks } from '@dude-devtools/sync';
import { CONTENT_FIELD } from './doc.js';
import { randomBlockId } from './block-ids.js';
import { OPAQUE_TYPES, TEXT_LEAF, TRANSACTION_BUDGET, docToIR, ensureIds, estimate, insertBlocksChunked, inlineNodes, isInvisible, keyOf, knownAtomsOf, markdownToIR } from './markdown-to-doc.js';
import type { Block, IdFactory, Inline, Marks, OpaqueNote, WikilinkAttrs } from './markdown-to-doc.js';
import { collectOrphanedInk } from './ink.js';
import { wikilinkMarkdownParts } from './markdown.js';

/**
 * A minimal-diff forward apply of Markdown onto a live Y.Doc (32-SS3, Milestone 919, PD-195; ported from the Milestone 891 spike `docs/delivery/spikes/ss3/hub/md-apply.ts`).
 *
 * `applyMarkdownEdit(ydoc, oldMarkdown, newMarkdown)` diffs the LIVE document (read back into the IR) against the parsed new Markdown, block by block (LCS over canonical block keys),
 * and mutates the Y.Doc so that:
 *  - an unchanged block is not touched at all (same Y.XmlElement, same blockId);
 *  - a changed text block is edited IN PLACE (same element, same blockId, multi-hunk text edit through `textHunks` from @dude-devtools/sync, then a mark fix-up);
 *  - a changed container (list, quote, table) is edited by recursing into its children with the same algorithm;
 *  - an inserted block is built with the `^id` the file carried (only when `trustBlockIds` is set and the id is free) or a fresh ID; a moved block (the same content deleted in one place
 *    and inserted in another) is delete + insert that KEEPS its blockId (Yjs 13 has no move; the element identity changes, the ID does not);
 *  - a block whose node type changed (paragraph to heading) is delete + insert that inherits the old blockId.
 * Empty paragraphs are invisible in Markdown, so they are never matched, deleted or created by a diff.
 *
 * Ink blocks and images (32-SS4, Milestone 969, PD-223) are OPAQUE lines: `![ink](<dir>.ink/<id>.svg) ^id` and `![alt](href) ^id` stand for the `inkBlock` and `image` nodes with those block IDs, matched by node name
 * and ID only. A retained line leaves the node and its strokes alone (the line's own text is never read: a changed alt text or path is ignored and noted); a deleted line deletes the node and, once the apply is done,
 * its strokes map (`collectOrphanedInk`); a moved line moves the node (delete + insert that rebuilds it with its own attributes, the strokes map is keyed by the ID and survives); a line with an ID the document
 * does not have never creates a node: an unknown ink line is dropped and an unknown image line stays the plain-text paragraph it always was.
 *
 * Trust: a trailing ` ^id` is read as a block ID ONLY when `trustBlockIds` is true (the Hub's own mirror files and the DUDE-DevTools-format import). Third-party Markdown never chooses block IDs:
 * without the flag the suffix stays literal text and every inserted block gets a fresh ID. A leading front matter block of either text is not part of the body and is ignored
 * (`frontMatter: 'keep'` parses it as body text instead); front-matter changes are the metadata operations of `@dude-devtools/savesphere` `mirror-frontmatter`.
 *
 * Not in the package index (it pulls in markdown-it through `markdown-to-doc`): import `@dude-devtools/savesphere-doc/markdown-apply`.
 */

export const APPLY_ORIGIN = 'savesphere:markdown-apply';

export interface ApplyOptions {
  /** Mints a block ID for an inserted block; defaults to `randomBlockId`. */
  makeId?: IdFactory;
  budget?: number;
  origin?: unknown;
  /** Read a trailing ` ^id` of the old and new Markdown as a block ID. Default false: only the Hub's own mirror and DUDE-DevTools-format files may set it. */
  trustBlockIds?: boolean;
  /** `split` (default) ignores a leading `---` front matter block of both texts; `keep` treats the whole text as body. */
  frontMatter?: 'split' | 'keep';
  /** The titles `oldMarkdown` was written with (`noteToMarkdown`'s `titleOf`), so a link by ID stays one. Pass the same function to both. */
  titleOf?: (targetItemId: string) => string | undefined;
}
export type ApplyNote = OpaqueNote | { kind: 'opaque-edit-ignored'; blockId: string };
export interface ApplyReport {
  unchanged: number;
  modified: number;
  inserted: number;
  deleted: number;
  moved: number;
  replaced: number;
  /** oldMarkdown parsed to the same visible blocks as the live document (the caller's base is current). */
  baseMatches: boolean;
  transactions: number;
  /** What the apply declined to do with ink and image lines (edits inside such a line, lines with an unknown ID). Empty for a note without them. */
  notes: ApplyNote[];
}

interface Ctx { ydoc: Y.Doc; makeId: IdFactory; budget: number; origin: unknown; report: ApplyReport; used: Set<string>; links: LinkMemory }

// ---- links by ID ------------------------------------------------------------------------------------------------------------------------------------------------
// Markdown carries a title, the document an item ID (PD-273). The live document is compared as it is WRITTEN, and a parsed link that names one of its links becomes that link again.

interface LinkMemory {
  /** A block as its Markdown reads back: every link by ID as the text link it is written as. */
  written(b: Block): Block;
  /** The same parsed inline content with links by ID restored, from `own` (the block being edited) first, then from anywhere in the document. */
  restore(inline: Inline[], own?: Inline[]): Inline[];
}

const linksOf = (inline: Inline[]): WikilinkAttrs[] => inline.flatMap((r) => (r.t === 'wikilink' && r.a.targetItemId !== undefined ? [r.a] : []));

function linkMemory(live: readonly Block[], titleOf: ApplyOptions['titleOf']): LinkMemory {
  const writtenAttrs = (a: WikilinkAttrs): WikilinkAttrs => {
    const parts = wikilinkMarkdownParts(a, titleOf);
    return { targetText: parts.title, ...(a.blockId === undefined ? {} : { blockId: a.blockId }), ...(parts.label === undefined ? {} : { label: parts.label }) };
  };
  const written = (b: Block): Block => ({
    ...b,
    ...(b.inline === undefined ? {} : { inline: b.inline.map((r): Inline => (r.t === 'wikilink' && r.a.targetItemId !== undefined ? { t: 'wikilink', a: writtenAttrs(r.a) } : r)) }),
    ...(b.children === undefined ? {} : { children: b.children.map(written) }),
  });
  const all: WikilinkAttrs[] = [];
  const gather = (b: Block): void => { if (b.inline !== undefined) all.push(...linksOf(b.inline)); b.children?.forEach(gather); };
  live.forEach(gather);
  const same = (link: WikilinkAttrs, parsed: WikilinkAttrs): boolean => {
    const w = writtenAttrs(link);
    return w.targetText?.trim() === parsed.targetText?.trim() && w.blockId === parsed.blockId && w.label === parsed.label;
  };
  const sameTitle = (link: WikilinkAttrs, parsed: WikilinkAttrs): boolean => writtenAttrs(link).targetText?.trim() === parsed.targetText?.trim();
  return {
    written,
    restore(inline, own = []) {
      const pool = linksOf(own);
      return inline.map((r): Inline => {
        if (r.t !== 'wikilink' || r.a.targetItemId !== undefined) return r;
        const at = pool.findIndex((link) => same(link, r.a));
        const exact = at >= 0 ? pool.splice(at, 1)[0] : all.find((link) => same(link, r.a));
        if (exact !== undefined) return { t: 'wikilink', a: exact };
        // The alias or the block was edited: the same item, with what the line now says.
        const titled = pool.find((link) => sameTitle(link, r.a)) ?? all.find((link) => sameTitle(link, r.a));
        if (titled === undefined) return r;
        return { t: 'wikilink', a: { targetItemId: titled.targetItemId as string, ...(r.a.blockId === undefined ? {} : { blockId: r.a.blockId }), ...(r.a.label === undefined ? {} : { label: r.a.label }) } };
      });
    },
  };
}

function restoreBlock(b: Block, links: LinkMemory): void {
  if (b.inline !== undefined) b.inline = links.restore(b.inline);
  b.children?.forEach((c) => restoreBlock(c, links));
}

// ---- alignment ------------------------------------------------------------------------------------------------------------------------------------------------
type Op = { k: 'keep'; a: number; b: number } | { k: 'del'; a: number } | { k: 'ins'; b: number };
const LCS_CELL_LIMIT = 4_000_000;

export function align(A: string[], B: string[]): Op[] {
  let s = 0;
  while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let ea = A.length, eb = B.length;
  while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const ops: Op[] = [];
  for (let i = 0; i < s; i++) ops.push({ k: 'keep', a: i, b: i });
  const n = ea - s, m = eb - s;
  if (n > 0 || m > 0) {
    if (n * m > LCS_CELL_LIMIT) { // too big for the O(nm) table: the changed middle is one replacement (recorded limit)
      for (let i = s; i < ea; i++) ops.push({ k: 'del', a: i });
      for (let j = s; j < eb; j++) ops.push({ k: 'ins', b: j });
    } else {
      const w = m + 1;
      const t = new Uint32Array((n + 1) * w);
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * w + j] = A[s + i] === B[s + j] ? (t[(i + 1) * w + j + 1] as number) + 1 : Math.max(t[(i + 1) * w + j] as number, t[i * w + j + 1] as number);
      let i = 0, j = 0;
      while (i < n && j < m) {
        if (A[s + i] === B[s + j]) { ops.push({ k: 'keep', a: s + i, b: s + j }); i++; j++; }
        else if ((t[(i + 1) * w + j] as number) >= (t[i * w + j + 1] as number)) { ops.push({ k: 'del', a: s + i }); i++; }
        else { ops.push({ k: 'ins', b: s + j }); j++; }
      }
      while (i < n) { ops.push({ k: 'del', a: s + i }); i++; }
      while (j < m) { ops.push({ k: 'ins', b: s + j }); j++; }
    }
  }
  for (let i = 0; i < A.length - ea; i++) ops.push({ k: 'keep', a: ea + i, b: eb + i });
  return ops;
}

const textOf = (b: Block): string => (b.inline !== undefined ? b.inline.map((r) => (r.t === 'text' ? r.s : r.t === 'wikilink' ? (r.a.label ?? r.a.targetText ?? '') : ' ')).join('') : (b.children ?? []).map(textOf).join(' '));
function similarity(a: Block, b: Block): number {
  const wa = new Set(textOf(a).toLowerCase().split(/\s+/).filter(Boolean));
  const wb = new Set(textOf(b).toLowerCase().split(/\s+/).filter(Boolean));
  if (wa.size === 0 && wb.size === 0) return 1;
  let both = 0;
  for (const w of wa) if (wb.has(w)) both++;
  return both / (wa.size + wb.size - both);
}
const SIMILAR = 0.3;

// ---- in-place edits -----------------------------------------------------------------------------------------------------------------------------------------
const plain = (inline: Inline[]): string => inline.map((r) => (r.t === 'text' ? r.s : '')).join('');
const hasEmbeds = (inline: Inline[]): boolean => inline.some((r) => r.t !== 'text');
const MARK_KEYS: Array<keyof Marks> = ['bold', 'italic', 'strike', 'underline', 'code', 'link'];

function markValue(key: keyof Marks, m: Marks): unknown {
  const v = m[key];
  if (v === undefined) return undefined;
  return key === 'link' ? { href: v } : {};
}

function fixMarks(text: Y.XmlText, desired: Inline[]): void {
  const want: Array<{ len: number; m: Marks }> = [];
  for (const r of desired) if (r.t === 'text') want.push({ len: r.s.length, m: r.m });
  const have = (text.toDelta() as Array<{ insert?: unknown; attributes?: Record<string, unknown> }>).filter((op) => typeof op.insert === 'string').map((op) => {
    const m: Marks = {};
    const at = op.attributes ?? {};
    for (const k of ['bold', 'italic', 'strike', 'underline', 'code'] as const) if (at[k] !== undefined && at[k] !== null && at[k] !== false) m[k] = true;
    const link = at['link'] as { href?: string } | undefined | null;
    if (link !== undefined && link !== null && typeof link.href === 'string') m.link = link.href;
    return { len: (op.insert as string).length, m };
  });
  let pos = 0, wi = 0, hi = 0, wLeft = want[0]?.len ?? 0, hLeft = have[0]?.len ?? 0;
  while (wi < want.length && hi < have.length) {
    const take = Math.min(wLeft, hLeft);
    if (take > 0) {
      const w = want[wi]!.m, h = have[hi]!.m;
      const fmt: Record<string, unknown> = {};
      for (const k of MARK_KEYS) {
        const a = markValue(k, w), b = markValue(k, h);
        if (JSON.stringify(a) !== JSON.stringify(b)) fmt[k] = a === undefined ? null : a;
      }
      if (Object.keys(fmt).length > 0) text.format(pos, take, fmt);
      pos += take;
    }
    wLeft -= take; hLeft -= take;
    if (wLeft === 0) { wi++; wLeft = want[wi]?.len ?? 0; }
    if (hLeft === 0) { hi++; hLeft = have[hi]?.len ?? 0; }
  }
}

function applyInlineDiff(el: Y.XmlElement, oldInline: Inline[], newInline: Inline[]): void {
  if (JSON.stringify(oldInline) === JSON.stringify(newInline)) return;
  const texts = el.toArray().filter((c): c is Y.XmlText => c instanceof Y.XmlText);
  if (!hasEmbeds(oldInline) && !hasEmbeds(newInline) && texts.length <= 1) {
    const t = texts[0];
    if (t === undefined) { el.insert(0, inlineNodes(newInline)); return; }
    for (const h of textHunks(plain(oldInline), plain(newInline))) { // descending, so every `at` still indexes the original text
      if (h.deleteCount > 0) t.delete(h.at, h.deleteCount);
      if (h.insert.length > 0) t.insert(h.at, h.insert);
    }
    fixMarks(t, newInline);
    return;
  }
  // wikilinks / hard breaks involved: replace the inline children, keep the block element and its ID (recorded limit)
  el.delete(0, el.length);
  el.insert(0, inlineNodes(newInline));
}

function modifyBlock(el: Y.XmlElement, oldB: Block, newB: Block, ctx: Ctx): void {
  for (const k of new Set([...Object.keys(oldB.attrs), ...Object.keys(newB.attrs)])) {
    const next = newB.attrs[k];
    if (next === undefined) el.removeAttribute(k);
    else if (oldB.attrs[k] !== next) el.setAttribute(k, next as string);
  }
  if (TEXT_LEAF.has(oldB.type)) applyInlineDiff(el, oldB.inline ?? [], ctx.links.restore(newB.inline ?? [], oldB.inline ?? []));
  else if (oldB.children !== undefined && newB.children !== undefined) syncChildren(el, oldB.children, newB.children, ctx);
}

// ---- the diff ---------------------------------------------------------------------------------------------------------------------------------------------------
function copyIds(from: Block, to: Block): void {
  if (from.id !== undefined && to.type === from.type) to.id = from.id;
  if (OPAQUE_TYPES.has(from.type) && to.type === from.type) to.attrs = { ...from.attrs }; // a moved ink block or image keeps its height, paper, attachment and size
  if (from.children !== undefined && to.children !== undefined) for (let i = 0; i < Math.min(from.children.length, to.children.length); i++) copyIds(from.children[i] as Block, to.children[i] as Block);
}
function collectIds(b: Block, into: Set<string>): void {
  if (b.id !== undefined) into.add(b.id);
  b.children?.forEach((c) => collectIds(c, into));
}

function syncChildren(parent: Y.XmlFragment | Y.XmlElement, oldB: Block[], newB: Block[], ctx: Ctx): void {
  const visible = oldB.map((_, i) => i).filter((i) => !isInvisible(oldB[i] as Block));
  const writtenKey = (b: Block): string => keyOf(ctx.links.written(b));
  const A = visible.map((i) => writtenKey(oldB[i] as Block));
  const B = newB.map(keyOf);
  const ops = align(A, B);
  const oldEls = parent.toArray();

  const mods: Array<{ oldIdx: number; newIdx: number }> = [];
  const dels: number[] = [];
  const inss: Array<{ after: number; newIdx: number; inheritFrom?: number }> = [];
  let lastOld = -1;
  let gapD: number[] = [];
  let gapN: number[] = [];
  const flushGap = (): void => {
    if (gapD.length === 0 && gapN.length === 0) return;
    let i = 0, j = 0;
    const compat = (d: number, n: number): boolean => {
      const o = oldB[d] as Block, nw = newB[n] as Block;
      return o.type === nw.type && !OPAQUE_TYPES.has(o.type) && ((gapD.length === 1 && gapN.length === 1) || similarity(ctx.links.written(o), nw) >= SIMILAR);
    };
    let anchor = gapD.length > 0 ? (gapD[0] as number) - 1 : lastOld;
    anchor = lastOld; // inserts go right after the last old block seen before the gap
    while (i < gapD.length && j < gapN.length) {
      const d = gapD[i] as number, n = gapN[j] as number;
      if (compat(d, n)) { mods.push({ oldIdx: d, newIdx: n }); i++; j++; anchor = d; }
      else if (gapN.slice(j + 1).some((n2) => compat(d, n2))) { inss.push({ after: anchor, newIdx: n }); j++; }
      else if (oldB[d]!.type !== newB[n]!.type && i === gapD.length - 1 && j === gapN.length - 1) { dels.push(d); inss.push({ after: anchor, newIdx: n, inheritFrom: d }); ctx.report.replaced++; i++; j++; anchor = d; }
      else { dels.push(d); i++; anchor = d; }
    }
    while (i < gapD.length) { dels.push(gapD[i] as number); anchor = gapD[i] as number; i++; }
    while (j < gapN.length) { inss.push({ after: anchor, newIdx: gapN[j] as number }); j++; }
    gapD = []; gapN = [];
  };
  for (const op of ops) {
    if (op.k === 'keep') { flushGap(); lastOld = visible[op.a] as number; ctx.report.unchanged++; }
    else if (op.k === 'del') gapD.push(visible[op.a] as number);
    else gapN.push(op.b);
  }
  flushGap();

  // moves: an inserted block whose content equals a deleted block's keeps that block's ID
  const deletedByKey = new Map<string, number[]>();
  for (const d of dels) { const k = writtenKey(oldB[d] as Block); deletedByKey.set(k, [...(deletedByKey.get(k) ?? []), d]); }
  const idOf = new Map<number, Block>(); // new index -> block (with ids inherited) to insert
  for (const ins of inss) {
    const nb = newB[ins.newIdx] as Block;
    const same = deletedByKey.get(keyOf(nb))?.shift();
    if (same !== undefined) { copyIds(oldB[same] as Block, nb); ctx.report.moved++; }
    else if (ins.inheritFrom !== undefined) copyIds(oldB[ins.inheritFrom] as Block, nb);
    idOf.set(ins.newIdx, nb);
  }
  for (const ins of inss) restoreBlock(newB[ins.newIdx] as Block, ctx.links);
  const deletedIds = new Set<string>();
  for (const d of dels) collectIds(oldB[d] as Block, deletedIds);
  const free = new Set<string>([...ctx.used].filter((id) => !deletedIds.has(id)));
  for (const ins of inss) { const nb = newB[ins.newIdx] as Block; ensureIds([nb], free, ctx.makeId); }
  for (const ins of inss) collectIds(newB[ins.newIdx] as Block, ctx.used);

  // relative positions BEFORE anything changes: insertion points survive the deletions and the other insertions
  const groups = new Map<number, number[]>();
  for (const ins of inss) groups.set(ins.after, [...(groups.get(ins.after) ?? []), ins.newIdx]);
  const rels = [...groups.entries()].sort((x, y) => x[0] - y[0]).map(([after, idxs]) => ({ rel: Y.createRelativePositionFromTypeIndex(parent, after + 1, -1), blocks: idxs.map((i) => newB[i] as Block) }));

  const small = inss.reduce((n, i) => n + estimate(newB[i.newIdx] as Block), 0) <= ctx.budget;
  const phase1 = (): void => {
    for (const m of mods) { modifyBlock(oldEls[m.oldIdx] as Y.XmlElement, oldB[m.oldIdx] as Block, newB[m.newIdx] as Block, ctx); ctx.report.modified++; }
    for (const d of [...dels].sort((x, y) => y - x)) parent.delete(d, 1);
    ctx.report.deleted += dels.length;
  };
  const insertAll = (): void => {
    for (const g of rels) {
      const abs = Y.createAbsolutePositionFromRelativePosition(g.rel, ctx.ydoc);
      const index = abs === null ? parent.length : abs.index;
      insertBlocksChunked(ctx.ydoc, parent, index, g.blocks, ctx.budget, ctx.origin);
      ctx.report.inserted += g.blocks.length;
    }
  };
  if (small) { ctx.ydoc.transact(() => { phase1(); insertAll(); }, ctx.origin); ctx.report.transactions++; }
  else { ctx.ydoc.transact(phase1, ctx.origin); ctx.report.transactions++; insertAll(); }
}

export function applyMarkdownEdit(ydoc: Y.Doc, oldMarkdown: string, newMarkdown: string, options: ApplyOptions = {}): ApplyReport {
  const live = docToIR(ydoc);
  const parse = { blockIdSuffix: options.trustBlockIds === true, frontMatter: options.frontMatter ?? 'split', knownAtoms: knownAtomsOf(live) } as const;
  const parsedTarget = markdownToIR(newMarkdown, parse);
  const target = parsedTarget.blocks;
  const base = markdownToIR(oldMarkdown, parse).blocks;
  const notes: ApplyNote[] = [...parsedTarget.opaqueNotes];
  const rawOf = (blocks: Block[], into: Map<string, string>): Map<string, string> => {
    for (const b of blocks) {
      if (b.opaque !== undefined && b.id !== undefined) into.set(b.id, b.opaque.raw);
      if (b.children !== undefined) rawOf(b.children, into);
    }
    return into;
  };
  const baseRaw = rawOf(base, new Map());
  for (const [id, raw] of rawOf(target, new Map())) if (baseRaw.has(id) && baseRaw.get(id) !== raw) notes.push({ kind: 'opaque-edit-ignored', blockId: id });
  const links = linkMemory(live, options.titleOf);
  const sig = (bs: Block[]): string => JSON.stringify(bs.filter((b) => !isInvisible(b)).map((b) => keyOf(links.written(b))));
  const report: ApplyReport = { unchanged: 0, modified: 0, inserted: 0, deleted: 0, moved: 0, replaced: 0, baseMatches: sig(live) === sig(base), transactions: 0, notes };
  const used = new Set<string>();
  const collect = (b: Block): void => { if (b.id !== undefined) used.add(b.id); b.children?.forEach(collect); };
  live.forEach(collect);
  const ctx: Ctx = { ydoc, makeId: options.makeId ?? randomBlockId, budget: options.budget ?? TRANSACTION_BUDGET, origin: options.origin ?? APPLY_ORIGIN, report, used, links };
  syncChildren(ydoc.getXmlFragment(CONTENT_FIELD), live, target, ctx);
  // a deleted ink block or image takes its strokes with it; a moved one is back in the content by now, so its map is not an orphan
  if (report.deleted > 0 || report.replaced > 0) collectOrphanedInk(ydoc, ctx.origin);
  return report;
}

