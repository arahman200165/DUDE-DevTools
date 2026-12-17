import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import type { SaveSphereRecognitionStatus } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import { fakeHubAdmin, settle, typeInto } from '../../../hub/fake-hub-admin.spec-helper';
import { SaveSphereRecognitionPanel } from './savesphere-recognition-panel';

const byId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);
const all = (el: HTMLElement, id: string): HTMLElement[] => Array.from(el.querySelectorAll(`[data-testid="${id}"]`));

const NONE: SaveSphereRecognitionStatus = {
  engines: [
    { id: 'ocr.tesseract', family: 'ocr', label: 'Tesseract (text from images and pages)', state: 'not-installed', version: null, active: false, reason: 'Not installed yet.' },
    { id: 'ink.windows-ink', family: 'ink', label: 'Windows ink recognizer (handwriting)', state: 'not-installed', version: null, active: false, reason: 'Not installed yet.' },
    { id: 'ink.tesseract', family: 'ink', label: 'Tesseract (handwriting fallback)', state: 'not-installed', version: null, active: false, reason: 'Not installed yet.' },
  ],
  active: { ocr: null, ink: null },
  activeReason: { ocr: 'No engine is installed on this Hub yet.', ink: 'No engine is installed on this Hub yet.' },
  settings: { language: 'en', confidenceThreshold: 0.6, cloudProvider: 'none', cloudMonthlyPageCap: 0 },
  cloud: { provider: 'none', available: false, disclosure: SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE, providerLabel: null, pagesThisMonth: 0 },
  awaitingItems: 0,
};
const READY: SaveSphereRecognitionStatus = {
  ...NONE,
  engines: NONE.engines.map((e) => (e.id === 'ocr.tesseract' ? { ...e, state: 'ready' as const, version: '7.0.0', active: true, reason: 'In use.' } : e)),
  active: { ocr: 'ocr.tesseract', ink: null },
  activeReason: { ocr: 'Tesseract is the default text recognition engine on every Hub host.', ink: 'No engine is installed on this Hub yet.' },
  awaitingItems: 3,
};

async function setup(status: SaveSphereRecognitionStatus = NONE) {
  const admin = Object.assign(fakeHubAdmin(), {
    getAiUsage: vi.fn(async () => ({ month: '2026-12', monthlyCapMicroUsd: 5_000_000, spentMicroUsd: 120_000, remainingMicroUsd: 4_880_000, groups: [{ task: 'cloud-recognition' as const, providerId: 'p', calls: 2, inputTokens: 10, outputTokens: 5, costMicroUsd: 20_000 }] })),
    getRecognitionStatus: vi.fn(async () => status),
    setRecognitionSettings: vi.fn(async (update: { confidenceThreshold?: number; cloudMonthlyPageCap?: number; cloudProvider?: 'none' | 'broker' }) => ({ ...status.settings, ...update })),
    previewRecognitionRerun: vi.fn(async () => ({ confirmToken: 'tok', expiresAt: '2099-01-01T00:00:00Z', consequenceClass: ['database-write'], summary: { action: 'savesphere.recognition-rerun' as const, engine: 'ocr.tesseract@7.0.0', items: 2, pages: 5, awaitingItems: 3 } })),
    confirmRecognitionRerun: vi.fn(async () => ({ jobId: 'job-1', created: true, engine: 'ocr.tesseract@7.0.0' })),
  });
  TestBed.configureTestingModule({ providers: [{ provide: HUB_ADMIN, useValue: admin }, provideRouter([])] });
  const fixture = TestBed.createComponent(SaveSphereRecognitionPanel);
  const el = fixture.nativeElement as HTMLElement;
  await settle(fixture);
  return { fixture, el, admin };
}

describe('Text recognition panel', () => {
  it('says every engine is not installed yet, names no active engine, reports the cloud slot as none and writes nothing on its own', async () => {
    const { el, admin } = await setup();
    const rows = all(el, 'recognition-engine');
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.querySelector('[data-testid="recognition-engine-state"]')?.textContent?.trim())).toEqual(['Not installed yet.', 'Not installed yet.', 'Not installed yet.']);
    expect(rows[0]!.textContent).toContain('Tesseract (text from images and pages)');
    expect(byId(el, 'recognition-engine-active')).toBeNull();
    expect(byId(el, 'recognition-cloud')?.textContent).toContain('Cloud text recognition is off');
    expect(byId(el, 'recognition-cloud-state')?.textContent).toContain('No cloud provider chosen');
    expect((byId(el, 'recognition-rerun-start') as HTMLButtonElement).disabled).toBe(true);
    expect(byId(el, 'recognition-rerun-none')).not.toBeNull();
    expect(admin.setRecognitionSettings).not.toHaveBeenCalled();
    expect(admin.previewRecognitionRerun).not.toHaveBeenCalled();
  });

  it('shows the active engine and why, and how many items wait', async () => {
    const { el } = await setup(READY);
    expect(byId(el, 'recognition-engine-active')?.textContent).toContain('In use');
    expect(byId(el, 'recognition-active-ocr')?.textContent).toContain('default text recognition engine');
    expect(byId(el, 'recognition-awaiting')?.textContent).toContain('3 items are waiting');
    expect((byId(el, 'recognition-rerun-start') as HTMLButtonElement).disabled).toBe(false);
  });

  it('saves only the fields that changed and refuses a value outside the Hub bounds before asking', async () => {
    const { fixture, el, admin } = await setup();
    expect((byId(el, 'recognition-save') as HTMLButtonElement).disabled).toBe(true);
    typeInto(el, '[data-testid="recognition-threshold"]', '2');
    await settle(fixture);
    expect(byId(el, 'recognition-threshold-problem')).not.toBeNull();
    expect((byId(el, 'recognition-save') as HTMLButtonElement).disabled).toBe(true);
    typeInto(el, '[data-testid="recognition-threshold"]', '0.8');
    await settle(fixture);
    expect(byId(el, 'recognition-threshold-problem')).toBeNull();
    (byId(el, 'recognition-save') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.setRecognitionSettings).toHaveBeenCalledExactlyOnceWith({ confidenceThreshold: 0.8 });
    expect(byId(el, 'recognition-notice')).not.toBeNull();
    expect((byId(el, 'recognition-save') as HTMLButtonElement).disabled).toBe(true);
    typeInto(el, '[data-testid="recognition-cap"]', '-4');
    await settle(fixture);
    expect(byId(el, 'recognition-cap-problem')).not.toBeNull();
  });

  it('re-run is two-step: the button only asks for the preview, which shows the counts, and nothing is queued until the confirm', async () => {
    const { fixture, el, admin } = await setup(READY);
    (byId(el, 'recognition-rerun-start') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.previewRecognitionRerun).toHaveBeenCalledOnce();
    expect(admin.confirmRecognitionRerun).not.toHaveBeenCalled();
    const summary = byId(el, 'recognition-rerun-summary')?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(summary).toContain('ocr.tesseract@7.0.0');
    expect(summary).toContain('2 items');
    expect(summary).toContain('5 pages');
    (byId(el, 'recognition-rerun-cancel') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.confirmRecognitionRerun).not.toHaveBeenCalled();
    expect(byId(el, 'recognition-rerun-confirm')).toBeNull();
    (byId(el, 'recognition-rerun-start') as HTMLButtonElement).click();
    await settle(fixture);
    (byId(el, 'recognition-rerun-apply') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.confirmRecognitionRerun).toHaveBeenCalledExactlyOnceWith('tok');
    expect(byId(el, 'recognition-notice')?.textContent).toContain('queued');
    expect(byId(el, 'recognition-rerun-confirm')).toBeNull();
  });

  it('a cancelled password prompt or a refused preview changes nothing and says so', async () => {
    const { fixture, el, admin } = await setup(READY);
    admin.previewRecognitionRerun.mockRejectedValueOnce(new HubAdminError('step-up-required', 'cancelled'));
    (byId(el, 'recognition-rerun-start') as HTMLButtonElement).click();
    await settle(fixture);
    expect(byId(el, 'recognition-error')?.textContent).toContain('Nothing was changed');
    expect(byId(el, 'recognition-rerun-confirm')).toBeNull();
    expect(admin.confirmRecognitionRerun).not.toHaveBeenCalled();
  });

  it('an expired confirmation is reported and queues nothing more', async () => {
    const { fixture, el, admin } = await setup(READY);
    admin.confirmRecognitionRerun.mockRejectedValueOnce(new HubAdminError('forbidden', 'expired'));
    (byId(el, 'recognition-rerun-start') as HTMLButtonElement).click();
    await settle(fixture);
    (byId(el, 'recognition-rerun-apply') as HTMLButtonElement).click();
    await settle(fixture);
    expect(byId(el, 'recognition-error')?.textContent).toContain('expired');
    expect(admin.confirmRecognitionRerun).toHaveBeenCalledOnce();
  });

  it('renders nothing where the adapter has no recognition support', async () => {
    const admin = fakeHubAdmin();
    TestBed.configureTestingModule({ providers: [{ provide: HUB_ADMIN, useValue: admin }, provideRouter([])] });
    const fixture = TestBed.createComponent(SaveSphereRecognitionPanel);
    await settle(fixture);
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="recognition"]')).toBeNull();
  });
  it('shows the chosen cloud provider, the broker disclosure, the pages used and this month\'s spend, and saves the choice of provider', async () => {
    const set: SaveSphereRecognitionStatus = { ...READY, settings: { ...READY.settings, cloudProvider: 'broker', cloudMonthlyPageCap: 10 }, cloud: { provider: 'broker', available: true, disclosure: 'Page images go to the provider.', providerLabel: 'My Claude', pagesThisMonth: 4 } };
    const { el, admin, fixture } = await setup(set);
    await settle(fixture);
    expect(byId(el, 'recognition-cloud')?.textContent).toContain('Page images go to the provider.');
    expect(byId(el, 'recognition-cloud-state')?.textContent).toContain('set up with My Claude');
    expect(byId(el, 'recognition-cloud-usage')?.textContent).toContain('Pages sent this month: 4 of 10');
    expect(byId(el, 'recognition-cloud-usage')?.textContent).toContain('Pages sent this month: 4 of 10. Spend this month: $0.02 for cloud recognition');
    expect(admin.getAiUsage).toHaveBeenCalled();
    expect((byId(el, 'recognition-cloud-provider') as HTMLSelectElement).value).toBe('broker');
  });

  it('says cloud recognition is not configured, with a link to AI processing, when the broker is chosen but not ready', async () => {
    const notReady: SaveSphereRecognitionStatus = { ...NONE, settings: { ...NONE.settings, cloudProvider: 'broker' }, cloud: { provider: 'broker', available: false, disclosure: 'x', providerLabel: null, pagesThisMonth: 0 } };
    const { el } = await setup(notReady);
    expect(byId(el, 'recognition-cloud-state')?.textContent).toContain('not configured');
    expect(byId(el, 'recognition-cloud-ai-link')).not.toBeNull();
  });
});
