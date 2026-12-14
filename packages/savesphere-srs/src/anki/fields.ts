/**
 * Anki field HTML to Markdown (32-SS5, Milestone 1019, PD-250). A SAFE converter: it never executes, renders, parses into a DOM or evaluates
 * anything. An explicit single-pass tokenizer reads the text once (every scan is bounded or cached, so the time is linear in the input) and writes
 * Markdown text; no regular expression is built from input.
 *
 * What is kept: text (entities decoded; Markdown specials escaped; `<` always written as `&lt;`), `<br>`, `<b>/<strong>`, `<i>/<em>`, `<s>/<strike>/<del>`,
 * `<code>`, `<pre>`, `<ul>/<ol>/<li>`, `<p>/<div>/<h1-6>/<hr>`, table cells as spaces, `<a href>` (http, https and mailto only), `<img src>` and
 * `[sound:file]` that name a file of the package (as `[image: name](media:N)` and `[audio: name](media:N)`), MathJax `\( \)` and `\[ \]` (verbatim) and
 * cloze text `{{c1::answer::hint}}` (braces are never escaped). What is dropped, with its content: `script`, `style`, `iframe`, `object`, `svg`,
 * `noscript`, `template` and a few raw-text elements; every attribute but `href` and `src`, so no event handler survives; comments and declarations.
 *
 * Budgets (`FIELD_LIMITS`): over 1 MiB is `field-too-large`; over 20,000 tags, 200 open elements or 4 MiB of output is `field-too-complex`.
 * The final text never contains `<script` or `javascript:` in any case (the two are rewritten as `&lt;script` and `javascript&#58;`).
 */
import { FIELD_LIMITS } from './limits.js';

export interface MediaRef {
  /** The staged attachment number (`media:N`). */
  index: number;
  /** The cleaned display name. */
  name: string;
}

export interface FieldOptions {
  /** The package's media file name (as written in the field) to its attachment. A name that is not here is not an attachment. */
  mediaMap?: ReadonlyMap<string, MediaRef>;
}

export type FieldResult =
  | { ok: true; text: string; /** The attachment numbers the field uses, in order of first use. */ media: number[] }
  | { ok: false; code: 'field-too-large' | 'field-too-complex' };

class Budget extends Error {}

const NAMED: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', middot: '·', times: '×', divide: '÷',
  deg: '°', plusmn: '±', frac12: '½', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', larr: '←',
  rarr: '→', uarr: '↑', darr: '↓', harr: '↔', le: '≤', ge: '≥', ne: '≠', infin: '∞', sum: '∑', radic: '√',
};

const VOID = new Set(['br', 'img', 'hr', 'input', 'meta', 'link', 'wbr', 'area', 'base', 'col', 'embed', 'param', 'source', 'track']);
const RAW_DROP = new Set(['script', 'style', 'iframe', 'object', 'svg', 'noscript', 'template', 'noembed', 'noframes', 'xmp', 'textarea', 'title', 'head', 'select', 'math', 'canvas']);
const UNCOUNTED = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'option', 'br', 'img', 'hr']);
const MAX_LIST_DEPTH = 8;
const MAX_MATH_CHARS = 4000;

function isSpace(code: number): boolean { return code === 32 || code === 9 || code === 10 || code === 13 || code === 12; }
function isLetter(code: number): boolean { return (code >= 65 && code <= 90) || (code >= 97 && code <= 122); }
function isDigit(code: number): boolean { return code >= 48 && code <= 57; }
function isNameChar(code: number): boolean { return isLetter(code) || isDigit(code) || code === 45 || code === 58; }
/** Characters that must never reach the output: C0 and C1 controls except tab and newline, line and paragraph separators, bidi controls, BOM. */
function isDropped(code: number): boolean {
  return (code < 32 && code !== 10 && code !== 9) || code === 127 || (code >= 0x80 && code < 0xa0) || code === 0x2028 || code === 0x2029 || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069) || code === 0xfeff;
}

/** Decodes the entities of a text run (bounded lookahead per `&`; unknown entities stay as text). */
export function decodeEntities(s: string): string {
  let at = s.indexOf('&');
  if (at < 0) return s;
  let out = '';
  let from = 0;
  while (at >= 0) {
    out += s.slice(from, at);
    let end = -1;
    const limit = Math.min(s.length, at + 34);
    for (let j = at + 1; j < limit; j++) { const c = s.charCodeAt(j); if (c === 59) { end = j; break; } if (!(isNameChar(c) || c === 35)) break; }
    let rep: string | undefined;
    if (end > at + 1) {
      const body = s.slice(at + 1, end);
      if (body.charCodeAt(0) === 35) {
        const hex = body.charCodeAt(1) === 120 || body.charCodeAt(1) === 88;
        const digits = hex ? body.slice(2) : body.slice(1);
        let ok = digits.length > 0 && digits.length <= 8; let cp = 0;
        for (let k = 0; ok && k < digits.length; k++) {
          const d = parseInt(digits[k]!, hex ? 16 : 10);
          if (Number.isNaN(d)) ok = false; else cp = cp * (hex ? 16 : 10) + d;
        }
        if (ok) rep = cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '�' : String.fromCodePoint(cp);
      } else rep = Object.prototype.hasOwnProperty.call(NAMED, body) ? NAMED[body] : undefined;
    }
    if (rep !== undefined) { out += rep; from = end + 1; } else { out += '&'; from = at + 1; }
    at = s.indexOf('&', from);
  }
  return out + s.slice(from);
}

const lower = (s: string): string => s.toLowerCase();

/** Reads one attribute value from the inside of a tag (`span` is what follows the tag name). Only used for `href` and `src`. */
function attr(span: string, name: string): string | null {
  let i = 0;
  const n = span.length;
  while (i < n) {
    while (i < n && (isSpace(span.charCodeAt(i)) || span[i] === '/')) i++;
    const ns = i;
    while (i < n && !isSpace(span.charCodeAt(i)) && span[i] !== '=' && span[i] !== '/') i++;
    const key = lower(span.slice(ns, i));
    while (i < n && isSpace(span.charCodeAt(i))) i++;
    let value = '';
    if (span[i] === '=') {
      i++;
      while (i < n && isSpace(span.charCodeAt(i))) i++;
      const q = span[i];
      if (q === '"' || q === "'") {
        const close = span.indexOf(q, i + 1);
        const end = close < 0 ? n : close;
        value = span.slice(i + 1, end); i = end + 1;
      } else { const vs = i; while (i < n && !isSpace(span.charCodeAt(i))) i++; value = span.slice(vs, i); }
    }
    if (key === name) return decodeEntities(value);
    if (i === ns) i++;
  }
  return null;
}

/** http, https and mailto only; returns the href made safe for a Markdown link destination, or null. */
export function safeHref(raw: string): string | null {
  let s = '';
  for (let i = 0; i < raw.length && s.length < 2048; i++) { const c = raw.charCodeAt(i); if (!(c < 33 && s === '') && c >= 32 && c !== 127) s += raw[i]; }
  s = s.trim();
  const l = lower(s);
  if (!(l.startsWith('http://') || l.startsWith('https://') || l.startsWith('mailto:'))) return null;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    out += ch === ' ' || ch === '(' || ch === ')' || ch === '<' || ch === '>' || ch === '"' || ch === '\\' || ch === '`' || ch === '[' || ch === ']' ? '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0') : ch;
  }
  return out;
}

const decodeName = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };
const cleanLabel = (s: string): string => { let o = ''; for (let i = 0; i < s.length && i < 255; i++) { const c = s.charCodeAt(i); o += c < 32 || s[i] === '[' || s[i] === ']' || s[i] === '\\' || s[i] === '<' || s[i] === '>' || s[i] === '`' ? '_' : s[i]; } return o; };

interface ListFrame { ordered: boolean; n: number; indent: string }

export function ankiFieldToMarkdown(html: string, options: FieldOptions = {}): FieldResult {
  if (typeof html !== 'string') return { ok: true, text: '', media: [] };
  if (html.length > FIELD_LIMITS.maxChars) return { ok: false, code: 'field-too-large' };
  const mediaMap = options.mediaMap;
  const usedMedia: number[] = [];
  const noteMedia = (m: MediaRef) => { if (!usedMedia.includes(m.index)) usedMedia.push(m.index); };

  let parts: string[] = [];
  let len = 0;
  let lastCh = '\n';
  let nl = 0;
  const emit = (s: string) => {
    if (s === '') return;
    parts.push(s); len += s.length;
    if (len > FIELD_LIMITS.maxOutputChars) throw new Budget();
    lastCh = s[s.length - 1]!;
    let k = 0; while (k < s.length && s[s.length - 1 - k] === '\n') k++;
    nl = k === s.length ? nl + k : k;
  };
  const lineStart = () => len === 0 || lastCh === '\n';
  const newline = (n: number) => { if (len === 0) return; while (nl < n) emit('\n'); };
  /** Replaces everything emitted since part `idx` by `text`. */
  const replaceFrom = (idx: number, text: string) => {
    const at = Math.min(idx, parts.length);
    const removed = parts.splice(at);
    for (const p of removed) len -= p.length;
    if (at === 0) { lastCh = '\n'; nl = 0; } else { const prev = parts[at - 1]!; lastCh = prev[prev.length - 1]!; let k = 0; while (k < prev.length && prev[prev.length - 1 - k] === '\n') k++; nl = k; }
    emit(text);
  };

  // --- inline state
  const flags = { bold: -1, italic: -1, strike: -1 };
  let link: { idx: number; href: string } | null = null;
  const lists: ListFrame[] = [];
  let ignoredLists = 0;
  let code: { kind: 'span' | 'block'; buf: string } | null = null;

  const wrapInline = (idx: number, marker: string) => {
    const at = Math.min(idx, parts.length);
    const inner = parts.slice(at).join('');
    let a = 0; let b = inner.length;
    while (a < b && (inner[a] === ' ' || inner[a] === '\n')) a++;
    while (b > a && (inner[b - 1] === ' ' || inner[b - 1] === '\n')) b--;
    if (a === b) return; // only whitespace: no marker
    replaceFrom(idx, inner.slice(0, a) + marker + inner.slice(a, b) + marker + inner.slice(b));
  };

  // --- text
  const nextClose: Record<string, number> = { ')': -2, ']': -2 };
  const emitDecoded = (d: string) => {
    let buf = '';
    let prev = lastCh;
    const push = (s: string) => { buf += s; prev = s[s.length - 1]!; };
    for (let i = 0; i < d.length; i++) {
      const c = d[i]!;
      const code = d.charCodeAt(i);
      if (isSpace(code) || code === 0xa0) { if (prev !== ' ' && prev !== '\n' && !(buf === '' && len === 0)) push(' '); continue; }
      if (isDropped(code)) continue;
      const atStart = prev === '\n' || (buf === '' && len === 0);
      switch (c) {
        case '\\': {
          const nx = d[i + 1];
          if (nx === '(' || nx === '[') {
            const close = nx === '(' ? ')' : ']';
            if (nextClose[close]! !== -1 && nextClose[close]! < i + 2) nextClose[close] = d.indexOf('\\' + close, i + 2);
            const j = nextClose[close]!;
            if (j >= 0 && j - i <= MAX_MATH_CHARS) {
              let math = '';
              for (let k = i; k < j + 2; k++) { const m = d[k]!; const mc = d.charCodeAt(k); math += m === '<' ? '&lt;' : isDropped(mc) ? '' : isSpace(mc) || mc === 0xa0 ? ' ' : m; }
              push(math); i = j + 1; continue;
            }
          }
          push('\\\\'); break;
        }
        case '<': push('&lt;'); break;
        case '*': push('\\*'); break;
        case '`': push('\\`'); break;
        case '_': { const p = i === 0 ? (prev === '\n' || prev === ' ' ? ' ' : prev) : d[i - 1]!; const n = d[i + 1] ?? ' '; push(/[A-Za-z0-9]/.test(p) && /[A-Za-z0-9]/.test(n) ? '_' : '\\_'); break; }
        case '~': push(d[i + 1] === '~' || d[i - 1] === '~' ? '\\~' : '~'); break;
        case ']': push(d[i + 1] === '(' ? '&#93;' : ']'); break;
        case '&': {
          let e = i + 1; while (e < d.length && e < i + 33 && (isNameChar(d.charCodeAt(e)) || d[e] === '#')) e++;
          push(e > i + 1 && d[e] === ';' ? '&amp;' : '&'); break;
        }
        case '#': push(atStart && (d[i + 1] === ' ' || d[i + 1] === '#') ? '\\#' : '#'); break;
        case '>': push(atStart ? '\\>' : '>'); break;
        case '-': case '+': push(atStart && d[i + 1] === ' ' ? '\\' + c : c); break;
        default:
          if (atStart && isDigit(code)) {
            let j = i; while (j < d.length && j < i + 9 && isDigit(d.charCodeAt(j))) j++;
            if ((d[j] === '.' || d[j] === ')') && (d[j + 1] === ' ' || j + 1 === d.length)) { push(d.slice(i, j) + (d[j] === '.' ? '\\.' : '&#41;')); i = j; break; }
          }
          push(c);
      }
    }
    emit(buf);
  };
  const emitRawText = (raw: string) => {
    if (code) { code.buf += code.kind === 'block' ? keepCode(decodeEntities(raw)) : collapse(keepCode(decodeEntities(raw))); if (len + code.buf.length > FIELD_LIMITS.maxOutputChars) throw new Budget(); return; }
    emitDecoded(decodeEntities(raw));
  };
  const keepCode = (s: string): string => { let o = ''; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (!isDropped(c)) o += s[i] === '\r' ? '' : s[i]; } return o; };
  const collapse = (s: string): string => { let o = ''; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); o += isSpace(c) ? ' ' : s[i]; } return o; };

  const emitTextWithSounds = (a: number, b: number) => {
    let from = a;
    while (from < b) {
      const at = html.indexOf('[sound:', from);
      if (at < 0 || at >= b) { emitRawText(html.slice(from, b)); return; }
      emitRawText(html.slice(from, at));
      let close = -1;
      const limit = Math.min(b, at + 7 + 255);
      for (let j = at + 7; j < limit; j++) { const c = html.charCodeAt(j); if (c === 93) { close = j; break; } if (c === 10) break; }
      if (close < 0) { emitRawText('[sound:'); from = at + 7; continue; }
      const m = mediaMap?.get(decodeName(decodeEntities(html.slice(at + 7, close))));
      if (m && !code) { noteMedia(m); emit(`[audio: ${cleanLabel(m.name)}](media:${m.index})`); }
      from = close + 1;
    }
  };

  // --- tags
  let gtCache = -2;
  const gtFrom = (p: number): number => {
    if (gtCache === -1) return -1;
    if (gtCache >= p) return gtCache;
    gtCache = html.indexOf('>', p);
    return gtCache;
  };
  let tags = 0;
  let depth = 0;
  const n = html.length;

  const rawSkip = (from: number, name: string): number => {
    for (let p = from; p < n; p++) {
      if (html.charCodeAt(p) !== 60 || html.charCodeAt(p + 1) !== 47) continue;
      let k = 0;
      while (k < name.length && (html.charCodeAt(p + 2 + k) | 32) === name.charCodeAt(k)) k++;
      if (k === name.length && !isNameChar(html.charCodeAt(p + 2 + k) || 0)) return p;
    }
    return n;
  };

  const openList = (ordered: boolean) => {
    if (lists.length >= MAX_LIST_DEPTH) { ignoredLists++; return; }
    const parent = lists[lists.length - 1];
    lists.push({ ordered, n: 0, indent: parent ? parent.indent + (parent.ordered ? '   ' : '  ') : '' });
    newline(lists.length === 1 ? 2 : 1);
  };
  const closeList = () => {
    if (ignoredLists > 0) { ignoredLists--; return; }
    if (lists.pop()) newline(lists.length === 0 ? 2 : 1);
  };
  const openItem = () => {
    newline(1);
    const frame = lists[lists.length - 1];
    if (!frame) { emit('- '); return; }
    frame.n++;
    const marker = frame.ordered ? `${frame.n}. ` : '- ';
    emit(frame.indent + marker);
  };

  const closeCode = () => {
    if (!code) return;
    const c = code; code = null;
    let text = c.buf;
    if (c.kind === 'block') {
      while (text.endsWith('\n')) text = text.slice(0, -1);
      while (text.startsWith('\n')) text = text.slice(1);
      if (text === '') return;
      let run = 0; let longest = 0;
      for (let i = 0; i < text.length; i++) { if (text[i] === '`') { run++; if (run > longest) longest = run; } else run = 0; }
      const fence = '`'.repeat(Math.max(3, longest + 1));
      newline(1); emit(`${fence}\n${text}\n${fence}`); newline(2);
      return;
    }
    text = text.trim();
    if (text === '') return;
    let run = 0; let longest = 0;
    for (let i = 0; i < text.length; i++) { if (text[i] === '`') { run++; if (run > longest) longest = run; } else run = 0; }
    const fence = '`'.repeat(longest + 1);
    emit(longest > 0 || text[0] === '`' || text[text.length - 1] === '`' ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`);
  };

  const handleTag = (name: string, closing: boolean, span: string) => {
    if (code) {
      if (closing && ((name === 'code' && code.kind === 'span') || (name === 'pre' && code.kind === 'block'))) closeCode();
      else if (!closing && name === 'br') code.buf += '\n';
      return;
    }
    switch (name) {
      case 'br': if (!closing && nl < 2) emit('\n'); return;
      case 'b': case 'strong': if (!closing) { if (flags.bold < 0) flags.bold = parts.length; } else if (flags.bold >= 0) { const i = flags.bold; flags.bold = -1; wrapInline(i, '**'); } return;
      case 'i': case 'em': if (!closing) { if (flags.italic < 0) flags.italic = parts.length; } else if (flags.italic >= 0) { const i = flags.italic; flags.italic = -1; wrapInline(i, '*'); } return;
      case 's': case 'strike': case 'del': if (!closing) { if (flags.strike < 0) flags.strike = parts.length; } else if (flags.strike >= 0) { const i = flags.strike; flags.strike = -1; wrapInline(i, '~~'); } return;
      case 'a':
        if (!closing) { if (!link) { const href = safeHref(attr(span, 'href') ?? ''); if (href) link = { idx: parts.length, href }; } }
        else if (link) {
          const l = link; link = null;
          const at = Math.min(l.idx, parts.length);
          const inner = parts.slice(at).join('').trim();
          if (inner !== '') replaceFrom(l.idx, `[${inner}](${l.href})`); else replaceFrom(l.idx, '');
        }
        return;
      case 'img': {
        if (closing) return;
        const src = attr(span, 'src');
        if (src === null) return;
        const m = mediaMap?.get(decodeName(src));
        if (m) { noteMedia(m); emit(`[image: ${cleanLabel(m.name)}](media:${m.index})`); return; }
        const href = safeHref(src);
        if (href && href.toLowerCase().startsWith('http')) emit(`[image](${href})`);
        return;
      }
      case 'code': if (!closing) code = { kind: 'span', buf: '' }; return;
      case 'pre': if (!closing) { newline(1); code = { kind: 'block', buf: '' }; } return;
      case 'ul': case 'ol': if (closing) closeList(); else openList(name === 'ol'); return;
      case 'li': if (!closing) openItem(); return;
      case 'p': case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
        newline(2);
        if (!closing && name !== 'p') emit('#'.repeat(Number(name[1])) + ' ');
        return;
      case 'div': case 'blockquote': case 'section': case 'article': case 'tr': case 'dt': case 'dd': case 'table': newline(1); return;
      case 'hr': if (!closing) { newline(2); emit('---'); newline(2); } return;
      case 'td': case 'th': if (!closing && !lineStart() && lastCh !== ' ') emit(' '); return;
      default: return;
    }
  };

  try {
    let pos = 0;
    while (pos < n) {
      // find the next real tag start; a `<` that does not start one is text
      let lt = html.indexOf('<', pos);
      let name = ''; let closing = false; let gt = -1; let nameEnd = 0; let kind: 'tag' | 'comment' | 'decl' = 'tag';
      while (lt >= 0) {
        const c1 = html.charCodeAt(lt + 1);
        if (c1 === 33 || c1 === 63) {
          if (c1 === 33 && html.startsWith('--', lt + 2)) { kind = 'comment'; break; }
          if (gtFrom(lt + 1) >= 0) { kind = 'decl'; gt = gtFrom(lt + 1); break; }
        } else {
          closing = c1 === 47;
          const s = lt + (closing ? 2 : 1);
          if (isLetter(html.charCodeAt(s))) {
            let e = s; while (e < n && e - s < 32 && isNameChar(html.charCodeAt(e))) e++;
            const after = html.charCodeAt(e);
            if (e < n && (isSpace(after) || after === 47 || after === 62)) {
              const g = gtFrom(e);
              if (g >= 0) { name = lower(html.slice(s, e)); gt = g; nameEnd = e; break; }
            }
          }
        }
        lt = html.indexOf('<', lt + 1);
        closing = false;
      }
      const textEnd = lt < 0 ? n : lt;
      if (textEnd > pos) emitTextWithSounds(pos, textEnd);
      if (lt < 0) break;
      if (kind === 'comment') { const end = html.indexOf('-->', lt + 4); pos = end < 0 ? n : end + 3; continue; }
      if (kind === 'decl') { pos = gt + 1; continue; }
      if (++tags > FIELD_LIMITS.maxTags) throw new Budget();
      const span = html.slice(nameEnd, gt);
      pos = gt + 1;
      if (!closing && RAW_DROP.has(name)) { pos = rawSkip(pos, name); continue; }
      if (closing && RAW_DROP.has(name)) continue;
      if (!VOID.has(name) && !UNCOUNTED.has(name) && !(span.endsWith('/'))) {
        if (!closing) { if (++depth > FIELD_LIMITS.maxDepth) throw new Budget(); } else if (depth > 0) depth--;
      }
      handleTag(name, closing, span);
    }
    if (code) closeCode();
    // unclosed inline spans simply stay as text
  } catch (e) {
    if (e instanceof Budget) return { ok: false, code: 'field-too-complex' };
    return { ok: false, code: 'field-too-complex' };
  }

  // normalise: trailing spaces before a newline, runs of blank lines, the ends
  let text = parts.join('');
  parts = [];
  let out = '';
  let blank = 0;
  const lines = text.split('\n');
  for (const line of lines) {
    let end = line.length; while (end > 0 && line[end - 1] === ' ') end--;
    const l = line.slice(0, end);
    if (l === '') { blank++; if (blank > 1) continue; } else blank = 0;
    out += (out === '' && l === '' ? '' : out === '' ? '' : '\n') + l;
  }
  text = out.trim();
  text = text.replace(/<script/gi, '&lt;script').replace(/javascript:/gi, 'javascript&#58;');
  return { ok: true, text, media: usedMedia };
}
