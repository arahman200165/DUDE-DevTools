import type { InkRecognizer, InkRecognizerAvailability } from '@dude-devtools/savesphere';

/**
 * The Hub's handwriting-recognition engine seam (32-SS4, Milestone 973, PD-224, PD-229). Milestone 983 grows `apps/hub/src/savesphere/recognition/` into the full recognition framework (processors with
 * stable ids and versions, confidence, provenance on derived artifacts, settings); this file is the part the `ink.recognize` fallback job needs now, with names that framework keeps.
 *
 * An engine is the portable `InkRecognizer` (`@dude-devtools/savesphere`): a stable `id` that goes into the record's `engine` field, a `version`, the `language`, `available()` and
 * `recognize(strokes, signal)`, which resolves with lines of text (and optionally a confidence) or rejects. A Hub engine always says `source: 'hub'`, so the record it produces is honest about where it
 * was made. **No engine is registered in this milestone**: Milestone 984 registers the Windows ink-recognizer helper (`windows-ink`, `InkRecognizerContainer`, one API per process) and Milestone 985
 * registers Tesseract on the strokes rendered to PNG (`tesseract`).
 */

/** What an engine is, for selection. The Windows ink recognizer reads joined handwriting far better than Tesseract on rendered strokes (PD-229), so it is preferred whenever both are available. */
export const INK_ENGINE_KINDS = ['windows-ink', 'tesseract'] as const;
export type InkEngineKind = (typeof INK_ENGINE_KINDS)[number];

/** Lower wins. */
const KIND_RANK: Readonly<Record<InkEngineKind, number>> = { 'windows-ink': 0, tesseract: 1 };

export interface InkRecognitionEngine extends InkRecognizer {
  readonly source: 'hub';
  readonly kind: InkEngineKind;
  /** One fixed sentence Settings shows beside the engine (what it is, or why it is not usable right now). Never a path, a stderr line or any content. */
  statusNote?(): string | undefined;
}

/** An engine that answered `ready`, with the identity the record carries. */
export interface SelectedInkEngine {
  engine: InkRecognitionEngine;
  /** `id@version`, the unit the sweep fingerprints. */
  identity: string;
}

export interface InkEngineRegistry {
  /** Adds an engine. A second engine with the same `id` replaces the first (a new version of the helper). */
  register(engine: InkRecognitionEngine): void;
  /** Removes an engine by id; returns whether there was one. */
  unregister(id: string): boolean;
  /** Registered engines in registration order (not only the available ones). */
  list(): readonly InkRecognitionEngine[];
  /** The engine to use now: the available one that ranks best (the Windows ink recognizer before Tesseract), or undefined when none is available. Never throws. */
  select(): Promise<SelectedInkEngine | undefined>;
  /**
   * The identities (`id@version`) of every AVAILABLE engine, sorted and joined with commas; the empty string when none is. It changes exactly when the usable set of engines changes, which is what the
   * recognition sweep records once per change instead of looping.
   */
  fingerprint(): Promise<string>;
}

async function availabilityOf(engine: InkRecognitionEngine): Promise<InkRecognizerAvailability> {
  try {
    return await engine.available();
  } catch {
    return 'unavailable';
  }
}

export function createInkEngineRegistry(initial: readonly InkRecognitionEngine[] = []): InkEngineRegistry {
  const engines: InkRecognitionEngine[] = [];
  const registry: InkEngineRegistry = {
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
      const ready: Array<{ engine: InkRecognitionEngine; order: number }> = [];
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
