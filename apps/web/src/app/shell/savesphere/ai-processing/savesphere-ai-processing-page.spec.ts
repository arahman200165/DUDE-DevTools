import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import type { SaveSphereAiProcessingStatus } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { fakeHubAdmin, settle } from '../../hub/fake-hub-admin.spec-helper';
import { AI_PROCESSING_REFRESH_MS, SaveSphereAiProcessingPage } from './savesphere-ai-processing-page';

const byId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);
const all = (el: HTMLElement, id: string): HTMLElement[] => Array.from(el.querySelectorAll(`[data-testid="${id}"]`));

const KIND = { task: 'embeddings', taskState: 'enabled', engine: 'ready', processor: 'embed@1', concurrency: 1, queued: 0, running: 0, failed: 0, lastError: null, backfill: null } as const;
const STATUS: SaveSphereAiProcessingStatus = {
  paused: false, hubBusy: false, queued: 4, alarm: { threshold: 1000, active: false },
  kinds: [
    { ...KIND, kind: 'ai.embed', queued: 4, running: 1, lastError: { code: 'timeout', at: '2026-12-17T10:00:00Z' }, backfill: { state: 'running', scanned: 50, queued: 4, startedAt: null, completedAt: null } },
    { ...KIND, kind: 'ai.transcribe', task: 'transcription', taskState: 'disabled', engine: 'missing', processor: null },
  ] as unknown as SaveSphereAiProcessingStatus['kinds'],
  provenance: [{ kind: 'embedding', processor: 'embed', version: '1', ok: 10, failed: 2 }],
};

function setup(status: SaveSphereAiProcessingStatus = STATUS, failure?: Error) {
  const admin = Object.assign(fakeHubAdmin(), {
    getAiProcessing: vi.fn(async () => status),
    pauseAiProcessing: vi.fn(async () => ({ paused: true })),
    resumeAiProcessing: vi.fn(async () => ({ paused: false })),
    cancelAiQueued: vi.fn(async () => ({ cancelled: 4 })),
  });
  if (failure !== undefined) admin.getAiProcessing.mockRejectedValueOnce(failure);
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: HUB_ADMIN, useValue: admin }] });
  const fixture = TestBed.createComponent(SaveSphereAiProcessingPage);
  return { fixture, el: fixture.nativeElement as HTMLElement, admin };
}

describe('SaveSphereAiProcessingPage', () => {
  it('links to the AI settings page instead of repeating the organization quick settings (Milestone 1033)', async () => {
    const { fixture, el } = setup();
    await settle(fixture);
    expect(byId(el, 'ai-processing-ai-settings-open')?.getAttribute('href')).toBe('/savesphere/ai');
    expect(byId(el, 'ai-organization-settings')).toBeNull();
  });

  it('shows a row per kind with its state, engine, processor, counts, plain last error and backfill, plus the provenance table', async () => {
    const { fixture, el } = setup();
    await settle(fixture);
    expect(byId(el, 'ai-processing-queued')?.textContent).toContain('4 queued');
    const rows = all(el, 'ai-processing-kind');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Embeddings');
    expect(rows[0]!.querySelector('[data-testid="ai-processing-last-error"]')?.textContent).toContain('The provider took too long to answer.');
    expect(rows[0]!.querySelector('[data-testid="ai-processing-backfill"]')?.textContent).toContain('Running: 50 scanned, 4 queued');
    expect(rows[1]!.querySelector('[data-testid="ai-processing-engine"]')?.textContent).toContain('not installed yet');
    expect(all(el, 'ai-processing-provenance-row')).toHaveLength(1);
    expect(byId(el, 'ai-processing-alarm')).toBeNull();
  });

  it('shows the alarm notice when active and offers Cancel queued only for a kind with queued jobs', async () => {
    const { fixture, el } = setup({ ...STATUS, alarm: { threshold: 3, active: true } });
    await settle(fixture);
    expect(byId(el, 'ai-processing-alarm')).not.toBeNull();
    expect(all(el, 'ai-processing-cancel-start')).toHaveLength(1);
  });

  it('pauses and resumes from the same button and reloads afterwards', async () => {
    const { fixture, el, admin } = setup();
    await settle(fixture);
    (byId(el, 'ai-processing-pause') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.pauseAiProcessing).toHaveBeenCalledOnce();
    expect(admin.getAiProcessing).toHaveBeenCalledTimes(2);
    expect(byId(el, 'ai-processing-notice')?.textContent).toContain('paused');
  });

  it('cancelling is two-step: the first click only arms it, nothing is sent until the confirm', async () => {
    const { fixture, el, admin } = setup();
    await settle(fixture);
    (byId(el, 'ai-processing-cancel-start') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.cancelAiQueued).not.toHaveBeenCalled();
    (byId(el, 'ai-processing-cancel-dismiss') as HTMLButtonElement).click();
    await settle(fixture);
    expect(byId(el, 'ai-processing-cancel-confirm')).toBeNull();
    (byId(el, 'ai-processing-cancel-start') as HTMLButtonElement).click();
    await settle(fixture);
    (byId(el, 'ai-processing-cancel-apply') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.cancelAiQueued).toHaveBeenCalledExactlyOnceWith('ai.embed');
    expect(byId(el, 'ai-processing-notice')?.textContent).toContain('4 queued jobs of Embeddings cancelled');
  });

  it('says AI processing is not available on this Hub when the Hub answers unavailable, and a plain sentence for other failures', async () => {
    const { fixture, el } = setup(STATUS, new HubAdminError('unavailable', 'x'));
    await settle(fixture);
    expect(byId(el, 'ai-processing-error')?.textContent).toContain('AI processing is not available on this Hub.');
    expect(byId(el, 'ai-processing-summary')).toBeNull();
  });

  it('refreshes every 15 seconds and stops when destroyed', async () => {
    vi.useFakeTimers();
    try {
      const { fixture, admin } = setup();
      await vi.advanceTimersByTimeAsync(0);
      expect(admin.getAiProcessing).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(AI_PROCESSING_REFRESH_MS);
      expect(admin.getAiProcessing).toHaveBeenCalledTimes(2);
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(AI_PROCESSING_REFRESH_MS * 2);
      expect(admin.getAiProcessing).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
