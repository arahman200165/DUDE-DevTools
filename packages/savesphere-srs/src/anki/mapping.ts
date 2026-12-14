/**
 * Anki rows to SaveSphere cards and review log entries (32-SS5, Milestone 1019, PD-250). Pure functions over plain row objects, so the Hub feeds
 * them from SQLite and this package needs no database.
 *
 * Rules (PD-250, confirmed by the Milestone 1005 spike):
 * - note types: a cloze type is `cloze`; two fields and one template is `basic`; two fields and two templates where the second template shows
 *   field 2 and not field 1 is `reversed`; every other shape (optional-reversed, three or more fields, no templates) is `other`, imported as basic
 *   with a `note-type-other` report line;
 * - cards: basic and other keep ordinal 0; reversed keeps 0 and 1; a cloze card's ordinal is Anki's `ord`, which is the cloze number minus 1;
 * - fields become Markdown through `ankiFieldToMarkdown` and are never rendered; templates are read only to compare with field names;
 * - the review log: ease 1 to 4 is the rating; type 4 (manual) and 5 (reschedule) and ease 0 are skipped (`revlog-manual-skipped`); a row for a card
 *   that is not imported is `revlog-orphan`; entry ids are `anki-` plus a hash, so a re-import of the same package yields the same ids and the log merge
 *   (a union by id) never duplicates;
 * - FSRS state is initialised by replaying the imported log through the scheduler (a card with no log starts new); Anki's own schedule is kept as
 *   the `legacy` block of the report and is never used for scheduling.
 */
import type { CardKind } from '../card-kinds.js';
import { hash128 } from '../make-flashcards.js';
import { liveReviews, replayCardState, type ReviewLogEntry } from '../review-log.js';
import { createScheduler, type CardState, type Scheduler } from '../scheduler.js';
import { ApkgRefused, ReportBuilder, type ApkgLegacyBlock, type ApkgWarningCode } from './codes.js';
import { ankiFieldToMarkdown, type MediaRef } from './fields.js';
import { FIELD_LIMITS, ANKI_LIMITS } from './limits.js';

/** The separator between the fields of `notes.flds` (and between the levels of a schema 18 deck name). */
export const FIELD_SEPARATOR = '\x1f';

// ---------------------------------------------------------------------------------------------------------------------------------- rows

/** One note type. The Hub reads it from `col.models` (schema 11: `type === 1` is `cloze`) or from `notetypes`, `fields` and `templates` (schema 18). */
export interface AnkiModelRow {
  id: number;
  name: string;
  cloze: boolean;
  /** Field names in order. */
  fields: readonly string[];
  /** Templates in order; only their text is read, to compare with field names. */
  templates: readonly { name: string; qfmt: string; afmt: string }[];
}

export interface AnkiNoteRow {
  id: number;
  guid: string;
  mid: number;
  /** Space separated. */
  tags: string;
  /** The fields joined with U+001F. */
  flds: string;
}

export interface AnkiCardRow {
  id: number;
  nid: number;
  did: number;
  /** The original deck of a card in a filtered deck (0 when none). */
  odid: number;
  ord: number;
  type: number;
  queue: number;
  due: number;
  ivl: number;
  factor: number;
  reps: number;
  lapses: number;
}

export interface AnkiRevlogRow {
  /** Milliseconds since the epoch; the primary key. */
  id: number;
  cid: number;
  ease: number;
  ivl: number;
  lastIvl: number;
  factor: number;
  time: number;
  type: number;
}

// ---------------------------------------------------------------------------------------------------------------------------------- note types

export type NoteTypeKind = 'basic' | 'reversed' | 'cloze' | 'other';
export type NoteTypeRule = 'cloze-flag' | 'two-fields-one-template' | 'reversed-templates' | 'other-shape' | 'unknown-model';

export interface NoteTypeMapping {
  modelId: number;
  name: string;
  kind: NoteTypeKind;
  rule: NoteTypeRule;
  /** The card kind the notes of this type become (`other` becomes `basic`). */
  cardKind: CardKind;
}

/**
 * True when a template shows `field`: a `{{Field}}` tag, with or without filters (`{{text:Field}}`, `{{hint:Field}}`). Conditional sections
 * (`{{#Field}}`, `{{^Field}}`, `{{/Field}}`) do not show it. Scanned in one pass; nothing is executed.
 */
export function templateShowsField(template: string, field: string): boolean {
  let at = template.indexOf('{{');
  while (at >= 0) {
    const end = template.indexOf('}}', at + 2);
    if (end < 0) return false;
    let body = template.slice(at + 2, end).trim();
    if (body !== '' && !'#^/!'.includes(body[0]!)) {
      const colon = body.lastIndexOf(':');
      if (colon >= 0) body = body.slice(colon + 1).trim();
      if (body === field) return true;
    }
    at = template.indexOf('{{', end + 2);
  }
  return false;
}

export function mapNoteType(model: AnkiModelRow): NoteTypeMapping {
  const base = { modelId: model.id, name: model.name.slice(0, 120) };
  if (model.cloze) return { ...base, kind: 'cloze', rule: 'cloze-flag', cardKind: 'cloze' };
  const [f0, f1] = model.fields;
  if (model.fields.length === 2 && model.templates.length === 1) return { ...base, kind: 'basic', rule: 'two-fields-one-template', cardKind: 'basic' };
  if (
    model.fields.length === 2 && model.templates.length === 2 && f0 !== undefined && f1 !== undefined
    && templateShowsField(model.templates[0]!.qfmt, f0) && templateShowsField(model.templates[1]!.qfmt, f1) && !templateShowsField(model.templates[1]!.qfmt, f0)
  ) return { ...base, kind: 'reversed', rule: 'reversed-templates', cardKind: 'reversed' };
  return { ...base, kind: 'other', rule: 'other-shape', cardKind: 'basic' };
}

export function mapNoteTypes(models: readonly AnkiModelRow[]): Map<number, NoteTypeMapping> {
  const out = new Map<number, NoteTypeMapping>();
  for (const model of models) out.set(model.id, mapNoteType(model));
  return out;
}

/** The mapping of a note whose type is not in the package: imported as basic. */
export const unknownNoteType = (modelId: number): NoteTypeMapping => ({ modelId, name: '', kind: 'other', rule: 'unknown-model', cardKind: 'basic' });

// ---------------------------------------------------------------------------------------------------------------------------------- notes and cards

const CARD_STATE = ['new', 'learning', 'review', 'relearning'] as const;
const DAY_MS = 86_400_000;

const isoOrNull = (ms: number): string | null => (Number.isFinite(ms) && Math.abs(ms) < 8.64e15 && !Number.isNaN(new Date(ms).getTime()) ? new Date(ms).toISOString() : null);

/** Anki's own schedule for the report. `crt` is `col.crt` in seconds (the day boundary review due days count from). */
export function legacyBlockOf(card: AnkiCardRow, crt: number): ApkgLegacyBlock {
  const day = card.type === 2 || card.queue === 3;
  const due = day ? isoOrNull(crt * 1000 + card.due * DAY_MS) : card.type === 1 || card.type === 3 ? isoOrNull(card.due * 1000) : null;
  return {
    state: CARD_STATE[card.type] ?? 'new',
    ivl: card.ivl > 0 ? card.ivl : 0,
    ease: card.factor > 0 ? card.factor : 0,
    due,
    suspended: card.queue === -1,
    buried: card.queue === -2 || card.queue === -3,
    reps: Math.max(0, card.reps | 0),
    lapses: Math.max(0, card.lapses | 0),
  };
}

export interface MappedCard {
  ankiCardId: number;
  /** The card ordinal: 0 for basic, 0 and 1 for reversed, the cloze number minus 1 for cloze. */
  ordinal: number;
  /** The deck path (`A::B` is `['A', 'B']`); a filtered-deck card uses its original deck. */
  deck: string[];
  legacy: ApkgLegacyBlock;
}

export interface MappedNote {
  ankiNoteId: number;
  /** Anki's guid; the stable source id of the note. */
  guid: string;
  kind: CardKind;
  noteTypeName: string;
  front: string;
  back: string;
  tags: string[];
  cards: MappedCard[];
  /** The attachment numbers the fields use. */
  media: number[];
  /** Warnings the report records for this note (`example` is the note id). */
  warnings: ApkgWarningCode[];
  /** Cards of a note type that is not mapped one to one (a third template, an optional reverse) that were not imported. */
  cardsDropped: number;
}

export type MapNoteResult =
  | { ok: true; note: MappedNote }
  | { ok: false; warning: 'field-too-large' | 'note-without-cards' };

export interface MapNoteInput {
  note: AnkiNoteRow;
  /** `undefined` for a note whose type is not in the package. */
  mapping: NoteTypeMapping | undefined;
  /** The cards of this note. */
  cards: readonly AnkiCardRow[];
  decks: ReadonlyMap<number, string>;
  /** `col.crt` in seconds. */
  collectionCreated: number;
  mediaMap?: ReadonlyMap<string, MediaRef>;
}

function splitTags(tags: string): string[] {
  const out: string[] = [];
  for (const t of String(tags ?? '').split(/\s+/)) {
    if (t === '' || t.length > FIELD_LIMITS.maxTagChars) continue;
    out.push(t);
    if (out.length >= FIELD_LIMITS.maxTagsPerNote) break;
  }
  return out;
}

export function mapNote(input: MapNoteInput): MapNoteResult {
  const { note, cards } = input;
  const flds = typeof note.flds === 'string' ? note.flds : '';
  if (flds.length > ANKI_LIMITS.noteBytes) return { ok: false, warning: 'field-too-large' };
  if (cards.length === 0) return { ok: false, warning: 'note-without-cards' };
  const mapping = input.mapping ?? unknownNoteType(note.mid);
  const raw = flds.split(FIELD_SEPARATOR);
  if (raw.length > FIELD_LIMITS.maxFieldsPerNote) return { ok: false, warning: 'field-too-large' };

  const warnings: ApkgWarningCode[] = [];
  if (mapping.kind === 'other') warnings.push('note-type-other');
  const media: number[] = [];
  const fields: string[] = [];
  let complex = false;
  for (const html of raw) {
    const r = ankiFieldToMarkdown(html, { mediaMap: input.mediaMap });
    if (!r.ok) {
      if (r.code === 'field-too-large') return { ok: false, warning: 'field-too-large' };
      complex = true; fields.push(''); continue;
    }
    fields.push(r.text);
    for (const m of r.media) if (!media.includes(m)) media.push(m);
  }
  if (complex) warnings.push('field-too-complex');

  const front = fields[0] ?? '';
  const back = mapping.kind === 'cloze' ? fields[1] ?? '' : fields.slice(1).filter((f) => f !== '').join('\n\n');
  const maxOrdinal = mapping.kind === 'cloze' ? 98 : mapping.kind === 'reversed' ? 1 : 0;

  const mapped: MappedCard[] = [];
  let dropped = 0;
  for (const c of [...cards].sort((a, b) => a.ord - b.ord || a.id - b.id)) {
    if (!Number.isInteger(c.ord) || c.ord < 0 || c.ord > maxOrdinal) { dropped++; continue; }
    const did = c.odid > 0 ? c.odid : c.did;
    const deck = (input.decks.get(did) ?? 'Default').split(FIELD_SEPARATOR).join('::').split('::');
    mapped.push({ ankiCardId: c.id, ordinal: c.ord, deck, legacy: legacyBlockOf(c, input.collectionCreated) });
  }
  if (mapped.length === 0) return { ok: false, warning: 'note-without-cards' };
  return {
    ok: true,
    note: {
      ankiNoteId: note.id,
      guid: String(note.guid).slice(0, FIELD_LIMITS.maxGuidChars),
      kind: mapping.cardKind,
      noteTypeName: mapping.name,
      front,
      back,
      tags: splitTags(note.tags),
      cards: mapped,
      media,
      warnings,
      cardsDropped: dropped,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------- review log

export interface MapRevlogOptions {
  /** When true a malformed row (a non-integer id, card id or ease) refuses the package (`sqlite-malformed`); otherwise it is counted as skipped. */
  strict?: boolean;
  /** Receives `revlog-manual-skipped` and `revlog-orphan` (with the row id as the example). */
  report?: ReportBuilder;
  scheduler?: Scheduler;
}

const MAX_DURATION_MS = 3_600_000;

/** The deterministic, replica-safe id of an imported review. */
export const importedReviewId = (revlogId: number, cardRef: string): string => `anki-${hash128(`${revlogId}|${cardRef}`)}`;

/**
 * Maps revlog rows to review log entries. `cardRefs` maps an Anki card id to the id of the imported card (rows for any other card are orphans).
 * The result is in the log's total order. `stateBefore` is the real FSRS state before each review, computed by replaying the card's own earlier rows.
 */
export function mapRevlog(rows: Iterable<AnkiRevlogRow>, cardRefs: ReadonlyMap<number, string>, options: MapRevlogOptions = {}): ReviewLogEntry[] {
  const { strict = false, report } = options;
  const scheduler = options.scheduler ?? createScheduler();
  const byCard = new Map<string, { at: number; id: string; rating: 1 | 2 | 3 | 4; durationMs: number; row: number }[]>();
  for (const r of rows) {
    if (!Number.isSafeInteger(r.id) || !Number.isSafeInteger(r.cid) || !Number.isInteger(r.ease) || !Number.isInteger(r.type) || Number.isNaN(new Date(r.id).getTime())) {
      if (strict) throw new ApkgRefused('sqlite-malformed');
      report?.add('revlog-manual-skipped', Number.isSafeInteger(r.id) ? r.id : undefined);
      continue;
    }
    const ref = cardRefs.get(r.cid);
    if (ref === undefined) { report?.add('revlog-orphan', r.id); continue; }
    if (r.ease < 1 || r.ease > 4 || r.type === 4 || r.type === 5) { report?.add('revlog-manual-skipped', r.id); continue; }
    let list = byCard.get(ref);
    if (!list) byCard.set(ref, (list = []));
    list.push({ at: r.id, id: importedReviewId(r.id, ref), rating: r.ease as 1 | 2 | 3 | 4, durationMs: Math.min(Math.max(0, Number(r.time) || 0), MAX_DURATION_MS), row: r.id });
  }
  const out: ReviewLogEntry[] = [];
  for (const [cardId, list] of byCard) {
    list.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
    let state: CardState | undefined;
    for (const e of list) {
      const at = new Date(e.at).toISOString();
      state ??= scheduler.newCardState(at);
      const result = scheduler.review(state, e.rating, at, e.durationMs);
      out.push({ id: e.id, cardId, kind: 'review', rating: e.rating, at, durationMs: e.durationMs, stateBefore: result.logEntry.stateBefore });
      state = result.state;
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export interface ImportedCardState {
  /** The FSRS state: the replay of the card's imported log, or a new card when it has none. */
  state: CardState;
  /** Anki's own schedule, for the report only. */
  legacy: ApkgLegacyBlock;
  /** True when the state came from at least one replayed review. */
  fromLog: boolean;
}

/** Initialises a card's FSRS state from its imported log (`replayCardState`); a card with no live review starts new at `now`. */
export function buildImportedCardState(
  input: { cardId: string; entries: readonly ReviewLogEntry[]; legacy: ApkgLegacyBlock },
  options: { now: Date | string; scheduler?: Scheduler },
): ImportedCardState {
  const fromLog = liveReviews(input.cardId, input.entries).length > 0;
  const state = replayCardState(input.cardId, input.entries, { now: options.now, scheduler: options.scheduler });
  return { state, legacy: input.legacy, fromLog };
}
