import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PRODUCTION_WORKER_JOB_HANDLERS } from '../../workers/worker-job-handlers.js';
import { OCR_WORKER_KIND } from './ocr-worker.js';
import { TESSERACT_CORE_VARIANT, TESSERACT_CORE_VERSION, TESSERACT_MODEL_SHA256 } from './tesseract-assets.js';

const hubRoot = path.resolve(import.meta.dirname, '..', '..', '..');
const repoRoot = path.resolve(hubRoot, '..', '..');

describe('the Tesseract assets (Milestone 985, PD-229)', () => {
  it('embeds the tessdata_fast English model: 4.1 MB, the upstream bytes', () => {
    const file = path.join(hubRoot, 'assets', 'tessdata', 'eng.traineddata');
    expect(statSync(file).size).toBe(4_113_088);
    expect(createHash('sha256').update(readFileSync(file)).digest('hex')).toBe(TESSERACT_MODEL_SHA256);
  });

  it('pins tesseract.js-core to exactly 7.0.0 in the Hub, installs that version, and uses the simd-lstm build only', () => {
    const manifest = JSON.parse(readFileSync(path.join(hubRoot, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(manifest.dependencies['tesseract.js-core']).toBe('7.0.0');
    expect(manifest.dependencies['tesseract.js']).toBeUndefined();
    const installed = JSON.parse(readFileSync(path.join(repoRoot, 'node_modules', 'tesseract.js-core', 'package.json'), 'utf8')) as { version: string; license?: string };
    expect(installed.version).toBe(TESSERACT_CORE_VERSION);
    expect(TESSERACT_CORE_VARIANT).toBe('simd-lstm');
    const source = readFileSync(path.join(import.meta.dirname, 'tesseract-assets.ts'), 'utf8');
    expect(source).toContain("tesseract.js-core/tesseract-core-simd-lstm.wasm.js'");
    expect(source).not.toMatch(/require\('tesseract\.js-core\/[^']*relaxedsimd/);
  });

  it('registers the OCR worker kind in the production worker table, so the pool runs it like every other worker', () => {
    expect(OCR_WORKER_KIND).toBe('ocr.recognize-images');
    expect(typeof PRODUCTION_WORKER_JOB_HANDLERS[OCR_WORKER_KIND]).toBe('function');
  });
});
