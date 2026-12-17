import type { InkRecognizerAvailability } from '@dude-devtools/savesphere';
import type { PageRecognition } from './processors.js';

/**
 * The Hub's OCR engine seam (32-SS4, Milestone 983; PD-229, PD-230, PD-236). It mirrors the ink seam in `engine.ts`: an engine has a stable `id`, a `version`, the `language`, `available()` and `recognize`, and a
 * registry selects the one to use. Milestone 985 registers Tesseract (`tesseract-engine.ts`: `tesseract.js-core` 7.0.0, the `simd-lstm` build, `tessdata_fast` English, run by the worker
 * pool). `Windows.Media.Ocr` stays a recorded alternative (kind `windows-ocr`): it may be registered, but it is never preferred over Tesseract (PD-229), whatever the registration order, so a Windows Hub and a
 * Docker Hub return the same search results.
 *
 * Contract for an engine:
 *  - `available()` never throws and answers quickly; only `ready` lets the framework run it.
 *  - `recognize` receives the bytes of ONE image (a file original, an attachment or one rendered PDF page) and rejects on failure; "I read nothing" is a resolve with empty text.
 *  - The Hub, not the engine, has already refused vault items; the engine adapter itself runs the PD-236 header and dimension check (10,000 px a side, 40 megapixels, 50 MiB) before decoding, so a hostile image never reaches the decoder.
 *  - An engine never sends bytes anywhere: a cloud adapter is a `CloudRecognitionProvider` (`cloud-slot.ts`), a different thing; the one adapter is the AI broker's (32-SS5, Milestone 1031), and an engine never uses it.
 */

/** What an OCR engine is, for selection. Lower rank wins. */
export const OCR_ENGINE_KINDS = ['tesseract', 'windows-ocr'] as const;
export type OcrEngineKind = (typeof OCR_ENGINE_KINDS)[number];
const KIND_RANK: Readonly<Record<OcrEngineKind, number>> = { tesseract: 0, 'windows-ocr': 1 };

/** The bytes of one image to read. `page` is 1-based for a PDF page and 0 for a single image. */
export interface OcrImageInput {
  bytes: Uint8Array;
  mediaType: string;
  page: number;
  language: string;
}

/**
 * An OCR run that did not produce a result. `code` is a closed word (`too-many-pixels`, `unreadable`, `degraded`, `timeout`, `crashed`, ...) that goes into the failed artifact row and the audit trail, never an image
 * detail. A refusal or a degraded run is a property of the image (`retryable: false`: recorded, not retried); a crashed worker is a property of the process (`retryable: true`: the queue may try again).
 */
export class OcrEngineError extends Error {
  override readonly name = 'OcrEngineError';
  constructor(readonly code: string, readonly retryable: boolean) {
    super(`ocr-failed: ${code}`);
  }
}

export interface OcrEngine {
  readonly id: string;
  readonly kind: OcrEngineKind;
  readonly version: string;
  readonly language: string;
  readonly source: 'hub';
  available(): Promise<InkRecognizerAvailability>;
  /** One fixed sentence Settings shows beside the engine (what it reads, its limits, or why it is not usable right now). Never a path, a stderr line or any content. */
  statusNote?(): string | undefined;
  /** The engine-specific parameters that shape its output (the core, the model); they go into the provenance's parameter hash next to the language and the pipeline version. */
  readonly parameters?: Readonly<Record<string, string | number | boolean>>;
  recognize(input: OcrImageInput, signal: AbortSignal): Promise<PageRecognition>;
}

export interface SelectedOcrEngine {
  engine: OcrEngine;
  /** `id@version`. */
  identity: string;
}

export interface OcrEngineRegistry {
  /** Adds an engine. A second engine with the same `id` replaces the first (a new version). */
  register(engine: OcrEngine): void;
  unregister(id: string): boolean;
  /** Registered engines in registration order (not only the available ones). */
  list(): readonly OcrEngine[];
  /** The best available engine (Tesseract before anything else), or undefined when none is available. Never throws. */
  select(): Promise<SelectedOcrEngine | undefined>;
  /** The identities of every AVAILABLE engine, sorted and joined with commas; empty when none is. It changes exactly when the usable set changes. */
  fingerprint(): Promise<string>;
}

export async function availabilityOf(engine: { available(): Promise<InkRecognizerAvailability> }): Promise<InkRecognizerAvailability> {
  try {
    return await engine.available();
  } catch {
    return 'unavailable';
  }
}

export function createOcrEngineRegistry(initial: readonly OcrEngine[] = []): OcrEngineRegistry {
  const engines: OcrEngine[] = [];
  const registry: OcrEngineRegistry = {
    register(engine) {
      const at = engines.findIndex((e) => e.id === engine.id);
      if (at >= 0) engines[at] = engine;
      else engines.push(engine);
    },
    unregister(id) {
      const at = engines.findIndex((e) => e.id === id);
      if (at < 0) return false;
      engines.splice(at, 1);
      return true;
    },
    list: () => [...engines],
    async select() {
      const ready: Array<{ engine: OcrEngine; order: number }> = [];
      for (const [order, engine] of [...engines].entries()) {
        if ((await availabilityOf(engine)) === 'ready') ready.push({ engine, order });
      }
      ready.sort((a, b) => KIND_RANK[a.engine.kind] - KIND_RANK[b.engine.kind] || a.order - b.order);
      const best = ready[0]?.engine;
      return best === undefined ? undefined : { engine: best, identity: `${best.id}@${best.version}` };
    },
    async fingerprint() {
      const identities: string[] = [];
      for (const engine of [...engines]) {
        if ((await availabilityOf(engine)) === 'ready') identities.push(`${engine.id}@${engine.version}`);
      }
      return identities.sort().join(',');
    },
  };
  for (const engine of initial) registry.register(engine);
  return registry;
}
