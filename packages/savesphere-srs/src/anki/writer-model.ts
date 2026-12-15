/**
 * The pure half of the Anki exporter (32-SS5, Milestone 1019, PD-250): from cards and the review log to the ROW SETS of an Anki collection, the
 * note type and deck JSON, the guid, checksum and sort field, the Markdown to Anki HTML conversion and the media list. The Hub owns the SQLite and
 * zip writing (this package has no database, no crypto and no Node built-ins), so SHA-1 is an injected function.
 *
 * Fixed, stable note type ids: the same three note types (Basic, Basic (and reversed card), Cloze) go into every package, so a second export
 * imports onto the first without duplicating note types. Everything is escaped on the way out: `markdownToAnkiHtml` emits only `<b>`, `<i>`, `<s>`,
 * `<br>`, `<code>`, `<pre>`, `<ul>`, `<ol>`, `<li>`, `<a href>`, `<img src>` and `[sound:]`, and the text between them is HTML-escaped.
 *
 * A real Anki and AnkiDroid open of the output is an owed live pass (OWED-LIVE-PASS); the round trip through the importer is tested here.
 */
import type { CardKind } from '../card-kinds.js';
import { compareEntries, isUndo, undoneIds, type LogEntry, type ReviewLogEntry } from '../review-log.js';
import { createScheduler, type CardState, type Rating1to4 } from '../scheduler.js';
import { encodeVarintField } from './protobuf.js';
import { encodeMediaEntries } from './meta.js';
import { toHex, utf8Encode } from './utf8.js';

// ---------------------------------------------------------------------------------------------------------------------------------- note types

export interface AnkiNoteTypeDef {
  id: number;
  name: string;
  /** 0 normal, 1 cloze. */
  kind: 0 | 1;
  css: string;
  fields: readonly string[];
  templates: readonly { name: string; qfmt: string; afmt: string }[];
}

const BASE_CSS = '.card {\n  font-family: arial;\n  font-size: 20px;\n  text-align: center;\n  color: black;\n  background-color: white;\n}\n';
const ANSWER = '{{FrontSide}}\n\n<hr id=answer>\n\n';

/** The stable note types. The ids never change. */
export const ANKI_NOTE_TYPES: Readonly<Record<CardKind, AnkiNoteTypeDef>> = {
  basic: { id: 1_700_000_000_001, name: 'Basic', kind: 0, css: BASE_CSS, fields: ['Front', 'Back'], templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: `${ANSWER}{{Back}}` }] },
  reversed: {
    id: 1_700_000_000_002, name: 'Basic (and reversed card)', kind: 0, css: BASE_CSS, fields: ['Front', 'Back'],
    templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: `${ANSWER}{{Back}}` }, { name: 'Card 2', qfmt: '{{Back}}', afmt: `${ANSWER}{{Front}}` }],
  },
  cloze: {
    id: 1_700_000_000_003, name: 'Cloze', kind: 1, css: `${BASE_CSS}\n.cloze {\n font-weight: bold;\n color: blue;\n}\n.nightMode .cloze {\n color: lightblue;\n}\n`, fields: ['Text', 'Back Extra'],
    templates: [{ name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>\n{{Back Extra}}' }],
  },
};

/** The legacy (schema 11) `col.models` JSON for the given kinds. `now` is in seconds. */
export function buildModelsJson(kinds: Iterable<CardKind>, nowSeconds: number): string {
  const out: Record<string, unknown> = {};
  for (const kind of [...new Set(kinds)].sort()) {
    const t = ANKI_NOTE_TYPES[kind];
    out[String(t.id)] = {
      id: String(t.id), name: t.name, type: t.kind, mod: nowSeconds, usn: -1, sortf: 0, did: 1, css: t.css,
      latexPre: '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
      latexPost: '\\end{document}', latexsvg: false, tags: [], vers: [],
      req: t.kind === 1 ? [[0, 'any', [0]]] : t.templates.map((_x, i) => [i, 'any', [i]]),
      flds: t.fields.map((name, ord) => ({ name, ord, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] })),
      tmpls: t.templates.map((x, ord) => ({ name: x.name, ord, qfmt: x.qfmt, afmt: x.afmt, bqfmt: '', bafmt: '', did: null, bfont: '', bsize: 0 })),
    };
  }
  return JSON.stringify(out);
}

export interface AnkiDeckRow { id: number; name: string }

/** The legacy `col.decks` JSON. */
export function buildDecksJson(decks: readonly AnkiDeckRow[], nowSeconds: number): string {
  const out: Record<string, unknown> = {};
  for (const d of decks) {
    out[String(d.id)] = {
      id: d.id, name: d.name, mod: nowSeconds, usn: -1, lrnToday: [0, 0], revToday: [0, 0], newToday: [0, 0], timeToday: [0, 0], collapsed: false, browserCollapsed: false,
      desc: '', dyn: 0, conf: 1, extendNew: 0, extendRev: 0,
    };
  }
  return JSON.stringify(out);
}

/** The legacy `col.dconf` JSON: the one default options group. */
export function buildDeckConfigJson(nowSeconds: number): string {
  return JSON.stringify({
    1: {
      id: 1, mod: nowSeconds, name: 'Default', usn: -1, maxTaken: 60, autoplay: true, timer: 0, replayq: true, dyn: false,
      new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20 },
      rev: { bury: false, ease4: 1.3, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2 },
      lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------- text

const escapeHtml = (s: string): string => {
  let o = '';
  for (let i = 0; i < s.length; i++) { const c = s[i]!; o += c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c; }
  return o;
};
const escapeAttr = (s: string): string => escapeHtml(s).split('"').join('&quot;');

const trimSpaces = (s: string): string => { let e = s.length; while (e > 0 && s[e - 1] === ' ') e--; return e === s.length ? s : s.slice(0, e); };

const MARKDOWN_ESCAPES = '\\*`_~#<>-+.&';
const MAX_PARSED_CHARS = 200_000;

export interface HtmlOptions {
  /** The file name Anki should use for attachment `N` (`media:N`); falls back to the name written in the Markdown. */
  mediaName?: (index: number) => string | undefined;
}

interface InlineContext { bold: boolean; italic: boolean; strike: boolean; link: boolean }

function safeUrl(url: string): string | null {
  const l = url.toLowerCase();
  if (!(l.startsWith('http://') || l.startsWith('https://') || l.startsWith('mailto:'))) return null;
  for (let i = 0; i < url.length; i++) { const c = url.charCodeAt(i); if (c < 33 || c === 127 || url[i] === '"' || url[i] === '<' || url[i] === '>') return null; }
  return url;
}

function inlineToHtml(s: string, options: HtmlOptions, ctx: InlineContext, fail: Set<string>): string {
  let out = '';
  let i = 0;
  const n = s.length;
  const closer = (marker: string, from: number): number => {
    if (fail.has(marker)) return -1;
    let j = s.indexOf(marker, from);
    while (j >= 0 && marker === '*' && (s[j + 1] === '*' || s[j - 1] === '*')) j = s.indexOf(marker, j + (s[j + 1] === '*' ? 2 : 1));
    if (j < 0 && !ctx.bold && !ctx.italic && !ctx.strike) fail.add(marker);
    return j;
  };
  const wrap = (marker: string, tag: string, flag: keyof InlineContext): boolean => {
    if (ctx[flag]) return false;
    const j = closer(marker, i + marker.length);
    if (j <= i + marker.length) return false;
    const inner = s.slice(i + marker.length, j);
    if (inner[0] === ' ' || inner[inner.length - 1] === ' ') return false;
    out += `<${tag}>${inlineToHtml(inner, options, { ...ctx, [flag]: true }, fail)}</${tag}>`;
    i = j + marker.length;
    return true;
  };
  while (i < n) {
    const c = s[i]!;
    if (c === '\\') {
      const next = s[i + 1];
      if (next !== undefined && MARKDOWN_ESCAPES.includes(next)) { out += escapeHtml(next); i += 2; continue; }
      out += '\\'; i++; continue;
    }
    if (c === '`') {
      let run = 1; while (s[i + run] === '`') run++;
      const marker = '`'.repeat(run);
      const key = `\`${run}`;
      let j = -1;
      if (!fail.has(key)) {
        let from = i + run;
        while (true) {
          const k = s.indexOf(marker, from);
          if (k < 0) { fail.add(key); break; }
          if (s[k - 1] !== '`' && s[k + run] !== '`') { j = k; break; }
          from = k + 1;
          while (s[from] === '`') from++;
        }
      }
      if (j > 0) {
        let text = s.slice(i + run, j);
        if (text.length > 2 && text[0] === ' ' && text[text.length - 1] === ' ' && text.trim() !== '') text = text.slice(1, -1);
        out += `<code>${escapeHtml(text)}</code>`; i = j + run; continue;
      }
      out += marker; i += run; continue;
    }
    if (c === '[' && !ctx.link) {
      let depth = 0; let j = -1;
      const limit = Math.min(n, i + 600);
      for (let k = i; k < limit; k++) { const ch = s[k]; if (ch === '[') depth++; else if (ch === ']') { depth--; if (depth === 0) { j = k; break; } } else if (ch === '\\') k++; }
      if (j > 0 && s[j + 1] === '(') {
        const close = s.indexOf(')', j + 2);
        if (close > 0) {
          const label = s.slice(i + 1, j);
          const url = s.slice(j + 2, close);
          const media = /^media:(\d{1,6})$/.exec(url);
          if (media && label.startsWith('image: ')) { const name = options.mediaName?.(Number(media[1])) ?? label.slice(7); out += `<img src="${escapeAttr(name)}">`; i = close + 1; continue; }
          if (media && label.startsWith('audio: ')) { const name = options.mediaName?.(Number(media[1])) ?? label.slice(7); out += `[sound:${escapeHtml(name.split(']').join('').split('\n').join(' '))}]`; i = close + 1; continue; }
          const href = safeUrl(url);
          if (href) { out += `<a href="${escapeAttr(href)}">${inlineToHtml(label, options, { ...ctx, link: true }, fail)}</a>`; i = close + 1; continue; }
        }
      }
    }
    if (c === '*') {
      if (s[i + 1] === '*' ? wrap('**', 'b', 'bold') : wrap('*', 'i', 'italic')) continue;
    } else if (c === '~' && s[i + 1] === '~' && wrap('~~', 's', 'strike')) continue;
    if (c === '&') {
      const rest = s.slice(i, i + 7);
      if (rest.startsWith('&lt;') || rest.startsWith('&gt;')) { out += rest.slice(0, 4); i += 4; continue; }
      if (rest.startsWith('&amp;')) { out += '&amp;'; i += 5; continue; }
      if (rest.startsWith('&#93;')) { out += ']'; i += 5; continue; }
      if (rest.startsWith('&#91;')) { out += '['; i += 5; continue; }
      if (rest.startsWith('&#41;')) { out += ')'; i += 5; continue; }
      if (rest.startsWith('&#58;')) { out += ':'; i += 5; continue; }
      out += '&amp;'; i++; continue;
    }
    out += c === '<' ? '&lt;' : c === '>' ? '&gt;' : c;
    i++;
  }
  return out;
}

/**
 * Markdown (the subset the importer produces) to Anki field HTML. Everything is escaped; the output holds only the tags listed in the file header.
 * A field over 200,000 characters is escaped as plain text with `<br>` line breaks (no Markdown parsing), so the cost is always linear.
 */
export function markdownToAnkiHtml(md: string, options: HtmlOptions = {}): string {
  const text = String(md ?? '').replace(/\r\n?/g, '\n').trimEnd();
  if (text === '') return '';
  if (text.length > MAX_PARSED_CHARS) return escapeHtml(text).split('\n').join('<br>');
  const fail = new Set<string>();
  const ctx: InlineContext = { bold: false, italic: false, strike: false, link: false };
  let out = '';
  let lastBlock = false;
  const lists: { ordered: boolean; indent: number }[] = [];
  const closeAll = () => { while (lists.length) { const l = lists.pop()!; out += l.ordered ? '</li></ol>' : '</li></ul>'; } lastBlock = true; };
  const lines = text.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = trimSpaces(lines[li]!);
    if (line.trimStart().startsWith('```')) {
      const fence = /^ {0,3}(`{3,})/.exec(line)?.[1];
      if (fence) {
        closeAll();
        const body: string[] = [];
        let k = li + 1;
        while (k < lines.length && !(lines[k]!.trim().startsWith(fence) && lines[k]!.trim().replace(/`/g, '') === '')) body.push(lines[k++]!);
        out += `<pre>${escapeHtml(body.join('\n'))}</pre>`; lastBlock = true; li = k; continue;
      }
    }
    const item = /^( *)([-+*]|\d{1,9}[.)]) (.*)$/.exec(line);
    if (item) {
      const indent = item[1]!.length;
      const ordered = /\d/.test(item[2]!);
      while (lists.length && lists[lists.length - 1]!.indent > indent) { const l = lists.pop()!; out += l.ordered ? '</li></ol>' : '</li></ul>'; }
      const top = lists[lists.length - 1];
      if (top && top.indent === indent && top.ordered === ordered) out += '</li><li>';
      else if (top && top.indent === indent) { lists.pop(); out += top.ordered ? '</li></ol>' : '</li></ul>'; lists.push({ ordered, indent }); out += ordered ? '<ol><li>' : '<ul><li>'; }
      else { lists.push({ ordered, indent }); out += ordered ? '<ol><li>' : '<ul><li>'; }
      out += inlineToHtml(item[3]!, options, ctx, fail); lastBlock = false;
      continue;
    }
    if (lists.length) closeAll();
    if (line === '') { if (out !== '' && !lastBlock) out += '<br>'; continue; }
    if (out !== '' && !lastBlock) out += '<br>';
    const heading = /^#{1,6} (.+)$/.exec(line);
    out += heading ? `<b>${inlineToHtml(heading[1]!, options, { ...ctx, bold: true }, fail)}</b>` : inlineToHtml(line, options, ctx, fail); lastBlock = false;
  }
  if (lists.length) closeAll();
  while (out.endsWith('<br>')) out = out.slice(0, -4);
  return out;
}

/** The text of an HTML field with tags removed and the five entities decoded: the sort field and the checksum input. */
export function stripAnkiHtml(html: string): string {
  let out = '';
  let i = 0;
  while (i < html.length) {
    if (html[i] === '<') {
      const j = html.indexOf('>', i + 1);
      if (j < 0) { out += html.slice(i); break; }
      const name = html.slice(i + 1, Math.min(j, i + 6)).toLowerCase();
      if (name.startsWith('br') || name.startsWith('/li') || name.startsWith('/p') || name.startsWith('/div') || name.startsWith('li') || name.startsWith('div') || name.startsWith('p>')) out += ' ';
      i = j + 1; continue;
    }
    out += html[i]; i++;
  }
  const text = out.split('&lt;').join('<').split('&gt;').join('>').split('&quot;').join('"').split('&nbsp;').join(' ').split('&amp;').join('&');
  let collapsed = '';
  for (let k = 0; k < text.length; k++) { const c = text[k]!; if (c === ' ' || c === '\n' || c === '\t') { if (!collapsed.endsWith(' ')) collapsed += ' '; } else collapsed += c; }
  return collapsed.trim();
}

// ---------------------------------------------------------------------------------------------------------------------------------- ids and checksums

export type Sha1 = (bytes: Uint8Array) => Uint8Array;

const BASE91 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&()*+,-./:;<=>?@[]^_`{|}~';

/** Anki's guid format (the base 91 text of a 64-bit number), made deterministic: the first 8 bytes of SHA-1 of a namespaced note id. */
export function ankiGuid(noteId: string, sha1: Sha1): string {
  const digest = sha1(utf8Encode(`dude-note:${noteId}`));
  let n = 0n;
  for (let i = 0; i < 8; i++) n = (n << 8n) | BigInt(digest[i] ?? 0);
  let out = '';
  do { out = BASE91[Number(n % 91n)] + out; n /= 91n; } while (n > 0n);
  return out;
}

/** Anki's note checksum: the first 8 hex digits of SHA-1 of the sort field, as a number. */
export function ankiChecksum(sortField: string, sha1: Sha1): number {
  return parseInt(toHex(sha1(utf8Encode(sortField))).slice(0, 8), 16);
}

// ---------------------------------------------------------------------------------------------------------------------------------- the row sets

export interface ExportCardInput {
  /** The card's id in the review log. */
  id: string;
  /** 0 for basic, 0 and 1 for reversed, the cloze number minus 1 for cloze. */
  ordinal: number;
  state?: CardState;
  suspended?: boolean;
}

export interface ExportNoteInput {
  /** The item id; the source of the guid. */
  id: string;
  kind: CardKind;
  front: string;
  back: string;
  tags: readonly string[];
  /** The deck path joined with `::`. */
  deck: string;
  cards: readonly ExportCardInput[];
}

export interface ExportInput {
  notes: readonly ExportNoteInput[];
  /** The review log (undo entries cancel their targets). */
  log: readonly LogEntry[];
  now: Date | string;
  sha1: Sha1;
  mediaName?: (index: number) => string | undefined;
}

export interface AnkiNoteOut { id: number; guid: string; mid: number; mod: number; tags: string; fields: string[]; sfld: string; csum: number }
export interface AnkiCardOut { id: number; nid: number; did: number; ord: number; type: number; queue: number; due: number; ivl: number; factor: number; reps: number; lapses: number; odid: number }
export interface AnkiRevlogOut { id: number; cid: number; ease: number; ivl: number; lastIvl: number; factor: number; time: number; type: number }

export interface AnkiCollectionRows {
  /** `col.crt`: a UTC day boundary in seconds, at or before every due date and review. */
  crt: number;
  mod: number;
  decks: AnkiDeckRow[];
  noteTypes: AnkiNoteTypeDef[];
  notes: AnkiNoteOut[];
  cards: AnkiCardOut[];
  revlog: AnkiRevlogOut[];
  /** Legacy collection JSON (schema 11); the Hub builds schema 18's tables from `noteTypes` and `decks`. */
  json: { conf: string; models: string; decks: string; dconf: string; tags: string };
}

const DAY_MS = 86_400_000;
const FS = '\x1f';
const toMs = (v: Date | string): number => (v instanceof Date ? v.getTime() : Date.parse(v));

const cardType = (s: CardState['state']): number => (s === 'new' ? 0 : s === 'learning' ? 1 : s === 'review' ? 2 : 3);
const revlogType = (s: CardState['state']): number => (s === 'review' ? 1 : s === 'relearning' ? 2 : 0);

/**
 * Builds the row sets. Deterministic for a given input order and `now`. Note and card ids count up from `now` in milliseconds; deck ids are fixed by
 * the sorted deck names (`Default` is 1, the rest count from 2001, parents included).
 */
export function buildCollectionRows(input: ExportInput): AnkiCollectionRows {
  const nowMs = toMs(input.now);
  if (Number.isNaN(nowMs)) throw new RangeError('now must be a valid time');
  let earliest = nowMs;
  for (const note of input.notes) for (const card of note.cards) if (card.state) { const d = Date.parse(card.state.due); if (!Number.isNaN(d) && d < earliest) earliest = d; }
  // The log is bucketed by card once (a scan of the whole log per card would be quadratic for a large deck).
  const undone = undoneIds(input.log);
  const logByCard = new Map<string, ReviewLogEntry[]>();
  for (const entry of input.log) {
    if (isUndo(entry) || undone.has(entry.id) || ![1, 2, 3, 4].includes(entry.rating) || Number.isNaN(Date.parse(entry.at))) continue;
    const held = logByCard.get(entry.cardId);
    if (held === undefined) logByCard.set(entry.cardId, [entry]); else held.push(entry);
  }
  const reviewsByCard = new Map<string, ReviewLogEntry[]>();
  for (const note of input.notes) for (const card of note.cards) {
    const live = (logByCard.get(card.id) ?? []).slice().sort(compareEntries);
    reviewsByCard.set(card.id, live);
    for (const r of live) { const t = Date.parse(r.at); if (t < earliest) earliest = t; }
  }
  const crt = Math.floor(earliest / DAY_MS) * 86_400;
  const modSeconds = Math.floor(nowMs / 1000);

  const deckNames = new Set<string>();
  for (const note of input.notes) {
    const parts = (note.deck || 'Default').split('::');
    for (let i = 1; i <= parts.length; i++) deckNames.add(parts.slice(0, i).join('::'));
  }
  const deckIds = new Map<string, number>();
  let nextDeck = 2001;
  for (const name of [...deckNames].sort()) deckIds.set(name, name === 'Default' ? 1 : nextDeck++);
  const decks: AnkiDeckRow[] = [{ id: 1, name: 'Default' }];
  for (const [name, id] of deckIds) if (id !== 1) decks.push({ id, name });

  const scheduler = createScheduler();
  const notes: AnkiNoteOut[] = [];
  const cards: AnkiCardOut[] = [];
  const revlog: AnkiRevlogOut[] = [];
  const usedKinds = new Set<CardKind>();
  const seenRevlogIds = new Set<number>();
  let noteId = nowMs;
  let cardId = nowMs + 1_000_000;
  let position = 0;
  for (const note of input.notes) {
    const type = ANKI_NOTE_TYPES[note.kind];
    usedKinds.add(note.kind);
    const fields = [markdownToAnkiHtml(note.front, { mediaName: input.mediaName }), markdownToAnkiHtml(note.back, { mediaName: input.mediaName })];
    const sfld = stripAnkiHtml(fields[0]!);
    const nid = ++noteId;
    notes.push({
      id: nid, guid: ankiGuid(note.id, input.sha1), mid: type.id, mod: modSeconds,
      tags: note.tags.length ? ` ${note.tags.map((t) => t.split(' ').join('_')).join(' ')} ` : '', fields, sfld, csum: ankiChecksum(sfld, input.sha1),
    });
    const did = deckIds.get(note.deck || 'Default') ?? 1;
    for (const card of [...note.cards].sort((a, b) => a.ordinal - b.ordinal)) {
      const id = ++cardId;
      const state = card.state;
      let due = ++position;
      if (state && state.state !== 'new') {
        const dueMs = Date.parse(state.due);
        due = state.state === 'review' ? Math.max(0, Math.round((dueMs - crt * 1000) / DAY_MS)) : Math.floor(dueMs / 1000);
      }
      cards.push({
        id, nid, did, ord: card.ordinal, type: state ? cardType(state.state) : 0,
        queue: card.suspended ? -1 : !state || state.state === 'new' ? 0 : state.state === 'review' ? 2 : 1,
        due, ivl: state?.state === 'review' ? Math.max(0, state.scheduledDays) : 0, factor: state && (state.state === 'review' || state.state === 'relearning') ? 2500 : 0,
        reps: state?.reps ?? 0, lapses: state?.lapses ?? 0, odid: 0,
      });
      // the review history: replay the live reviews to learn each interval
      let s: CardState | undefined;
      let lastIvl = 0;
      for (const r of reviewsByCard.get(card.id) ?? []) {
        s ??= scheduler.newCardState(r.at);
        const before = s;
        const result = scheduler.review(s, r.rating as Rating1to4, r.at, r.durationMs);
        s = result.state;
        const at = Date.parse(r.at);
        const ivl = s.state === 'review' ? Math.max(1, s.scheduledDays) : -Math.max(1, Math.round((Date.parse(s.due) - at) / 1000));
        let rid = at; while (seenRevlogIds.has(rid)) rid++; seenRevlogIds.add(rid);
        revlog.push({ id: rid, cid: id, ease: r.rating, ivl, lastIvl, factor: s.state === 'review' ? 2500 : 0, time: Math.min(Math.max(0, r.durationMs), 3_600_000), type: revlogType(before.state) });
        lastIvl = ivl;
      }
    }
  }
  revlog.sort((a, b) => a.id - b.id);
  return {
    crt, mod: modSeconds, decks, noteTypes: [...usedKinds].sort().map((k) => ANKI_NOTE_TYPES[k]), notes, cards, revlog,
    json: { conf: '{}', models: buildModelsJson(usedKinds, modSeconds), decks: buildDecksJson(decks, modSeconds), dconf: buildDeckConfigJson(modSeconds), tags: '{}' },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------- media

/** The legacy `media` JSON: the zip entry number (its position) to the file name. */
export function buildLegacyMediaMapJson(names: readonly string[]): string {
  const out: Record<string, string> = {};
  names.forEach((name, i) => { out[String(i)] = name; });
  return JSON.stringify(out);
}

/** The latest format's `media` message (the Hub zstd-compresses it): entries in zip entry order. `sha1` is lowercase hex. */
export function buildMediaEntriesMessage(files: readonly { name: string; size: number; sha1: string }[]): Uint8Array {
  return encodeMediaEntries(files);
}

/** The latest format's `meta` message for the version this writer produces (3). */
export const buildPackageMeta = (): Uint8Array => encodeVarintField(1, 3);
