/**
 * The closed code sets of the Anki reader (32-SS5, Milestone 1019, PD-250). Two sets, both fixed at Milestone 1019:
 *
 * - `APKG_REFUSED_REASONS`: why a whole package is refused. The 29 reasons the Milestone 1005 hostile corpus exercises (68 cases, 53 refused),
 *   unchanged. Nothing else is ever thrown by the reader as a refusal.
 * - `APKG_WARNING_CODES`: what the report may say about a package that was imported. The 13 codes of the PD-250 amendment.
 *
 * A code outside a set cannot be produced: `ApkgRefused` and `ReportBuilder` reject it with a programming error at the call site, and the spec
 * proves every code has a message.
 */
export const APKG_REFUSED_REASONS = [
  'too-large-compressed',
  'malformed-zip',
  'zip-unsupported',
  'zip-encrypted',
  'zip-symlink',
  'too-many-entries',
  'declared-too-large',
  'unsafe-path',
  'duplicate-path',
  'entry-too-large',
  'too-large',
  'ratio',
  'too-deep',
  'meta-invalid',
  'package-too-new',
  'no-collection',
  'media-map-invalid',
  'too-many-media',
  'sqlite-malformed',
  'sqlite-too-large',
  'sqlite-hostile-schema',
  'sqlite-not-anki',
  'schema-too-new',
  'schema-unsupported',
  'too-many-notes',
  'too-many-cards',
  'too-many-reviews',
  'timeout',
  'aborted',
] as const;
export type ApkgRefusedReason = (typeof APKG_REFUSED_REASONS)[number];

export const APKG_WARNING_CODES = [
  'note-type-other',
  'note-without-cards',
  'orphan-card',
  'revlog-manual-skipped',
  'revlog-orphan',
  'media-unreferenced',
  'media-missing',
  'media-renamed',
  'media-bad-hash',
  'field-too-large',
  'field-too-complex',
  'unknown-entry',
  'media-map-key-ignored',
] as const;
export type ApkgWarningCode = (typeof APKG_WARNING_CODES)[number];

export const APKG_REFUSED_MESSAGES: Readonly<Record<ApkgRefusedReason, string>> = {
  'too-large-compressed': 'The package is larger than the import limit.',
  'malformed-zip': 'The package is damaged or is not a ZIP file.',
  'zip-unsupported': 'The package uses a ZIP feature the import does not support.',
  'zip-encrypted': 'The package is encrypted.',
  'zip-symlink': 'The package contains a symbolic link.',
  'too-many-entries': 'The package holds more files than the import limit.',
  'declared-too-large': 'The package declares more content than the import limit.',
  'unsafe-path': 'The package holds a file with an unsafe path.',
  'duplicate-path': 'The package holds the same path twice.',
  'entry-too-large': 'A file in the package is larger than the import limit.',
  'too-large': 'The package expands to more than the import limit.',
  ratio: 'The package compresses suspiciously well and was refused.',
  'too-deep': 'The package nests folders deeper than the import limit.',
  'meta-invalid': 'The package metadata is not valid.',
  'package-too-new': 'The package was made by a newer Anki than this import understands.',
  'no-collection': 'The package holds no collection.',
  'media-map-invalid': 'The package media list is not valid.',
  'too-many-media': 'The package holds more media files than the import limit.',
  'sqlite-malformed': 'The collection database is damaged.',
  'sqlite-too-large': 'The collection database is larger than the import limit.',
  'sqlite-hostile-schema': 'The collection database has an unexpected structure and was refused.',
  'sqlite-not-anki': 'The collection database is not an Anki collection.',
  'schema-too-new': 'The collection uses a newer Anki schema than this import understands.',
  'schema-unsupported': 'The collection uses an Anki schema this import does not support.',
  'too-many-notes': 'The package holds more notes than the import limit.',
  'too-many-cards': 'The package holds more cards than the import limit.',
  'too-many-reviews': 'The package holds more review history than the import limit.',
  timeout: 'The import took too long and was stopped.',
  aborted: 'The import was cancelled.',
};

export const APKG_WARNING_MESSAGES: Readonly<Record<ApkgWarningCode, string>> = {
  'note-type-other': 'A note type that is not Basic, Basic (and reversed card) or Cloze was imported as a basic card.',
  'note-without-cards': 'A note had no cards and was skipped.',
  'orphan-card': 'A card whose note is missing was skipped.',
  'revlog-manual-skipped': 'A manual or rescheduled review row was not imported.',
  'revlog-orphan': 'A review row for a card that is not in the package was not imported.',
  'media-unreferenced': 'A media file that no note uses was not imported.',
  'media-missing': 'A media file listed by the package was not in it.',
  'media-renamed': 'A media file name was cleaned for safety.',
  'media-bad-hash': 'A media file did not match its checksum and was not imported.',
  'field-too-large': 'A note was larger than the import limit and was skipped.',
  'field-too-complex': 'A field was too complex to convert safely and was imported empty.',
  'unknown-entry': 'The package held a file the import does not use.',
  'media-map-key-ignored': 'A media list key that is not a file number was ignored.',
};

/** The only refusals for which "re-export with Support older Anki versions" is offered (PD-250). */
export const APKG_REEXPORT_HINT_REASONS: readonly ApkgRefusedReason[] = ['package-too-new', 'schema-too-new', 'schema-unsupported'];

export const isRefusedReason = (value: unknown): value is ApkgRefusedReason => typeof value === 'string' && (APKG_REFUSED_REASONS as readonly string[]).includes(value);
export const isWarningCode = (value: unknown): value is ApkgWarningCode => typeof value === 'string' && (APKG_WARNING_CODES as readonly string[]).includes(value);

/** A whole package was refused. `reason` is one of the closed set; the message never contains package content. */
export class ApkgRefused extends Error {
  readonly reason: ApkgRefusedReason;
  /** True when the owner should be offered "re-export with Support older Anki versions". */
  readonly offerLegacyExport: boolean;

  constructor(reason: ApkgRefusedReason) {
    super(APKG_REFUSED_MESSAGES[reason] ?? 'The package was refused.');
    this.name = 'ApkgRefused';
    this.reason = isRefusedReason(reason) ? reason : 'malformed-zip';
    this.offerLegacyExport = APKG_REEXPORT_HINT_REASONS.includes(this.reason);
  }
}

export interface ApkgWarning {
  code: ApkgWarningCode;
  /** Every occurrence. */
  count: number;
  /** Up to `MAX_WARNING_EXAMPLES` identifiers (a note, card or media number, a guid); never field content. */
  examples: string[];
}

export const MAX_WARNING_EXAMPLES = 20;

/** What the report holds of Anki's own schedule for a card; never used for scheduling (FSRS state comes from the replayed log). */
export interface ApkgLegacyBlock {
  state: 'new' | 'learning' | 'review' | 'relearning';
  /** Anki's interval in days (0 when it has none). */
  ivl: number;
  /** Anki's ease factor in permille (0 when it has none). */
  ease: number;
  /** Anki's due date as ISO 8601 UTC, or null. */
  due: string | null;
  suspended: boolean;
  buried: boolean;
  reps: number;
  lapses: number;
}

export interface ApkgReportCounts {
  notes: number;
  cards: number;
  reviews: number;
  media: number;
  decks: number;
  noteTypes: number;
}

export interface ApkgReport {
  format: 'legacy-1' | 'legacy-2' | 'latest';
  schema: number;
  counts: ApkgReportCounts;
  warnings: ApkgWarning[];
  /** Anki's own schedule per imported card, for the report only. The Hub caps how many it shows. */
  legacy: { cardId: string; legacy: ApkgLegacyBlock }[];
}

/** Collects warnings under the closed set. `add` ignores nothing: a code outside the set is a programming error and throws a `TypeError`. */
export class ReportBuilder {
  private readonly byCode = new Map<ApkgWarningCode, ApkgWarning>();

  add(code: ApkgWarningCode, example?: string | number, count = 1): void {
    if (!isWarningCode(code)) throw new TypeError(`Unknown warning code: ${String(code).slice(0, 40)}`);
    let held = this.byCode.get(code);
    if (!held) { held = { code, count: 0, examples: [] }; this.byCode.set(code, held); }
    held.count += count;
    if (example !== undefined && held.examples.length < MAX_WARNING_EXAMPLES) {
      const text = String(example).replace(/[^\w.:+\-/=]/g, '_').slice(0, 64);
      if (text !== '' && !held.examples.includes(text)) held.examples.push(text);
    }
  }

  count(code: ApkgWarningCode): number { return this.byCode.get(code)?.count ?? 0; }

  /** Warnings in the order of `APKG_WARNING_CODES`. */
  warnings(): ApkgWarning[] {
    return APKG_WARNING_CODES.filter((c) => this.byCode.has(c)).map((c) => { const w = this.byCode.get(c)!; return { code: w.code, count: w.count, examples: [...w.examples] }; });
  }
}
