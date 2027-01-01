import * as Y from 'yjs';
import { IMAGE_NODE_NAME, INK_BLOCK_NODE_NAME, WIKILINK_NODE_NAME, blockIdOf, contentFragment, isElement, isText, plainTextOf, type YContainer, type YNodeChild } from './doc.js';
import { DEFAULT_INK_SIDECAR_DIR, inkSidecarFileName } from './ink.js';
import { findInlineMath } from './inline-math.js';

/**
 * Note to Markdown (32-SS2, Milestone 885, PD-179): the OPEN, human-readable copy in a SaveSphere export. The exact copy is the Yjs state the export
 * carries beside it; this text is for people and for other tools, and a re-import of DUDE-DevTools's own package restores from the state, not from this text.
 *
 * Dialect (CommonMark plus GFM tables and task lists, plus two extensions, both documented in the Milestone 885 note):
 *  - **Block IDs** are kept as an Obsidian-style suffix: ` ^blockId` at the end of a paragraph, heading or list-item line, and on a line of its own, `^blockId`,
 *    straight after the closing fence of a code block or a `$$` math block. Text blocks inside table cells carry no suffix (a cell has no line of its own).
 *  - **Wikilinks** use the SaveSphere plain-text syntax of `@dude-devtools/savesphere` `parseWikilinks`: `[[Title]]`, `[[Title#^blockId]]`, `[[Title|label]]`,
 *    `[[Title#^blockId|label]]`, where Title is the target note's title at export time (`titleOf`); a link to a missing item keeps the typed text or its label.
 *  - Headings are ATX (`#`), lists use `-`, `1.` and `- [ ]` / `- [x]`, code is fenced with the language, math is `$$` on its own lines, marks are `**`, `*`,
 *    `~~`, backtick spans and `[text](url)`, a hard break is a trailing backslash.
 * Lists (Milestone 919, PD-195): a task item's children indent by 2 spaces (the width of the `- ` that CommonMark counts, not of `- [ ] `), so a list or a second paragraph nested
 * in a task item survives a re-import. Two adjacent lists of one family alternate their marker (`-` then `*`, `1.` then `1)`), which CommonMark treats as two lists, so they do not
 * merge on re-import. A list item that holds both tasks and plain items is two lists in the editor schema (the parser splits it by run), so the two lists are exactly what is written here.
 * Accepted and recorded losses (Milestone 919): table column alignment, image titles and soft line breaks (they come back as a left-aligned column, no title and a space).
 * Ink and images (32-SS4, Milestone 969, PD-223): an `inkBlock` is `![ink](<dir>/<blockId>.svg) ^<blockId>` and an `image` is `![alt](<href>) ^<blockId>`, each one line with the block-ID suffix. `<dir>` is
 * `MarkdownOptions.inkSidecarDir` (default `item.ink`, which the mirror and the exporter rewrite to the item's own `<file>.ink`); `<href>` is `imageHref(sha256)` or the blob link `/api/v1/savesphere/blobs/<sha256>`
 * (the form the mirror turns into a relative attachment link, PD-182). The SVG files themselves come from `inkSidecarsOf` (`ink.ts`); the strokes of an image sit in its sibling `<dir>/<blockId>.svg`, which
 * the Markdown does not link. Both lines are opaque to `applyMarkdownEdit` and `mergeText3`: the line is the node, only its ` ^id` identifies it.
 * Text is escaped so a note's characters never become Markdown syntax. Pure; no host globals.
 */
export interface MarkdownOptions {
  /** The title of an item by id (for wikilinks); an unknown id falls back to the link's own text. */
  titleOf?: (itemId: string) => string | undefined;
  /**
   * The raw front matter block (without its `---` fences) the mirror keeps beside the document, re-emitted at the top of the text (PD-195). The document has no front-matter field.
   * Ignored when it is empty or holds a line that would close the block (`---` or `...`).
   */
  frontMatterRaw?: string | null;
  /** The directory the `![ink](...)` links of ink blocks point into, relative to the Markdown file (default `item.ink`). Keep the `.ink` suffix: the importer recognizes our own links by it. */
  inkSidecarDir?: string;
  /** The link target of an image by its attachment SHA-256 (the exporter passes the path of the original beside the Markdown). Default: the blob link `/api/v1/savesphere/blobs/<sha256>`. */
  imageHref?: (sha256: string) => string | undefined;
}

interface ListStyle { bullet: '-' | '*'; delimiter: '.' | ')' }
const DEFAULT_LIST_STYLE: ListStyle = { bullet: '-', delimiter: '.' };
/** A list marker at the start of a rendered block: `- `, `* `, `1. ` or `1) `. */
const LIST_START = /^(?:[-*] |\d+[.)] )/;

type Attrs = Record<string, unknown> | undefined;

const WIKILINK_ESCAPE = '\\[]|';

function wikilinkEscape(text: string, escapeHashCaret: boolean): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (WIKILINK_ESCAPE.includes(ch) || (escapeHashCaret && ch === '#' && text[i + 1] === '^')) out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

/** Kept in step with `formatWikilink` of `@dude-devtools/savesphere` (a Hub spec parses this output with `parseWikilinks`); this package has no dependency on it. */
function formatWikilinkText(title: string, blockId: string | undefined, label: string | undefined): string {
  let out = `[[${wikilinkEscape(title, true)}`;
  if (blockId !== undefined) out += `#^${blockId}`;
  if (label !== undefined && label.length > 0) out += `|${wikilinkEscape(label, false)}`;
  return `${out}]]`;
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);

function escapeInline(text: string, inTable: boolean): string {
  // Escape entity-shaped text so a Markdown import preserves the literal ampersand.
  let out = text.replace(/[\\`*_[\]<>~]|&(?=(?:[A-Za-z][A-Za-z0-9]{0,31}|#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6});)/g, '\\$&');
  if (inTable) out = out.replace(/\|/g, '\\|');
  return out;
}

/** Inline math is written as typed (TeX has its own backslashes and underscores); a table cell still needs its `|` escaped. */
function escapeText(text: string, inTable: boolean): string {
  let out = '';
  let done = 0;
  for (const span of findInlineMath(text)) {
    const math = text.slice(span.from, span.to);
    out += escapeInline(text.slice(done, span.from), inTable) + (inTable ? math.replace(/\|/g, '\\|') : math);
    done = span.to;
  }
  return out + escapeInline(text.slice(done), inTable);
}

/** Escapes what would turn a line into block syntax: ATX headings, list markers, ordered markers, setext and thematic rules. */
function escapeLineStarts(text: string): string {
  return text.split('\n').map((line) => line
    .replace(/^(#{1,6})(?=\s|$)/, '\\$1')
    .replace(/^([-+])(?=\s|$)/, '\\$1')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
    .replace(/^(={2,}|-{2,})\s*$/, (m) => `\\${m}`)).join('\n');
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim().length > 0) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function linkTarget(href: string): string {
  return href.replace(/[\s()<>\\]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

function renderRun(text: string, attrs: Attrs, inTable: boolean): string {
  if (text.length === 0) return '';
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  const [, lead, core, trail] = match as unknown as [string, string, string, string];
  if (core.length === 0) return text.replace(/\n/g, ' ');
  let out = attrs?.['code'] !== undefined && attrs['code'] !== false ? codeSpan(core) : escapeText(core, inTable);
  if (attrs?.['strike'] !== undefined) out = `~~${out}~~`;
  if (attrs?.['italic'] !== undefined) out = `*${out}*`;
  if (attrs?.['bold'] !== undefined) out = `**${out}**`;
  const link = attrs?.['link'];
  const href = typeof link === 'object' && link !== null ? str((link as Record<string, unknown>)['href']) : undefined;
  if (href !== undefined) out = `[${out}](${linkTarget(href)})`;
  return `${lead}${out}${trail}`;
}

/**
 * The title and alias a `wikilink` node is written with (`[[title#^block|alias]]`). The exporter and `applyMarkdownEdit` share it, so a line that was not edited reads back as the link it was. A link by ID stores no
 * title (PD-273): it comes from `titleOf`, else the typed alias stands in, else "Untitled".
 */
export function wikilinkMarkdownParts(
  attrs: { targetItemId?: unknown; targetText?: unknown; label?: unknown }, titleOf?: (targetItemId: string) => string | undefined,
): { title: string; label?: string } {
  const targetItemId = str(attrs.targetItemId);
  const label = str(attrs.label);
  const title = str(targetItemId === undefined ? undefined : titleOf?.(targetItemId)) ?? str(attrs.targetText) ?? label ?? 'Untitled';
  return { title, ...(label !== undefined && label !== title ? { label } : {}) };
}

function renderInline(block: Y.XmlElement, options: MarkdownOptions, inTable: boolean): string {
  let out = '';
  block.forEach((child: YNodeChild) => {
    if (isText(child)) {
      for (const op of child.toDelta() as Array<{ insert?: unknown; attributes?: Record<string, unknown> }>) {
        if (typeof op.insert === 'string') out += renderRun(op.insert, op.attributes, inTable);
      }
    } else if (isElement(child)) {
      if (child.nodeName === WIKILINK_NODE_NAME) {
        const parts = wikilinkMarkdownParts({ targetItemId: child.getAttribute('targetItemId'), targetText: child.getAttribute('targetText'), label: child.getAttribute('label') }, options.titleOf);
        const text = formatWikilinkText(parts.title, str(child.getAttribute('blockId')), parts.label);
        out += inTable ? text.replace(/[\\|]/g, '\\$&') : text;
      } else if (child.nodeName === 'hardBreak') out += inTable ? '<br>' : '\\\n';
    }
  });
  return out;
}

const rawText = (block: Y.XmlElement): string => {
  let out = '';
  block.forEach((child: YNodeChild) => {
    if (isText(child)) out += plainTextOf(child);
    else if (isElement(child) && child.nodeName === 'hardBreak') out += '\n';
  });
  return out;
};

const idSuffix = (block: Y.XmlElement, hasText: boolean): string => {
  const id = blockIdOf(block);
  return id !== undefined && hasText ? ` ^${id}` : '';
};

const fenceFor = (text: string, char: string): string => {
  const runs = (text.match(new RegExp(`${char === '`' ? '`' : '\\$'}+`, 'g')) ?? []).map((run) => run.length);
  return char.repeat(Math.max(3, Math.max(0, ...runs) + 1));
};

function indentBy(text: string, width: number): string {
  const pad = ' '.repeat(width);
  return text.split('\n').map((line, i) => (i === 0 || line.length === 0 ? line : pad + line)).join('\n');
}

function renderList(list: Y.XmlElement, options: MarkdownOptions, style: ListStyle): string {
  const ordered = list.nodeName === 'orderedList';
  const rawStart = Number(list.getAttribute('start'));
  const start = Number.isInteger(rawStart) && rawStart >= 0 ? rawStart : 1;
  const lines: string[] = [];
  let index = 0;
  list.forEach((child: YNodeChild) => {
    if (!isElement(child)) return;
    const task = child.nodeName === 'taskItem';
    const checked = child.getAttribute('checked');
    const bullet = `${style.bullet} `;
    const marker = ordered ? `${start + index}${style.delimiter} ` : task ? `${bullet}${String(checked) === 'true' ? '[x]' : '[ ]'} ` : bullet;
    // CommonMark indents a list item's children by the width of the list marker alone; the `[ ]` of a task is item content, not marker.
    const indent = ordered ? marker.length : bullet.length;
    index += 1;
    const blocks = renderChildren(child, options, false);
    let body = '';
    blocks.forEach((block, i) => {
      if (i === 0) body = block;
      else body += (LIST_START.test(block) ? '\n' : '\n\n') + block;
    });
    lines.push((marker + indentBy(body, indent)).trimEnd());
  });
  return lines.join('\n');
}

function renderTable(table: Y.XmlElement, options: MarkdownOptions): string {
  const rows: string[][] = [];
  table.forEach((rowNode: YNodeChild) => {
    if (!isElement(rowNode)) return;
    const cells: string[] = [];
    rowNode.forEach((cellNode: YNodeChild) => {
      if (!isElement(cellNode)) return;
      const parts: string[] = [];
      cellNode.forEach((inner: YNodeChild) => {
        if (isElement(inner)) {
          const text = renderInline(inner, options, true).replace(/\\\n/g, '<br>').replace(/\n/g, ' ').trim();
          if (text.length > 0) parts.push(text);
        }
      });
      cells.push(parts.join('<br>'));
    });
    rows.push(cells);
  });
  if (rows.length === 0) return '';
  const width = Math.max(1, ...rows.map((row) => row.length));
  const line = (row: string[]): string => `| ${Array.from({ length: width }, (_, i) => (row[i] ?? '')).join(' | ')} |`;
  return [line(rows[0]!), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
}

/** Alt text inside `![...]`: brackets and backslashes escaped, line breaks flattened. */
const escapeAlt = (text: string): string => text.replace(/[\\[\]]/g, (ch) => `\\${ch}`).replace(/[\r\n]+/g, ' ');

function renderBlock(el: Y.XmlElement, options: MarkdownOptions, style: ListStyle, first: boolean): string | null {
  switch (el.nodeName) {
    case INK_BLOCK_NODE_NAME: {
      const id = blockIdOf(el);
      return id === undefined ? null : `![ink](${linkTarget(`${options.inkSidecarDir ?? DEFAULT_INK_SIDECAR_DIR}/${inkSidecarFileName(id)}`)}) ^${id}`;
    }
    case IMAGE_NODE_NAME: {
      const id = blockIdOf(el);
      const sha = str(el.getAttribute('sha256'));
      const alt = escapeAlt(str(el.getAttribute('alt')) ?? '');
      const href = sha === undefined ? '' : options.imageHref?.(sha) ?? `/api/v1/savesphere/blobs/${sha}`;
      return `![${alt}](${linkTarget(href)})${id === undefined ? '' : ` ^${id}`}`;
    }
    case 'paragraph': {
      const text = renderInline(el, options, false);
      return text.trim().length === 0 ? null : `${escapeLineStarts(text)}${idSuffix(el, true)}`;
    }
    case 'heading': {
      const raw = Number(el.getAttribute('level'));
      const level = Number.isInteger(raw) ? Math.min(6, Math.max(1, raw)) : 1;
      const text = renderInline(el, options, false).replace(/\\\n/g, ' ').replace(/\n/g, ' ');
      return `${'#'.repeat(level)} ${text}${idSuffix(el, text.trim().length > 0)}`.trimEnd();
    }
    case 'bulletList': case 'orderedList': case 'taskList': {
      return renderList(el, options, style);
    }
    case 'blockquote': {
      const inner = renderChildren(el, options, false).join('\n\n');
      return inner.split('\n').map((line) => (line.length === 0 ? '>' : `> ${line}`)).join('\n');
    }
    case 'codeBlock': {
      const text = rawText(el);
      const language = str(el.getAttribute('language'));
      const fence = fenceFor(text, '`');
      const id = blockIdOf(el);
      return `${fence}${language !== undefined && /^[\w+#.-]{1,40}$/.test(language) ? language : ''}\n${text}\n${fence}${id !== undefined ? `\n^${id}` : ''}`;
    }
    case 'mathBlock': {
      const text = rawText(el);
      const id = blockIdOf(el);
      return `$$\n${text}\n$$${id !== undefined ? `\n^${id}` : ''}`;
    }
    // A leading `---` would read as the opening fence of a front matter block, so a note that starts with a rule writes `***`.
    case 'horizontalRule': return first ? '***' : '---';
    case 'table': {
      const out = renderTable(el, options);
      return out.length === 0 ? null : out;
    }
    default: {
      const nested = renderChildren(el, options, false);
      return nested.length === 0 ? null : nested.join('\n\n');
    }
  }
}

const listFamily = (name: string): 'bullet' | 'ordered' | null => (name === 'orderedList' ? 'ordered' : name === 'bulletList' || name === 'taskList' ? 'bullet' : null);

function renderChildren(container: YContainer, options: MarkdownOptions, top: boolean): string[] {
  const blocks: string[] = [];
  let previous: { family: 'bullet' | 'ordered'; style: ListStyle } | null = null;
  container.forEach((child: YNodeChild) => {
    if (!isElement(child)) return;
    const family = listFamily(child.nodeName);
    // The previous rendered sibling decides the marker: directly after a list of the same family the marker flips, so the two stay two lists on re-import.
    const style: ListStyle = previous !== null && family === previous.family
      ? { bullet: previous.style.bullet === '-' ? '*' : '-', delimiter: previous.style.delimiter === '.' ? ')' : '.' }
      : DEFAULT_LIST_STYLE;
    const block = renderBlock(child, options, style, top && blocks.length === 0);
    if (block === null) return;
    blocks.push(block);
    previous = family === null ? null : { family, style };
  });
  return blocks;
}

/** A front matter block is re-emittable only when it is non-empty and has no line that would close it. */
function isEmittableFrontMatter(raw: string | null | undefined): raw is string {
  return typeof raw === 'string' && raw.trim().length > 0 && !/^(?:---|\.\.\.)[ \t]*\r?$/m.test(raw);
}

/** The Markdown copy of a note document (see the dialect above). Empty text for an empty note. */
export function noteToMarkdown(doc: Y.Doc, options: MarkdownOptions = {}): string {
  const blocks = renderChildren(contentFragment(doc), options, true);
  const body = blocks.length === 0 ? '' : `${blocks.join('\n\n')}\n`;
  if (!isEmittableFrontMatter(options.frontMatterRaw)) return body;
  const head = `---\n${options.frontMatterRaw.replace(/\r?\n$/, '')}\n---\n`;
  return body.length === 0 ? head : `${head}\n${body}`;
}

/** The Markdown copy of a stored note state (`Y.encodeStateAsUpdate` bytes): applies it to a throwaway document. */
export function noteStateToMarkdown(state: Uint8Array, options: MarkdownOptions = {}): string {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return noteToMarkdown(doc, options);
  } finally {
    doc.destroy();
  }
}
