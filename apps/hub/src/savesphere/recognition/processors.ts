import { createHash } from 'node:crypto';

/**
 * The recognition framework's vocabulary (32-SS4, Milestone 983; PD-229, PD-230). Pure: no database, no engine, no I/O.
 *
 * - **Processors.** A processor is one way of turning pixels or strokes into text, identified by a STABLE id (`ocr.tesseract`, `ink.windows-ink`, `ink.tesseract`) and a version. The id is what a derived
 *   artifact's `processor` column holds (`derived_artifacts`, 32-SS3), so renaming one would orphan every artifact it made. The version is the engine's own (`7.0.0` for the Tesseract core), so a new
 *   engine build is a new identity (`ocr.tesseract@7.0.0`) and, because the artifact identity includes it, never silently overwrites the old text: replacing it is the owner's "Re-run recognition".
 * - **Confidence.** An engine reports 0 to 1 per page and, when it can, per region (word, line, block) with a box in page fractions. A page below the owner's threshold is "low confidence"
 *   (`pageState`); a page with no text is "empty". Region boxes are kept in the engine's result for the page and region jump of Milestone 988; this milestone stores the page figure.
 * - **Provenance.** The facts that make a result reproducible and honest: the processor and its version, the engine, a hash of the parameters that shaped the output, the SHA-256 of the exact source
 *   bytes and the time. They follow the 32-SS3 derived-artifact identity (item, source SHA-256, processor, version).
 */

/** The processors the Hub knows by name. An engine registered under any other family-and-engine pair is still accepted (its id is derived), but these are the ones the settings screen lists. */
export const KNOWN_PROCESSORS = [
  { id: 'ocr.tesseract', family: 'ocr', engine: 'tesseract', label: 'Tesseract (default): images, scans and pages', milestone: 985 },
  { id: 'ink.windows-ink', family: 'ink', engine: 'windows-ink', label: 'Windows ink recognizer (handwriting)', milestone: 984 },
  { id: 'ink.tesseract', family: 'ink', engine: 'tesseract', label: 'Tesseract on rendered strokes (handwriting fallback)', milestone: 985 },
] as const;
export type KnownProcessor = (typeof KNOWN_PROCESSORS)[number];
export type RecognitionFamily = KnownProcessor['family'];

/** The id of the processor that runs `engine` for `family`. Stable: `<family>.<engine kind>`. */
export const processorId = (family: RecognitionFamily, engineKind: string): string => `${family}.${engineKind}`;

/** The first sentence of the reason an engine is the active one. Tesseract is the default OCR engine on every host, Windows included (PD-229). */
export const ACTIVE_OCR_REASON = 'Tesseract is the default text recognition engine on every Hub host, so a Windows Hub and a Docker Hub find the same text.';
export const ACTIVE_INK_REASON_WINDOWS = 'The Windows ink recognizer reads joined handwriting better than Tesseract on rendered strokes, so it is preferred where it is installed.';
export const ACTIVE_INK_REASON_FALLBACK = 'Tesseract on rendered strokes is the handwriting fallback where the Windows ink recognizer is not available.';
export const NO_ENGINE_REASON = 'No engine is installed on this Hub yet.';

// ---- confidence ------------------------------------------------------------------------------------------------------------------------------------------------------

/** A region of a page as an engine reports it. `box` is in fractions of the page (0 to 1) so it survives any rendering resolution. */
export interface RegionConfidence {
  kind: 'block' | 'line' | 'word';
  box: { x: number; y: number; w: number; h: number };
  /** 0 to 1. */
  confidence: number;
}

/** What an OCR engine returns for one page or image. `page` is 1-based for a PDF page and 0 for a single image (the `recognition_pages` convention). */
export interface PageRecognition {
  page: number;
  text: string;
  /** 0 to 1; null when the engine does not report one. */
  confidence: number | null;
  regions: RegionConfidence[];
  /** The page was rendered under the 300 DPI cap (PD-230). */
  reducedResolution?: boolean;
}

/** The states of `recognition_pages.state` that a successful engine run can produce. */
export type PageState = 'recognized' | 'low-confidence' | 'empty';

export const MAX_REGIONS_PER_PAGE = 5_000;
export const MAX_PAGE_TEXT_CHARS = 2 * 1024 * 1024;

/** A finite number clamped to 0 to 1; null for anything else. */
export const clampConfidence = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null);

/** Tesseract and the Windows engines report 0 to 100; a value above 1 is read as a percentage. */
export const normalizeConfidence = (value: unknown): number | null => {
  const clamped = typeof value === 'number' && Number.isFinite(value) ? (value > 1 ? value / 100 : value) : null;
  return clamped === null ? null : clampConfidence(clamped);
};

const fraction = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null);

/** Bounds what an engine returned before anything stores it: text cleaned and capped, confidence clamped, regions validated and capped. An engine can neither bloat nor poison a result. */
export function sanitizePageRecognition(raw: PageRecognition): PageRecognition {
  const text = String(raw.text ?? '').normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').slice(0, MAX_PAGE_TEXT_CHARS);
  const regions: RegionConfidence[] = [];
  for (const region of Array.isArray(raw.regions) ? raw.regions : []) {
    if (regions.length >= MAX_REGIONS_PER_PAGE) break;
    const confidence = clampConfidence(region?.confidence);
    const x = fraction(region?.box?.x);
    const y = fraction(region?.box?.y);
    const w = fraction(region?.box?.w);
    const h = fraction(region?.box?.h);
    if (confidence === null || x === null || y === null || w === null || h === null) continue;
    if (region.kind !== 'block' && region.kind !== 'line' && region.kind !== 'word') continue;
    regions.push({ kind: region.kind, box: { x, y, w, h }, confidence });
  }
  const page = Number.isInteger(raw.page) && raw.page >= 0 ? raw.page : 0;
  return { page, text, confidence: clampConfidence(raw.confidence), regions, ...(raw.reducedResolution === true ? { reducedResolution: true } : {}) };
}

/** Fewer than 3 non-space characters is "nothing recognized" (the same bar as PD-198's text-layer test); below the threshold is "low confidence". A page whose engine gave no figure is trusted. */
export function pageState(page: Pick<PageRecognition, 'text' | 'confidence'>, threshold: number): PageState {
  if (page.text.replace(/\s+/g, '').length < 3) return 'empty';
  return page.confidence !== null && page.confidence < threshold ? 'low-confidence' : 'recognized';
}

/** The mean of the figures that exist, or null when none does. */
export function meanConfidence(values: ReadonlyArray<number | null>): number | null {
  const present = values.filter((v): v is number => v !== null);
  return present.length === 0 ? null : present.reduce((sum, v) => sum + v, 0) / present.length;
}

// ---- provenance ------------------------------------------------------------------------------------------------------------------------------------------------------

/** What every recognition result records about how it was made. */
export interface RecognitionProvenance {
  /** The stable processor id (`derived_artifacts.processor`). */
  processor: string;
  /** The engine's version (`derived_artifacts.processor_version`, at most 32 characters). */
  processorVersion: string;
  /** The engine's own id (`recognition_pages.engine`). */
  engine: string;
  /** A hash of the parameters that shaped the output (`recognitionParamsHash`); a change is visible, and is not part of the identity. */
  paramsHash: string;
  /** SHA-256 of the exact input bytes (the file's blob, or the page's rendered image). */
  sourceSha256: string;
  /** ISO-8601 UTC. */
  at: string;
}

/** The parameters of a run that change what comes out. Sorted-key JSON, so the order a caller names them in never changes the hash. */
export interface RecognitionParams {
  language: string;
  threshold: number;
  /** The framework's own pipeline version (preprocessing, page rendering); bump it when the way pixels reach an engine changes. */
  pipeline: string;
  [more: string]: string | number | boolean;
}

export const RECOGNITION_PIPELINE_VERSION = '1';

export function recognitionParamsHash(params: RecognitionParams): string {
  const sorted = Object.keys(params).sort().map((key) => [key, params[key]] as const);
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 16);
}

/** The 32-character ceiling of `derived_artifacts.processor_version`. */
export const clipVersion = (version: string): string => (version.length <= 32 ? version : version.slice(0, 32));

/** `id@version`, the unit the engine fingerprint and the re-run preview compare. */
export const processorIdentity = (processor: string, version: string): string => `${processor}@${clipVersion(version)}`;
