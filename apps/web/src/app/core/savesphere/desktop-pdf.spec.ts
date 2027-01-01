import { describe, expect, it, vi } from 'vitest';
import { createDesktopPdf, UNSENT_ANNOTATIONS_MESSAGE } from './desktop-pdf';

const layer = { itemId: 'n1', attachmentId: 'a1', docId: `pdf-annotations:a1:${'a'.repeat(64)}`, sourceSha256: 'a'.repeat(64), created: false };

function setup(options: { outstanding?: number; owner?: boolean } = {}) {
  const bridge = {
    ensureAnnotationLayer: vi.fn(async () => ({ ok: true, result: layer })),
    syncNow: vi.fn(async () => ({ ok: true, result: {} })),
    getSaveStates: vi.fn(async () => ({ ok: true, result: [{ itemId: 'n1', state: 'saved-to-hub', outstanding: options.outstanding ?? 0 }] })),
  };
  const owner = { call: vi.fn(async () => ({ ok: true, result: { state: 'done', itemId: 'copy' } })) };
  const pdf = createDesktopPdf({ bridge: () => bridge as never, owner: () => (options.owner === false ? undefined : (owner as never)) });
  return { pdf, bridge, owner };
}

describe('desktop PDF annotation and annotated copy (Milestone 1104)', () => {
  it('answers the layer from the replica bridge, and keeps the sentence of a refusal where the annotation bar shows it', async () => {
    const { pdf, bridge } = setup();
    await expect(pdf.ensureAnnotationLayer('n1', 'a1')).resolves.toEqual(layer);
    bridge.ensureAnnotationLayer.mockResolvedValueOnce({ ok: false, error: { code: 'unavailable', message: 'Connect once.' } } as never);
    await expect(pdf.ensureAnnotationLayer('n1', 'a1')).rejects.toMatchObject({ kind: 'unreachable', message: 'Connect once.' });
  });

  it('sends this device\'s changes before asking for the copy, then fetches the new item', async () => {
    const { pdf, bridge, owner } = setup();
    await pdf.exportAnnotatedPdf('n1', 'a1', { flatten: true });
    expect(owner.call).toHaveBeenCalledWith('pdfExport.start', { itemId: 'n1', attachmentId: 'a1', flatten: true });
    expect(bridge.syncNow).toHaveBeenCalledTimes(2);
  });

  it('asks for no copy while a change is unsent, and needs the owner bridge', async () => {
    const unsent = setup({ outstanding: 1 });
    await expect(unsent.pdf.exportAnnotatedPdf('n1', 'a1')).rejects.toMatchObject({ message: UNSENT_ANNOTATIONS_MESSAGE });
    expect(unsent.owner.call).not.toHaveBeenCalled();
    await expect(setup({ owner: false }).pdf.getPdfExport('n1', 'a1', 'j1')).rejects.toMatchObject({ reason: 'needs-hub' });
  });
});
