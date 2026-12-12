import type { SaveSphereRecognitionSettings } from '@dude-devtools/contracts/hub';
import type { OcrEngine } from './ocr-engine.js';
import { RECOGNITION_PIPELINE_VERSION, clipVersion, processorId, recognitionParamsHash } from './processors.js';
import type { RecognitionProvenance } from './processors.js';

/** The provenance of one OCR run (32-SS4, Milestone 986): the processor id and version, the engine, a hash of the parameters that shaped the output, the source bytes' SHA-256 and the time. */
export function ocrProvenance(engine: OcrEngine, settings: SaveSphereRecognitionSettings, sourceSha256: string, atMs: number): RecognitionProvenance {
  return {
    processor: processorId('ocr', engine.kind), processorVersion: clipVersion(engine.version), engine: engine.id, sourceSha256, at: new Date(atMs).toISOString(),
    paramsHash: recognitionParamsHash({ language: settings.language, threshold: settings.confidenceThreshold, pipeline: RECOGNITION_PIPELINE_VERSION, ...(engine.parameters ?? {}) }),
  };
}
