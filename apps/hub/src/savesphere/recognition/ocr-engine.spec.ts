import { describe, expect, it } from 'vitest';
import type { InkRecognizerAvailability } from '@dude-devtools/savesphere';
import { createOcrEngineRegistry } from './ocr-engine.js';
import { fakeOcrEngine } from './recognition-fixture.js';

describe('the OCR engine registry (Milestone 983 seam)', () => {
  it('has no engine by default: nothing is selected and the fingerprint is empty', async () => {
    const registry = createOcrEngineRegistry();
    expect(registry.list()).toEqual([]);
    expect(await registry.select()).toBeUndefined();
    expect(await registry.fingerprint()).toBe('');
  });

  it('prefers Tesseract on every host: Windows OCR is a recorded alternative, never preferred, whatever the registration order (PD-229)', async () => {
    const tesseract = fakeOcrEngine({ id: 'tesseract', kind: 'tesseract', version: '7.0.0' });
    const windows = fakeOcrEngine({ id: 'windows-ocr', kind: 'windows-ocr', version: '10.0' });
    expect((await createOcrEngineRegistry([windows, tesseract]).select())?.engine.id).toBe('tesseract');
    expect((await createOcrEngineRegistry([tesseract, windows]).select())?.engine.id).toBe('tesseract');
  });

  it('falls back to the alternative only when Tesseract is not ready, or its availability check throws', async () => {
    const windows = fakeOcrEngine({ id: 'windows-ocr', kind: 'windows-ocr' });
    const broken = fakeOcrEngine({ id: 'tesseract', kind: 'tesseract', available: async () => { throw new Error('wasm missing'); } });
    const unavailable = fakeOcrEngine({ id: 'tesseract', kind: 'tesseract', availability: 'unavailable' });
    expect((await createOcrEngineRegistry([broken, windows]).select())?.engine.id).toBe('windows-ocr');
    expect((await createOcrEngineRegistry([unavailable, windows]).select())?.engine.id).toBe('windows-ocr');
    expect(await createOcrEngineRegistry([unavailable]).select()).toBeUndefined();
  });

  it('fingerprints exactly the available engines and replaces an engine registered again under the same id', async () => {
    let ready: InkRecognizerAvailability = 'ready';
    const registry = createOcrEngineRegistry([fakeOcrEngine({ id: 'tesseract', version: '7.0.0' }), fakeOcrEngine({ id: 'windows-ocr', kind: 'windows-ocr', version: '10', available: async () => ready })]);
    expect(await registry.fingerprint()).toBe('tesseract@7.0.0,windows-ocr@10');
    ready = 'unavailable';
    expect(await registry.fingerprint()).toBe('tesseract@7.0.0');
    registry.register(fakeOcrEngine({ id: 'tesseract', version: '7.1.0' }));
    expect(registry.list()).toHaveLength(2);
    expect(await registry.fingerprint()).toBe('tesseract@7.1.0');
    expect(registry.unregister('tesseract')).toBe(true);
    expect(registry.unregister('tesseract')).toBe(false);
  });

  it('keeps the provenance a result needs: a stable id, a version and the Hub as the source', async () => {
    expect(await createOcrEngineRegistry([fakeOcrEngine({ id: 'tesseract', version: '7.0.0' })]).select()).toMatchObject({ identity: 'tesseract@7.0.0', engine: { id: 'tesseract', version: '7.0.0', language: 'en', source: 'hub' } });
  });
});
