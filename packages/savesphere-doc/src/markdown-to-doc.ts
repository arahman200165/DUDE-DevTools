import * as Y from 'yjs';
import MarkdownIt from 'markdown-it';
import { inlineMathAt } from './inline-math.js';
import { isBlockId, parseWikilinks, utf8ByteLength } from '@dude-devtools/savesphere';
import { BLOCK_ID_ATTR, BLOCK_ID_NODE_NAMES, CONTENT_FIELD, IMAGE_NODE_NAME, INK_BLOCK_NODE_NAME } from './doc.js';
import { randomBlockId } from './block-ids.js';
import { DOC_STATE_CEILING_BYTES } from './size.js';

/**
 * Markdown to a Yjs document in the SaveSphere editor schema, and back to a plain block description (32-SS3, Milestone 894, PD-184, PD-197, PD-204). The Hub builds every captured and
 * imported document with this (Android never runs Yjs, PD-173, and no capture client has to). Adapted from the Milestone 891 spike (`docs/delivery/spikes/ss3/hub/md-doc.ts`).
 *
 * Parser: markdown-it (already in the lockfile) turns the text into a small plain intermediate representation (IR) that can also be read back from a live `Y.Doc`
 * (`docToIR`), so a test, and the minimal-diff apply of a later milestone, compare block by block. Node and mark names, attribute names and the block-ID rule are the real ones
 * (`doc.ts`, the Tiptap extension set of `@dude-devtools/savesphere-editor`); the dialect is the one the exporter writes (`markdown.ts`, `noteToMarkdown`). Images become their alt text as a
 * link (PD-182, the image-to-node upgrade is a later milestone); raw HTML stays literal text; a link with an unsafe scheme loses its link mark.
 *
 * Ink and images (32-SS4, Milestone 969, PD-223): a line that is only `![ink](<dir>.ink/<blockId>.svg)` (our own export, optionally followed by ` ^id`) is an OPAQUE `inkBlock` line, and a line that is only
 * `![alt](href) ^id` is an opaque `image` CANDIDATE. An opaque line is never a regular image. It is resolved against `ParseOptions.knownAtoms` (the `inkBlock`/`image` blocks of the live document, ID to node name):
 * a known ID keeps the line as the existing node (its text is not read: key = node name and ID, `keyOf`); an unknown ID drops an ink line and turns an image candidate back into the plain-text paragraph
 * it always was. Without `knownAtoms` (a fresh import) no ID is known, so an import builds no ink and no image node.
 *
 * Writing (PD-161, PD-204): blocks go in as Yjs transactions of at most `TRANSACTION_BUDGET` bytes, so every emitted update is under the 64 KiB rule. A single block over the budget
 * is created as an empty shell and filled in budget-sized chunks, and text is written with `applyDelta` (a per-run `insert` loop is quadratic: 37 s against 0.6 s for a 3.2 MB build).
 * `buildNoteFromMarkdown` adds the PD-204 size rule on top: a source over 2 MiB, or a built state over 3.5 MiB, is NOT built as a note.
 *
 * Not in the package index: it needs `markdown-it`, which an editor or replica bundle must not pull in. Import `@dude-devtools/savesphere-doc/markdown-to-doc`.
 */

// ---- IR ---------------------------------------------------------------------------------------------------------------------------------------------------
export interface Marks { bold?: true; italic?: true; strike?: true; code?: true; underline?: true; link?: string }
export type WikilinkAttrs = { targetText?: string; targetItemId?: string; blockId?: string; label?: string };
export type Inline = { t: 'text'; s: string; m: Marks } | { t: 'hardBreak' } | { t: 'wikilink'; a: WikilinkAttrs };
export interface Block {
  type: string;
  attrs: Record<string, string | number | boolean>;
  id?: string;
  inline?: Inline[];
  children?: Block[];
  /** Set on an `inkBlock` or `image` block read from an exported line: the line's identity text (`JSON [alt, src]`), and for an image candidate the paragraph it falls back to. */
  opaque?: { raw: string; fallback?: Block };
}
/** The atom block types: opaque in Markdown, identified by node name and block ID only. */
export const OPAQUE_TYPES: ReadonlySet<string> = new Set([INK_BLOCK_NODE_NAME, IMAGE_NODE_NAME]);
export type OpaqueNoteKind = 'unknown-ink-dropped' | 'image-as-text' | 'duplicate-opaque-line';
export interface OpaqueNote { kind: OpaqueNoteKind; blockId?: string }
export const TEXT_LEAF = new Set(['paragraph', 'heading', 'codeBlock', 'mathBlock']);
const MARK_ORDER: Array<keyof Omit<Marks, 'link'>> = ['bold', 'italic', 'strike', 'underline', 'code'];

export type IdFactory = () => string;
export interface ParseOptions {
  /**
   * Read a trailing ` ^blockId` (exporter dialect) as the block's ID. Default OFF: captured and imported text is untrusted and must not choose block IDs. Turn it on only for
   * the Hub's own export or mirror files.
   */
  blockIdSuffix?: boolean;
  /**
   * What a single line break inside a paragraph becomes: `space` (CommonMark) or `break`, a hard break (right for text typed or shared as plain text, where every line is
   * meant). Default `space`.
   */
  softBreaks?: 'space' | 'break';
  /** `split` (default) takes a leading `---` block as front matter and returns it raw; `keep` leaves the whole text as body (a capture must never lose its first lines). */
  frontMatter?: 'split' | 'keep';
  /** The ink blocks and images that exist (block ID to `inkBlock` or `image`): an exported ink or image line with one of these IDs is that node. Default: none known. */
  knownAtoms?: ReadonlyMap<string, string>;
}
export interface FrontMatter { raw: string | null; body: string; bodyLineOffset: number }

// ---- front matter -----------------------------------------------------------------------------------------------------------------------------------------
export function splitFrontMatter(markdown: string): FrontMatter {
  const text = markdown.charCodeAt(0) === 0xfeff ? markdown.slice(1) : markdown;
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (m === null) return { raw: null, body: text, bodyLineOffset: 0 };
  return { raw: m[1] as string, body: text.slice(m[0].length), bodyLineOffset: m[0].split('\n').length - 1 };
}

// ---- markdown-it with the dialect additions ------------------------------------------------------------------------------------------------------
type Parser = InstanceType<typeof MarkdownIt>;
function createParser(): Parser {
  const md = new MarkdownIt('default', { html: false, linkify: false, breaks: false });
  md.core.ruler.disable('text_join'); // keep `text_special` (escapes) apart from plain `text`: a task marker is only a marker when it was not escaped
  // [[wikilinks]]: the same parser the Hub and the exporter use, run on the current line only
  // Inline math stays literal text: no escape, emphasis or entity inside it is read (see inline-math.ts).
  md.inline.ruler.before('escape', 'inline_math', (state, silent) => {
    const span = inlineMathAt(state.src, state.pos);
    if (span === null || span.to > state.posMax) return false;
    if (!silent) state.push('text', '', 0).content = state.src.slice(span.from, span.to);
    state.pos = span.to;
    return true;
  });
  md.inline.ruler.before('link', 'wikilink', (state, silent) => {
    if (state.src.charCodeAt(state.pos) !== 0x5b || state.src.charCodeAt(state.pos + 1) !== 0x5b) return false;
    const nl = state.src.indexOf('\n', state.pos);
    const line = state.src.slice(state.pos, nl === -1 || nl > state.posMax ? state.posMax : nl);
    const first = parseWikilinks(line)[0];
    if (first === undefined || first.start !== 0) return false;
    if (!silent) {
      const token = state.push('wikilink', '', 0);
      token.meta = { targetText: first.title, ...(first.blockId !== undefined ? { blockId: first.blockId } : {}), ...(first.label !== undefined ? { label: first.label } : {}) };
    }
    state.pos += first.end;
    return true;
  });
  // $$ ... $$ math blocks (the exporter's mathBlock form)
  md.block.ruler.before('fence', 'math_block', (state, startLine, endLine, silent) => {
    let pos = state.bMarks[startLine]! + state.tShift[startLine]!;
    const max = state.eMarks[startLine]!;
    if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
    if (state.src.slice(pos, max).trim() !== '$$') return false;
    let next = startLine + 1;
    let found = false;
    for (; next < endLine; next++) {
      pos = state.bMarks[next]! + state.tShift[next]!;
      if (state.src.slice(pos, state.eMarks[next]!).trim() === '$$') { found = true; break; }
    }
    if (!found) return false;
    if (silent) return true;
    const token = state.push('math_block', 'div', 0);
    token.content = state.getLines(startLine + 1, next, state.tShift[startLine]!, true).replace(/\n$/, '');
    token.map = [startLine, next + 1];
    state.line = next + 1;
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  return md;
}
const parser = createParser();

// ---- tokens -> IR -------------------------------------------------------------------------------------------------------------------------------------------
type Token = ReturnType<Parser['parse']>[number];
const plainStart = new WeakMap<Block, { checked: boolean; length: number } | null>();

function safeHref(href: string): string | undefined {
  const t = href.replace(/[\u0000- \u007f-\u009f]+/g, '');
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(t);
  if (m === null) return href.length > 0 ? href : undefined; // relative, #anchor
  return ['http', 'https', 'mailto', 'tel'].includes((m[1] as string).toLowerCase()) ? href : undefined;
}

function normalizeMarks(m: Marks): Marks {
  if (m.code === true) return { code: true }; // the editor's code mark excludes every other mark
  const out: Marks = {};
  for (const k of MARK_ORDER) if (m[k] === true) out[k] = true;
  if (m.link !== undefined) out.link = m.link;
  return out;
}

export function normalizeInline(inline: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const run of inline) {
    if (run.t === 'text') {
      if (run.s.length === 0) continue;
      const m = normalizeMarks(run.m);
      const last = out[out.length - 1];
      if (last?.t === 'text' && JSON.stringify(last.m) === JSON.stringify(m)) last.s += run.s;
      else out.push({ t: 'text', s: run.s, m });
    } else out.push(run);
  }
  return out;
}

function inlineFrom(children: Token[] | null, softBreaks: 'space' | 'break'): { inline: Inline[]; plain: { checked: boolean; length: number } | null } {
  const out: Inline[] = [];
  let bold = 0, italic = 0, strike = 0;
  const links: string[] = [];
  const cur = (): Marks => ({ ...(bold > 0 ? { bold: true as const } : {}), ...(italic > 0 ? { italic: true as const } : {}), ...(strike > 0 ? { strike: true as const } : {}), ...(links.length > 0 && links[links.length - 1] !== '' ? { link: links[links.length - 1] as string } : {}) });
  let plain: { checked: boolean; length: number } | null = null;
  let index = 0;
  for (const t of children ?? []) {
    if (t.type === 'text' || t.type === 'text_special') {
      if (index === 0 && t.type === 'text') {
        const m = /^\[([ xX])\](?:[ \t]+|$)/.exec(t.content);
        if (m !== null) plain = { checked: m[1] !== ' ', length: m[0].length };
      }
      out.push({ t: 'text', s: t.content, m: cur() });
    } else if (t.type === 'softbreak') out.push(softBreaks === 'break' ? { t: 'hardBreak' } : { t: 'text', s: ' ', m: cur() });
    else if (t.type === 'hardbreak') out.push({ t: 'hardBreak' });
    else if (t.type === 'code_inline') out.push({ t: 'text', s: t.content, m: { ...cur(), code: true } });
    else if (t.type === 'em_open') italic++;
    else if (t.type === 'em_close') italic--;
    else if (t.type === 'strong_open') bold++;
    else if (t.type === 'strong_close') bold--;
    else if (t.type === 's_open') strike++;
    else if (t.type === 's_close') strike--;
    else if (t.type === 'link_open') links.push(safeHref(String(t.attrGet('href') ?? '')) ?? '');
    else if (t.type === 'link_close') links.pop();
    else if (t.type === 'image') {
      // The editor schema has NO image node (images and files are blobs, PD-161/PD-167): an image becomes its alt text as a link to the source.
      const href = safeHref(String(t.attrGet('src') ?? ''));
      const alt = t.content.length > 0 ? t.content : 'image';
      out.push({ t: 'text', s: alt, m: { ...cur(), ...(href !== undefined ? { link: href } : {}) } });
    } else if (t.type === 'wikilink') out.push({ t: 'wikilink', a: t.meta as WikilinkAttrs });
    else if (t.type === 'html_inline') out.push({ t: 'text', s: t.content, m: cur() });
    index++;
  }
  return { inline: out, plain };
}

function leaf(type: string, attrs: Block['attrs'], tokens: Token[], i: number, opts: ParseOptions): { block: Block; next: number } {
  const { inline, plain } = inlineFrom(tokens[i + 1]!.children, opts.softBreaks ?? 'space');
  const block: Block = { type, attrs, inline };
  plainStart.set(block, plain);
  if (opts.blockIdSuffix === true) extractSuffixId(block);
  const opaque = type === 'paragraph' ? opaqueLine(tokens[i + 1]!.children, block) : null;
  return { block: opaque ?? block, next: i + 3 };
}

const OPAQUE_SUFFIX = /^\s*\^([A-Za-z0-9_-]+)\s*$/;
const INK_SRC = /\.ink\/([A-Za-z0-9_-]+)\.svg$/;

/** A paragraph that is one image and an optional ` ^id`: an exported ink line (alt `ink`, a `.ink/<id>.svg` source) or an image candidate (needs the suffix). Null for any other paragraph. */
function opaqueLine(children: Token[] | null, fallback: Block): Block | null {
  const kids = children ?? [];
  const image = kids[0];
  if (image === undefined || image.type !== 'image') return null;
  const rest = kids.slice(1);
  if (!rest.every((t) => t.type === 'text')) return null;
  const tail = rest.map((t) => t.content).join('');
  const suffix = rest.length === 0 ? null : OPAQUE_SUFFIX.exec(tail);
  if (rest.length > 0 && suffix === null) return null;
  const src = String(image.attrGet('src') ?? '');
  const raw = JSON.stringify([image.content, src]);
  const ink = image.content === 'ink' ? INK_SRC.exec(src) : null;
  const id = suffix?.[1] ?? ink?.[1];
  if (id === undefined || !isBlockId(id)) return null;
  if (ink !== null) return { type: INK_BLOCK_NODE_NAME, attrs: {}, id, opaque: { raw } };
  if (suffix === null) return null;
  return { type: IMAGE_NODE_NAME, attrs: {}, id, opaque: { raw, fallback } };
}

/**
 * Settle the opaque lines of a parsed body against the nodes that exist. A known ID keeps the line as that node (its type follows the node, so an edited alt text cannot turn an ink block into a
 * deleted image); an unknown or repeated ID drops an ink line and turns an image candidate into its fallback paragraph. Returns the new list and the notes.
 */
export function resolveOpaque(blocks: Block[], known: ReadonlyMap<string, string>, notes: OpaqueNote[] = [], seen: Set<string> = new Set()): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    if (b.opaque === undefined) {
      if (b.children !== undefined) b.children = resolveOpaque(b.children, known, notes, seen);
      out.push(b);
      continue;
    }
    const type = b.id === undefined ? undefined : known.get(b.id);
    if (type !== undefined && !seen.has(b.id as string)) {
      seen.add(b.id as string);
      out.push({ ...b, type, opaque: { raw: b.opaque.raw } });
    } else if (type !== undefined) notes.push({ kind: 'duplicate-opaque-line', blockId: b.id as string });
    else if (b.opaque.fallback !== undefined) {
      notes.push({ kind: 'image-as-text', ...(b.id !== undefined ? { blockId: b.id } : {}) });
      out.push(b.opaque.fallback);
    } else notes.push({ kind: 'unknown-ink-dropped', ...(b.id !== undefined ? { blockId: b.id } : {}) });
  }
  return out;
}

/** ` ^blockId` at the end of the last text run (exporter dialect). */
function extractSuffixId(block: Block): void {
  const runs = block.inline!;
  const last = runs[runs.length - 1];
  if (last?.t !== 'text') return;
  const m = /(?:^|\s)\^([A-Za-z0-9_-]+)$/.exec(last.s);
  if (m === null || !isBlockId(m[1])) return;
  block.id = m[1];
  last.s = last.s.slice(0, last.s.length - m[0].length) + (m[0].startsWith(' ') || m[0].startsWith('\t') ? '' : '');
  // the exporter writes the suffix after one space; the stripped space is part of the suffix
}

function blocksFrom(tokens: Token[], c: { i: number }, until: string | null, opts: ParseOptions): Block[] {
  const out: Block[] = [];
  while (c.i < tokens.length) {
    const t = tokens[c.i]!;
    if (until !== null && t.type === until) break;
    switch (t.type) {
      case 'heading_open': { const r = leaf('heading', { level: Number(t.tag.slice(1)) }, tokens, c.i, opts); out.push(r.block); c.i = r.next; break; }
      case 'paragraph_open': { const r = leaf('paragraph', {}, tokens, c.i, opts); out.push(r.block); c.i = r.next; break; }
      case 'blockquote_open': { c.i++; const children = blocksFrom(tokens, c, 'blockquote_close', opts); c.i++; out.push({ type: 'blockquote', attrs: {}, children: children.length > 0 ? children : [{ type: 'paragraph', attrs: {}, inline: [] }] }); break; }
      case 'bullet_list_open': case 'ordered_list_open': {
        const ordered = t.type === 'ordered_list_open';
        const start = Number(t.attrGet('start') ?? 1);
        c.i++;
        const items: Block[][] = [];
        while (tokens[c.i]!.type === 'list_item_open') { c.i++; items.push(blocksFrom(tokens, c, 'list_item_close', opts)); c.i++; }
        c.i++; // list close
        out.push(...listBlocks(ordered, start, items));
        break;
      }
      case 'fence': { const lang = (t.info ?? '').trim().split(/\s+/)[0] ?? ''; out.push({ type: 'codeBlock', attrs: lang !== '' ? { language: lang } : {}, inline: [{ t: 'text', s: t.content.replace(/\n$/, ''), m: {} }] }); c.i++; break; }
      case 'code_block': out.push({ type: 'codeBlock', attrs: {}, inline: [{ t: 'text', s: t.content.replace(/\n$/, ''), m: {} }] }); c.i++; break;
      case 'math_block': out.push({ type: 'mathBlock', attrs: {}, inline: [{ t: 'text', s: t.content, m: {} }] }); c.i++; break;
      case 'hr': out.push({ type: 'horizontalRule', attrs: {} }); c.i++; break;
      case 'table_open': {
        c.i++;
        const rows: Block[] = [];
        let header = true;
        while (tokens[c.i]!.type !== 'table_close') {
          const tt = tokens[c.i]!;
          if (tt.type === 'thead_open') header = true;
          else if (tt.type === 'tbody_open') header = false;
          else if (tt.type === 'tr_open') {
            const cells: Block[] = [];
            c.i++;
            while (tokens[c.i]!.type !== 'tr_close') {
              const ct = tokens[c.i]!;
              if (ct.type === 'th_open' || ct.type === 'td_open') {
                const { inline } = inlineFrom(tokens[c.i + 1]!.children, opts.softBreaks ?? 'space');
                cells.push({ type: header ? 'tableHeader' : 'tableCell', attrs: {}, children: [{ type: 'paragraph', attrs: {}, inline }] });
                c.i += 3;
              } else c.i++;
            }
            rows.push({ type: 'tableRow', attrs: {}, children: cells });
          }
          c.i++;
        }
        c.i++;
        out.push({ type: 'table', attrs: {}, children: rows });
        break;
      }
      default: c.i++;
    }
  }
  return finalizeBlocks(out);
}

/**
 * A Markdown bullet list whose items are all tasks is a `taskList`, a list with none is a `bulletList`. The editor schema cannot hold both kinds in one list, so a MIXED list is split
 * by run into consecutive lists of one kind each (Milestone 919; `noteToMarkdown` writes the second with the other marker, so the split survives the next re-import).
 */
function listBlocks(ordered: boolean, start: number, items: Block[][]): Block[] {
  const marker = items.map((children) => (children[0]?.type === 'paragraph' ? plainStart.get(children[0]) ?? null : null));
  const asItem = (blocks: Block[], m: { checked: boolean; length: number } | null): Block => {
    const kids = blocks.length > 0 ? blocks : [{ type: 'paragraph', attrs: {}, inline: [] } as Block];
    if (m !== null) {
      const run = kids[0]!.inline![0];
      if (run?.t === 'text') run.s = run.s.slice(m.length);
      return { type: 'taskItem', attrs: { checked: m.checked }, children: kids };
    }
    // a list item must start with a paragraph in the editor schema
    return { type: 'listItem', attrs: {}, children: kids[0]!.type === 'paragraph' ? kids : [{ type: 'paragraph', attrs: {}, inline: [] }, ...kids] };
  };
  if (ordered) return [{ type: 'orderedList', attrs: start !== 1 ? { start } : {}, children: items.map((blocks) => asItem(blocks, null)) }];
  const lists: Block[] = [];
  let run: Block[] = [];
  let runIsTask = false;
  const flush = (): void => { if (run.length > 0) lists.push({ type: runIsTask ? 'taskList' : 'bulletList', attrs: {}, children: run }); run = []; };
  items.forEach((blocks, k) => {
    const m = marker[k] ?? null;
    if (run.length > 0 && runIsTask !== (m !== null)) flush();
    runIsTask = m !== null;
    run.push(asItem(blocks, m));
  });
  flush();
  return lists;
}

/** `^id` on the line after a code or math block belongs to that block (exporter dialect). */
function finalizeBlocks(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    const prev = out[out.length - 1];
    if (b.type === 'paragraph' && b.id !== undefined && b.inline!.every((r) => r.t === 'text' && r.s === '') && prev !== undefined && (prev.type === 'codeBlock' || prev.type === 'mathBlock') && prev.id === undefined) { prev.id = b.id; continue; }
    out.push(b);
  }
  return out;
}

export function markdownToIR(markdown: string, opts: ParseOptions = {}): { blocks: Block[]; frontMatter: string | null; opaqueNotes: OpaqueNote[] } {
  const fm: FrontMatter = opts.frontMatter === 'keep' ? { raw: null, body: markdown.charCodeAt(0) === 0xfeff ? markdown.slice(1) : markdown, bodyLineOffset: 0 } : splitFrontMatter(markdown);
  const tokens = parser.parse(fm.body, {});
  const opaqueNotes: OpaqueNote[] = [];
  const blocks = resolveOpaque(blocksFrom(tokens, { i: 0 }, null, opts), opts.knownAtoms ?? new Map(), opaqueNotes);
  canonicalize(blocks);
  return { blocks, frontMatter: fm.raw, opaqueNotes };
}

function canonicalize(blocks: Block[]): void {
  for (const b of blocks) {
    if (b.inline !== undefined) b.inline = b.type === 'codeBlock' || b.type === 'mathBlock' ? b.inline.filter((r) => !(r.t === 'text' && r.s === '')) : normalizeInline(b.inline);
    if (b.children !== undefined) canonicalize(b.children);
  }
}

// ---- IR helpers -----------------------------------------------------------------------------------------------------------------------------------------------
export function stripIds(b: Block): unknown {
  if (OPAQUE_TYPES.has(b.type)) return { type: b.type, id: b.id }; // an ink block or an image is its node name and block ID, nothing else
  return { type: b.type, attrs: b.attrs, inline: b.inline, children: b.children?.map(stripIds) };
}
export const keyOf = (b: Block): string => JSON.stringify(stripIds(b));
export const isInvisible = (b: Block): boolean => b.type === 'paragraph' && (b.inline ?? []).length === 0;

export function ensureIds(blocks: Block[], used: Set<string>, makeId: IdFactory): void {
  const visit = (b: Block): void => {
    if (BLOCK_ID_NODE_NAMES.includes(b.type)) {
      if (b.id === undefined || used.has(b.id)) { let id = makeId(); while (used.has(id)) id = makeId(); b.id = id; }
      used.add(b.id);
    }
    b.children?.forEach(visit);
  };
  blocks.forEach(visit);
}

// ---- IR -> Y --------------------------------------------------------------------------------------------------------------------------------------------------
const markAttrs = (m: Marks): Record<string, unknown> => ({
  ...(m.bold === true ? { bold: {} } : {}), ...(m.italic === true ? { italic: {} } : {}), ...(m.strike === true ? { strike: {} } : {}),
  ...(m.underline === true ? { underline: {} } : {}), ...(m.code === true ? { code: {} } : {}), ...(m.link !== undefined ? { link: { href: m.link } } : {}),
});

/** An element for `b` WITHOUT children (a shell), so a big block can be filled in chunks. */
export function shellOf(b: Block): Y.XmlElement {
  const el = new Y.XmlElement(b.type);
  for (const [k, v] of Object.entries(b.attrs)) el.setAttribute(k, v as string);
  if (b.id !== undefined) el.setAttribute(BLOCK_ID_ATTR, b.id);
  return el;
}

export function inlineNodes(inline: Inline[]): Array<Y.XmlText | Y.XmlElement> {
  const kids: Array<Y.XmlText | Y.XmlElement> = [];
  let cur: Y.XmlText | null = null;
  let pos = 0;
  for (const run of inline) {
    if (run.t === 'text') {
      if (cur === null) { cur = new Y.XmlText(); kids.push(cur); pos = 0; }
      cur.insert(pos, run.s, markAttrs(run.m));
      pos += run.s.length;
    } else {
      cur = null;
      const el = new Y.XmlElement(run.t);
      if (run.t === 'wikilink') for (const [k, v] of Object.entries(run.a)) el.setAttribute(k, v as string);
      kids.push(el);
    }
  }
  return kids;
}

export function irToY(b: Block): Y.XmlElement {
  const el = shellOf(b);
  if (b.inline !== undefined) el.insert(0, inlineNodes(b.inline));
  else if (b.children !== undefined) el.insert(0, b.children.map(irToY));
  return el;
}

// ---- Y -> IR --------------------------------------------------------------------------------------------------------------------------------------------------
function marksFromDelta(attributes: Record<string, unknown> | undefined): Marks {
  const m: Marks = {};
  if (attributes === undefined) return m;
  for (const k of MARK_ORDER) if (attributes[k] !== undefined && attributes[k] !== null && attributes[k] !== false) m[k] = true;
  const link = attributes['link'];
  if (typeof link === 'object' && link !== null && typeof (link as { href?: unknown }).href === 'string') m.link = (link as { href: string }).href;
  return normalizeMarks(m);
}

export function yToIR(el: Y.XmlElement): Block {
  const attrs: Block['attrs'] = {};
  const raw = el.getAttributes() as Record<string, unknown>;
  const id = typeof raw[BLOCK_ID_ATTR] === 'string' && (raw[BLOCK_ID_ATTR] as string).length > 0 ? (raw[BLOCK_ID_ATTR] as string) : undefined;
  if (el.nodeName === 'heading') attrs['level'] = Math.min(6, Math.max(1, Number(raw['level']) || 1));
  if (el.nodeName === 'orderedList' && Number.isInteger(Number(raw['start'])) && Number(raw['start']) !== 1) attrs['start'] = Number(raw['start']);
  if (el.nodeName === 'codeBlock' && typeof raw['language'] === 'string' && raw['language'] !== '') attrs['language'] = raw['language'] as string;
  if (el.nodeName === 'taskItem') attrs['checked'] = String(raw['checked']) === 'true';
  const block: Block = { type: el.nodeName, attrs, ...(id !== undefined ? { id } : {}) };
  if (OPAQUE_TYPES.has(el.nodeName)) {
    // the node's own attributes (height, paper, sha256, alt, width) travel with it so a moved line can be rebuilt; the Markdown never carries them
    for (const [k, v] of Object.entries(raw)) if (k !== BLOCK_ID_ATTR && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) attrs[k] = v;
    return block;
  }
  if (TEXT_LEAF.has(el.nodeName)) {
    const inline: Inline[] = [];
    el.forEach((child) => {
      if (child instanceof Y.XmlText) {
        for (const op of child.toDelta() as Array<{ insert?: unknown; attributes?: Record<string, unknown> }>) if (typeof op.insert === 'string') inline.push({ t: 'text', s: op.insert, m: marksFromDelta(op.attributes) });
      } else if (child instanceof Y.XmlElement) {
        if (child.nodeName === 'hardBreak') inline.push({ t: 'hardBreak' });
        else if (child.nodeName === 'wikilink') {
          const a = child.getAttributes() as Record<string, unknown>;
          const w: WikilinkAttrs = {};
          for (const k of ['targetText', 'targetItemId', 'blockId', 'label'] as const) if (typeof a[k] === 'string' && a[k] !== '') w[k] = a[k] as string;
          inline.push({ t: 'wikilink', a: w });
        }
      }
    });
    block.inline = el.nodeName === 'codeBlock' || el.nodeName === 'mathBlock' ? inline : normalizeInline(inline);
  } else if (el.nodeName !== 'horizontalRule') {
    const children: Block[] = [];
    el.forEach((child) => { if (child instanceof Y.XmlElement) children.push(yToIR(child)); });
    block.children = children;
  }
  return block;
}

/** The ink blocks and images of a document (block ID to node name), top level and nested: the `knownAtoms` of a parse. */
export function knownAtomsOf(blocks: readonly Block[]): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (b: Block): void => {
    if (OPAQUE_TYPES.has(b.type) && b.id !== undefined) out.set(b.id, b.type);
    b.children?.forEach(visit);
  };
  blocks.forEach(visit);
  return out;
}

export function docToIR(doc: Y.Doc): Block[] {
  const out: Block[] = [];
  doc.getXmlFragment(CONTENT_FIELD).forEach((child) => { if (child instanceof Y.XmlElement) out.push(yToIR(child)); });
  return out;
}

// ---- the doc, written in bounded transactions -----------------------------------------------------------------------------------------------------
export const TRANSACTION_BUDGET = 48 * 1024; // aims under the 64 KiB of PD-161 with margin; measured, see RESULTS.md

const encoder = new TextEncoder();
/** A cheap upper-ish estimate of a block's encoded update size (text bytes plus per-node and per-run overhead). */
export function estimate(b: Block): number {
  let n = 24 + 16 * Object.keys(b.attrs).length + (b.id !== undefined ? 24 : 0);
  for (const r of b.inline ?? []) n += r.t === 'text' ? encoder.encode(r.s).byteLength + 12 + (Object.keys(r.m).length > 0 ? 24 : 0) : 40;
  for (const c of b.children ?? []) n += estimate(c);
  return n;
}

/** Insert `blocks` into `parent` at `index`, each transaction at most about `budget` bytes; a block larger than that is created as a shell and filled in chunks. */
export function insertBlocksChunked(doc: Y.Doc, parent: Y.XmlFragment | Y.XmlElement, index: number, blocks: Block[], budget = TRANSACTION_BUDGET, origin?: unknown): number {
  let at = index;
  let group: Block[] = [];
  let bytes = 0;
  const flush = (): void => {
    if (group.length === 0) return;
    const nodes = group.map(irToY);
    const position = at;
    doc.transact(() => parent.insert(position, nodes), origin);
    at += group.length;
    group = [];
    bytes = 0;
  };
  for (const b of blocks) {
    const cost = estimate(b);
    if (cost > budget) {
      flush();
      const shell = shellOf(b);
      const position = at;
      doc.transact(() => parent.insert(position, [shell]), origin);
      at += 1;
      if (b.children !== undefined) insertBlocksChunked(doc, shell, 0, b.children, budget, origin);
      else if (b.inline !== undefined) fillInlineChunked(doc, shell, b.inline, budget, origin);
      continue;
    }
    if (bytes + cost > budget) flush();
    group.push(b);
    bytes += cost;
  }
  flush();
  return at - index;
}

function fillInlineChunked(doc: Y.Doc, shell: Y.XmlElement, inline: Inline[], budget: number, origin: unknown): void {
  // split every long text run into pieces of about `budget` characters and append each piece in its own transaction
  const pieces: Inline[] = [];
  for (const run of inline) {
    if (run.t === 'text' && run.s.length > budget / 2) for (let k = 0; k < run.s.length; k += Math.floor(budget / 2)) pieces.push({ t: 'text', s: run.s.slice(k, k + Math.floor(budget / 2)), m: run.m });
    else pieces.push(run);
  }
  let text: Y.XmlText | null = null;
  let group: Inline[] = [];
  let bytes = 0;
  const flush = (): void => {
    if (group.length === 0) return;
    const runs = group;
    doc.transact(() => {
      // one applyDelta per run of text: Y.Text.insert walks the item list from the start on every call (no search markers), so a paragraph
      // of tens of thousands of formatted runs is quadratic when inserted run by run; applyDelta walks once to the end, then inserts sequentially
      let delta: Array<Record<string, unknown>> = [];
      const flushDelta = (): void => { if (text !== null && delta.length > 0) { const len = (text as Y.XmlText).length; (text as Y.XmlText).applyDelta(len > 0 ? [{ retain: len }, ...delta] : delta); } delta = []; };
      for (const run of runs) {
        if (run.t === 'text') {
          if (text === null) { text = new Y.XmlText(); shell.insert(shell.length, [text]); }
          const attrs = markAttrs(run.m);
          delta.push(Object.keys(attrs).length > 0 ? { insert: run.s, attributes: attrs } : { insert: run.s });
        } else { flushDelta(); shell.insert(shell.length, [inlineNodes([run])[0] as Y.XmlElement]); text = null; }
      }
      flushDelta();
    }, origin);
    group = [];
    bytes = 0;
  };
  for (const run of pieces) {
    const cost = run.t === 'text' ? encoder.encode(run.s).byteLength + 36 : 40;
    if (bytes + cost > budget) flush();
    group.push(run);
    bytes += cost;
  }
  flush();
}

export interface BuildDocOptions {
  /** Mints a block ID; defaults to `randomBlockId`. */
  makeId?: IdFactory;
  /** Bytes one transaction may emit, at most (default `TRANSACTION_BUDGET`). */
  budget?: number;
  /** The Yjs transaction origin of the build. */
  origin?: unknown;
}
export interface MarkdownToDocOptions extends ParseOptions, BuildDocOptions {}

export interface MarkdownToDocResult {
  doc: Y.Doc;
  /** The raw front matter block (without its fences), or null; always null with `frontMatter: 'keep'`. */
  frontMatter: string | null;
  /** Top-level blocks. */
  blocks: number;
  /** Every update the build emitted, in order, each one a transaction. Applying them in order to an empty note document rebuilds it. */
  updates: Uint8Array[];
  /** The size of every update in `updates`. */
  updateSizes: number[];
  /** `Y.encodeStateAsUpdate` of the built document: what a replica stores, and what the PD-161 and PD-204 state ceilings measure. */
  stateBytes: number;
}

export const MARKDOWN_IMPORT_ORIGIN = 'markdown-import';

/** Writes `blocks` into a new document (IDs assigned to every text block that has none) in bounded transactions. */
export function buildDocFromBlocks(blocks: Block[], options: BuildDocOptions = {}): Omit<MarkdownToDocResult, 'frontMatter'> {
  ensureIds(blocks, new Set(), options.makeId ?? randomBlockId);
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(CONTENT_FIELD);
  const updates: Uint8Array[] = [];
  doc.on('update', (update: Uint8Array) => updates.push(update));
  insertBlocksChunked(doc, fragment, 0, blocks, options.budget ?? TRANSACTION_BUDGET, options.origin ?? MARKDOWN_IMPORT_ORIGIN);
  return { doc, blocks: blocks.length, updates, updateSizes: updates.map((update) => update.byteLength), stateBytes: Y.encodeStateAsUpdate(doc).byteLength };
}

export function markdownToDoc(markdown: string, options: MarkdownToDocOptions = {}): MarkdownToDocResult {
  const { blocks, frontMatter } = markdownToIR(markdown, options);
  return { ...buildDocFromBlocks(blocks, options), frontMatter };
}

/**
 * Text as paragraphs with no Markdown reading at all: a blank line separates paragraphs and a single line break is a hard break. Nothing in the text can become syntax, a link, a
 * block ID or a mark, so it is the safe and the smallest build (about one byte of state per byte of text). A capture falls back to it when its Markdown build is over the ceiling.
 */
export function plainTextToIR(text: string): Block[] {
  const normalized = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, '\n');
  const blocks: Block[] = [];
  for (const paragraph of normalized.split(/\n[ \t]*\n/)) {
    const lines = paragraph.replace(/^\n+|\n+$/g, '').split('\n');
    if (lines.every((line) => line.trim().length === 0)) continue;
    const inline: Inline[] = [];
    lines.forEach((line, index) => {
      if (index > 0) inline.push({ t: 'hardBreak' });
      if (line.length > 0) inline.push({ t: 'text', s: line, m: {} });
    });
    blocks.push({ type: 'paragraph', attrs: {}, inline });
  }
  return blocks;
}

// ---- the PD-204 size rule ------------------------------------------------------------------------------------------------------------------------------------
/** The cheap pre-filter of PD-204: a Markdown source over 2 MiB (UTF-8) is not built at all. */
export const NOTE_SOURCE_MAX_BYTES = 2 * 1024 * 1024;
/** The deciding limit of PD-204: a built state over 3.5 MiB would leave too little of the 4 MiB PD-161 ceiling for later edits. */
export const NOTE_STATE_MAX_BYTES = 3.5 * 1024 * 1024;

export type TooLargeReason = 'source-too-large' | 'state-too-large';

export type NoteBuild =
  | { kind: 'note'; build: MarkdownToDocResult }
  /** Not built as a note: the caller stores the Markdown as a `file` item (its original) and reports "too large for a note". */
  | { kind: 'file'; reason: TooLargeReason; sourceBytes: number; stateBytes?: number };

/**
 * Builds a note from Markdown under the PD-204 size rule. The source is measured first (over `NOTE_SOURCE_MAX_BYTES` it is refused without building); the DECIDING check is on the
 * encoded state after the build (over `NOTE_STATE_MAX_BYTES` the build is thrown away and `file` returned), because a source size does not predict a state size: plain prose
 * costs about 1.0 byte per source byte, very short blocks 1.25 and each formatted run about 50.
 */
export function buildNoteFromMarkdown(
  markdown: string, options: MarkdownToDocOptions & { sourceMaxBytes?: number; stateMaxBytes?: number } = {},
): NoteBuild {
  const sourceBytes = utf8ByteLength(markdown);
  if (sourceBytes > (options.sourceMaxBytes ?? NOTE_SOURCE_MAX_BYTES)) return { kind: 'file', reason: 'source-too-large', sourceBytes };
  const build = markdownToDoc(markdown, options);
  const limit = Math.min(options.stateMaxBytes ?? NOTE_STATE_MAX_BYTES, DOC_STATE_CEILING_BYTES);
  if (build.stateBytes > limit) {
    build.doc.destroy();
    return { kind: 'file', reason: 'state-too-large', sourceBytes, stateBytes: build.stateBytes };
  }
  return { kind: 'note', build };
}
