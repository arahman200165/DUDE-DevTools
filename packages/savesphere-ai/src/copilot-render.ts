/**
 * The Copilot output renderer (32-SS5, Milestone 1035, PD-258): model text to a SAFE TOKEN TREE for a CLOSED Markdown subset. The result is data; the web layer renders it by interpolation (an Angular template over the tokens),
 * never by building an HTML string, so there is no sanitizer to get wrong.
 *
 * The subset: paragraphs (a single newline is a `break`), `**bold**`, `*italic*`, `` `code` ``, fenced code blocks, flat bullet and numbered lists, `#` to `####` headings, and ONE kind of link: `[label](savesphere:item/<id>)`
 * to an item by UUIDv7, an `item-link` token. Everything else is literal text: raw HTML (`<script>`, `<img>`, tags of any kind), images (`![alt](url)`), every external URL (`[x](https://...)` keeps its brackets and URL as
 * visible text), `javascript:` and `data:` links, autolinks, blockquotes, tables, rules. No token carries a URL, an attribute or a style: an external URL can never be clicked, loaded or fetched from this tree.
 *
 * Bounded: the input is cut at 100,000 characters, blocks at 400, list items at 200 per list, inline nesting at 3 levels and inline tokens at 20,000 in all; `truncated` says a bound was hit. Never throws.
 */
export const COPILOT_RENDER_LIMITS = {
  inputChars: 100_000,
  blocks: 400,
  listItems: 200,
  inlineDepth: 3,
  inlineTokens: 20_000,
  linkLabelChars: 200,
  langChars: 20,
} as const;

export type CopilotInline =
  | { type: 'text'; text: string }
  | { type: 'break' }
  | { type: 'bold'; children: CopilotInline[] }
  | { type: 'italic'; children: CopilotInline[] }
  | { type: 'code'; text: string }
  /** An internal link to a SaveSphere item. `label` is plain text. The ID matches the UUIDv7 shape; whether the item exists (and was retrieved) is the caller's check. */
  | { type: 'item-link'; itemId: string; label: string };

export type CopilotBlock =
  | { type: 'paragraph'; children: CopilotInline[] }
  | { type: 'heading'; level: 1 | 2 | 3 | 4; children: CopilotInline[] }
  | { type: 'code-block'; text: string; lang: string | null }
  | { type: 'list'; ordered: boolean; start: number; items: CopilotInline[][] };

export interface CopilotRendered {
  blocks: CopilotBlock[];
  truncated: boolean;
}

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ITEM_HREF = /^savesphere:item\/([0-9a-f-]{36})$/;
/** C0 controls except newline, DEL, C1 controls, bidi overrides and isolates, line and paragraph separators, the BOM. Tab becomes spaces first. */
const STRIP = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;

interface Budget {
  tokens: number;
  /** Characters scanned while looking for closers; once spent, openers are literal text (bounds the worst case of unmatched markers). */
  work: number;
  truncated: boolean;
}

const WORK_LIMIT = 20_000_000;

/** `indexOf` that charges the distance scanned to the work budget. */
function find(text: string, needle: string, from: number, budget: Budget): number {
  if (budget.work <= 0) return -1;
  const at = text.indexOf(needle, from);
  budget.work -= (at < 0 ? text.length : at) - from + 1;
  return at;
}

function pushText(out: CopilotInline[], text: string): void {
  if (text.length === 0) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') last.text += text;
  else out.push({ type: 'text', text });
}

/** An unspaced, non-empty run between an opener and its closer: `**a**` and `*a*` yes, `** a **` and `**` no. */
function validSpan(content: string): boolean {
  return content.length > 0 && !/^\s/.test(content) && !/\s$/.test(content);
}

/** Closing `]` of a link label that starts after `open`, honouring nested brackets, within the label bound; -1 when none. */
function matchBracket(text: string, open: number): number {
  let depth = 0;
  const stop = Math.min(text.length, open + COPILOT_RENDER_LIMITS.linkLabelChars + 2);
  for (let i = open; i < stop; i++) {
    const ch = text[i];
    if (ch === '\\') i++;
    else if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function inline(text: string, depth: number, budget: Budget): CopilotInline[] {
  const out: CopilotInline[] = [];
  // Whether a closer can exist at all, found once per call so an unmatched opener never scans the rest of the text again.
  const lastBold = text.lastIndexOf('**');
  const lastItalic = text.lastIndexOf('*');
  const lastTick = text.lastIndexOf('`');
  let i = 0;
  while (i < text.length) {
    if (budget.tokens <= 0) {
      budget.truncated = true;
      return out;
    }
    const ch = text[i] as string;
    if (ch === '\n') {
      out.push({ type: 'break' });
      budget.tokens--;
      i++;
      continue;
    }
    if (ch === '`' && lastTick > i) {
      const close = find(text, '`', i + 1, budget);
      if (close > i + 1) {
        out.push({ type: 'code', text: text.slice(i + 1, close).replace(/\n/g, ' ') });
        budget.tokens--;
        i = close + 1;
        continue;
      }
    }
    if (ch === '*' && depth < COPILOT_RENDER_LIMITS.inlineDepth) {
      if (text.startsWith('**', i) && lastBold >= i + 3) {
        const close = find(text, '**', i + 2, budget);
        if (close > i + 2 && validSpan(text.slice(i + 2, close))) {
          out.push({ type: 'bold', children: inline(text.slice(i + 2, close), depth + 1, budget) });
          budget.tokens--;
          i = close + 2;
          continue;
        }
      } else if (!text.startsWith('**', i) && lastItalic > i + 1) {
        let close = find(text, '*', i + 1, budget);
        while (close >= 0 && text[close + 1] === '*') close = find(text, '*', close + 2, budget);
        if (close > i + 1 && validSpan(text.slice(i + 1, close))) {
          out.push({ type: 'italic', children: inline(text.slice(i + 1, close), depth + 1, budget) });
          budget.tokens--;
          i = close + 1;
          continue;
        }
      }
    }
    if (ch === '[' && (i === 0 || text[i - 1] !== '!')) {
      const closeLabel = matchBracket(text, i);
      if (closeLabel > i && text[closeLabel + 1] === '(') {
        const closeUrl = find(text, ')', closeLabel + 2, budget);
        if (closeUrl > closeLabel + 2 && closeUrl - closeLabel < 200) {
          const href = text.slice(closeLabel + 2, closeUrl);
          const match = ITEM_HREF.exec(href);
          if (match && UUID_V7.test(match[1] as string)) {
            // The label is flattened to plain text: no nested markup, no brackets or newlines.
            const label = text.slice(i + 1, closeLabel).replace(/\s+/g, ' ').trim();
            if (label.length > 0) {
              out.push({ type: 'item-link', itemId: match[1] as string, label });
              budget.tokens--;
              i = closeUrl + 1;
              continue;
            }
          }
        }
      }
    }
    // Literal text: everything up to the next character that could open something.
    let end = i + 1;
    while (end < text.length && !'\n`*['.includes(text[end] as string)) end++;
    pushText(out, text.slice(i, end));
    budget.tokens--;
    i = end;
  }
  return out;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+#.-]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const BULLET = /^( *)([-*+])[ \t]+(.*)$/;
const NUMBERED = /^( *)(\d{1,9})[.)][ \t]+(.*)$/;

function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || BULLET.test(line) || NUMBERED.test(line);
}

/** Render model text to the token tree. Never throws; always returns a tree (possibly empty). */
export function renderCopilotMarkdown(input: unknown): CopilotRendered {
  const L = COPILOT_RENDER_LIMITS;
  const budget: Budget = { tokens: L.inlineTokens, work: WORK_LIMIT, truncated: false };
  let source = typeof input === 'string' ? input : '';
  if (source.length > L.inputChars) {
    source = source.slice(0, L.inputChars);
    budget.truncated = true;
  }
  const lines = source.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(STRIP, ' ').split('\n');
  const blocks: CopilotBlock[] = [];
  const full = (): boolean => {
    if (blocks.length >= L.blocks) {
      budget.truncated = true;
      return true;
    }
    return false;
  };

  let i = 0;
  while (i < lines.length && !full()) {
    const line = lines[i] as string;
    if (line.trim().length === 0) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1] as string;
      const lang = (fence[2] as string).slice(0, L.langChars);
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        const candidate = (lines[i] as string).trim();
        if (candidate.startsWith(marker[0]!.repeat(marker.length)) && /^[`~]+$/.test(candidate)) {
          i++;
          break;
        }
        body.push(lines[i] as string);
        i++;
      }
      blocks.push({ type: 'code-block', text: body.join('\n'), lang: lang.length > 0 ? lang : null });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: Math.min(4, (heading[1] as string).length) as 1 | 2 | 3 | 4, children: inline(heading[2] as string, 0, budget) });
      i++;
      continue;
    }
    const listMatch = BULLET.exec(line) ?? NUMBERED.exec(line);
    if (listMatch) {
      const ordered = NUMBERED.test(line) && !BULLET.test(line);
      const start = ordered ? Math.min(Number(listMatch[2]), 1_000_000) : 1;
      const rawItems: string[] = [];
      while (i < lines.length) {
        const current = lines[i] as string;
        const item = (ordered ? NUMBERED : BULLET).exec(current);
        if (item) {
          if (rawItems.length >= L.listItems) {
            budget.truncated = true;
            i = lines.length;
            break;
          }
          rawItems.push((item[3] as string).trim());
          i++;
        } else if (current.trim().length > 0 && /^ {2,}/.test(current) && rawItems.length > 0 && !startsBlock(current)) {
          // An indented continuation line belongs to the previous item.
          rawItems[rawItems.length - 1] += `\n${current.trim()}`;
          i++;
        } else break;
      }
      blocks.push({ type: 'list', ordered, start, items: rawItems.map((item) => inline(item, 0, budget)) });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && (lines[i] as string).trim().length > 0 && (para.length === 0 || !startsBlock(lines[i] as string))) {
      para.push((lines[i] as string).trim());
      i++;
    }
    blocks.push({ type: 'paragraph', children: inline(para.join('\n'), 0, budget) });
  }
  if (i < lines.length) budget.truncated = true;
  return { blocks, truncated: budget.truncated };
}

function collect(inlines: readonly CopilotInline[], out: Set<string>): void {
  for (const token of inlines) {
    if (token.type === 'item-link') out.add(token.itemId);
    else if (token.type === 'bold' || token.type === 'italic') collect(token.children, out);
  }
}

/** The item IDs a tree links to, in first-seen order: the caller keeps only those it retrieved and renders the rest as plain text. */
export function copilotItemLinkIds(tree: CopilotRendered): string[] {
  const ids = new Set<string>();
  for (const block of tree.blocks) {
    if (block.type === 'paragraph' || block.type === 'heading') collect(block.children, ids);
    else if (block.type === 'list') for (const item of block.items) collect(item, ids);
  }
  return [...ids];
}
