import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import { fakeHubAdmin, settle } from '../../../hub/fake-hub-admin.spec-helper';
import { SaveSphereRecognitionPanel } from './savesphere-recognition-panel';

/**
 * Destructive-Action Contract for "Re-run recognition" in Settings (32-SS4, Milestone 983, PD-229; consequence class database-write). The panel never queues a run on its own: loading, saving a setting and opening
 * the preview change nothing; only "Re-run" with the preview's own single-use token reaches `confirmRecognitionRerun`, once, and Cancel or a lapsed preview drops the token.
 */
const byId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);
const status = {
  engines: [{ id: 'ocr.tesseract', family: 'ocr' as const, label: 'Tesseract', state: 'ready' as const, version: '7.0.0', active: true, reason: 'In use.' }],
  active: { ocr: 'ocr.tesseract', ink: null }, activeReason: { ocr: 'default', ink: 'none' },
  settings: { language: 'en' as const, confidenceThreshold: 0.6, cloudProvider: 'none' as const, cloudMonthlyPageCap: 0 },
  cloud: { provider: 'none' as const, available: false, disclosure: 'Cloud provider: none.', providerLabel: null, pagesThisMonth: 0 }, awaitingItems: 0,
};

async function setup() {
  const admin = Object.assign(fakeHubAdmin(), {
    getRecognitionStatus: vi.fn(async () => status),
    setRecognitionSettings: vi.fn(async (update: object) => ({ ...status.settings, ...update })),
    previewRecognitionRerun: vi.fn(async () => ({ confirmToken: 'single-use', expiresAt: '2099-01-01T00:00:00Z', consequenceClass: ['database-write'], summary: { action: 'savesphere.recognition-rerun' as const, engine: 'ocr.tesseract@7.0.0', items: 1, pages: 1, awaitingItems: 0 } })),
    confirmRecognitionRerun: vi.fn(async () => ({ jobId: 'j', created: true, engine: 'ocr.tesseract@7.0.0' })),
  });
  TestBed.configureTestingModule({ providers: [{ provide: HUB_ADMIN, useValue: admin }] });
  const fixture = TestBed.createComponent(SaveSphereRecognitionPanel);
  await settle(fixture);
  return { fixture, el: fixture.nativeElement as HTMLElement, admin };
}

describe('Re-run recognition confirmation boundary (panel)', () => {
  it('loading the panel, saving a setting and opening the preview never confirm a run', async () => {
    const { fixture, el, admin } = await setup();
    const input = el.querySelector('[data-testid="recognition-threshold"]') as HTMLInputElement;
    input.value = '0.7';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(fixture);
    (byId(el, 'recognition-save') as HTMLButtonElement).click();
    await settle(fixture);
    (byId(el, 'recognition-rerun-start') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.confirmRecognitionRerun).not.toHaveBeenCalled();
  });

  it('confirms exactly once with the preview token, and a second press cannot send it again', async () => {
    const { fixture, el, admin } = await setup();
    (byId(el, 'recognition-rerun-start') as HTMLButtonElement).click();
    await settle(fixture);
    const apply = byId(el, 'recognition-rerun-apply') as HTMLButtonElement;
    apply.click();
    apply.click();
    await settle(fixture);
    expect(admin.confirmRecognitionRerun).toHaveBeenCalledExactlyOnceWith('single-use');
    expect(byId(el, 'recognition-rerun-apply')).toBeNull();
  });

  it('Cancel drops the preview: no confirm, and the next preview is a fresh request', async () => {
    const { fixture, el, admin } = await setup();
    (byId(el, 'recognition-rerun-start') as HTMLButtonElement).click();
    await settle(fixture);
    (byId(el, 'recognition-rerun-cancel') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.confirmRecognitionRerun).not.toHaveBeenCalled();
    (byId(el, 'recognition-rerun-start') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.previewRecognitionRerun).toHaveBeenCalledTimes(2);
  });
});
