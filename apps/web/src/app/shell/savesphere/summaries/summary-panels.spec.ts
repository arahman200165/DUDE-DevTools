import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import type { SaveSphereSummaryTargetKind } from '@dude-devtools/contracts/hub';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { fakeHubAdmin, settle } from '../../hub/fake-hub-admin.spec-helper';
import { SaveSphereRelatedPanel } from './savesphere-related-panel';
import { SaveSphereSummaryPanel } from './savesphere-summary-panel';
import { ID_A, ID_B, allById, byId, cloudSummaryPreview, provideSummaries, related, summary, summaryAdmin, summaryPreview } from './testing/summary-spec-setup';

@Component({
  selector: 'app-summary-host',
  imports: [SaveSphereSummaryPanel],
  template: `<app-savesphere-summary-panel [kind]="kind()" [targetId]="id()" [openToken]="token()" />`,
})
class SummaryHost {
  readonly kind = signal<SaveSphereSummaryTargetKind>('item');
  readonly id = signal(ID_A);
  readonly token = signal<string | null>(null);
}

@Component({
  selector: 'app-related-host',
  imports: [SaveSphereRelatedPanel],
  template: `<app-savesphere-related-panel [itemId]="id()" [openToken]="token()" />`,
})
class RelatedHost {
  readonly id = signal(ID_A);
  readonly token = signal<string | null>(null);
}

async function setupSummary(admin: unknown, open = true) {
  TestBed.resetTestingModule();
  provideSummaries(admin);
  const fixture = TestBed.createComponent(SummaryHost);
  await settle(fixture);
  const el = fixture.nativeElement as HTMLElement;
  if (open && byId(el, 'summary-toggle') !== null) {
    (byId(el, 'summary-toggle') as HTMLButtonElement).click();
    await settle(fixture);
  }
  return { fixture, el, host: fixture.componentInstance };
}

const click = async (fixture: { whenStable(): Promise<unknown>; detectChanges(): void }, el: HTMLElement, id: string) => {
  (byId(el, id) as HTMLButtonElement).click();
  await settle(fixture);
};

describe('SaveSphereSummaryPanel', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>)['__pwned'];
  });

  it('is closed and reads nothing until opened; opening reads only the stored summary, never a provider', async () => {
    const admin = summaryAdmin();
    const { fixture, el } = await setupSummary(admin, false);
    expect(byId(el, 'summary-body')).toBeNull();
    expect(admin.getSummary).not.toHaveBeenCalled();
    await click(fixture, el, 'summary-toggle');
    expect(admin.getSummary).toHaveBeenCalledExactlyOnceWith({ kind: 'item', id: ID_A });
    expect(admin.previewSummary).not.toHaveBeenCalled();
    expect(admin.summarize).not.toHaveBeenCalled();
    expect(byId(el, 'summary-none')).not.toBeNull();
    expect(byId(el, 'summary-request')?.textContent?.trim()).toBe('Generate summary');
  });

  it('a local provider: previews first, then summarizes at once and shows the labelled summary with its citations', async () => {
    const admin = summaryAdmin();
    const { fixture, el } = await setupSummary(admin);
    await click(fixture, el, 'summary-request');
    expect(admin.previewSummary).toHaveBeenCalledExactlyOnceWith({ kind: 'item', id: ID_A });
    expect(admin.summarize).toHaveBeenCalledExactlyOnceWith({ kind: 'item', id: ID_A });
    expect(admin.previewSummary.mock.invocationCallOrder[0]).toBeLessThan(admin.summarize.mock.invocationCallOrder[0]!);
    expect(byId(el, 'summary-label')?.textContent).toContain('AI summary — not your text');
    expect(byId(el, 'summary-provenance')?.textContent).toContain('ollama (llama3.2)');
    expect(byId(el, 'summary-coverage')?.textContent).toBe('Based on 2 of 5 items, 3 passages');
    expect(allById(el, 'summary-citation').map((a) => a.getAttribute('href'))).toEqual([`/savesphere/${ID_A}`]);
    expect(byId(el, 'summary-unsupported-flag')?.textContent).toContain('Unsupported: your notes do not back this');
    expect(byId(el, 'summary-stale')).toBeNull();
    expect(byId(el, 'summary-request')?.textContent?.trim()).toBe('Regenerate');
    expect(byId(el, 'summary-status')?.textContent).toContain('Summary ready.');
  });

  it('a cloud provider: previews, shows what will be sent, and does NOT send until "Send to <provider>" is pressed', async () => {
    const admin = summaryAdmin({ previewSummary: vi.fn(async () => cloudSummaryPreview()) });
    const { fixture, el } = await setupSummary(admin);
    await click(fixture, el, 'summary-request');
    expect(admin.previewSummary).toHaveBeenCalledTimes(1);
    expect(admin.summarize).not.toHaveBeenCalled();
    expect(byId(el, 'summary-disclosure-headline')?.textContent).toBe('3 passages from 2 items will be sent to claude (claude-sonnet-5-5).');
    expect(byId(el, 'summary-disclosure-cost')?.textContent).toContain('$0.0042');
    expect(byId(el, 'summary-disclosure-cap')?.textContent).toContain('Within your monthly cap');
    expect(allById(el, 'summary-disclosure-items')[0]?.textContent).toContain('Garden notes');
    expect(byId(el, 'summary-request')?.textContent?.trim()).toBe('Send to claude (claude-sonnet-5-5)');
    expect(byId(el, 'summary-status')?.textContent).toContain('Review what will be sent');
    await click(fixture, el, 'summary-request');
    expect(admin.summarize).toHaveBeenCalledExactlyOnceWith({ kind: 'item', id: ID_A });
    expect(admin.previewSummary).toHaveBeenCalledTimes(1);
    expect(byId(el, 'summary-article')).not.toBeNull();
  });

  it('Cancel puts a cloud preview away without sending; a cap that does not allow the send offers no Send', async () => {
    const admin = summaryAdmin({ previewSummary: vi.fn(async () => cloudSummaryPreview()) });
    const { fixture, el } = await setupSummary(admin);
    await click(fixture, el, 'summary-request');
    await click(fixture, el, 'summary-cancel');
    expect(admin.summarize).not.toHaveBeenCalled();
    expect(byId(el, 'summary-disclosure')).toBeNull();
    const capped = summaryAdmin({ previewSummary: vi.fn(async () => cloudSummaryPreview({ cap: { monthlyCapMicroUsd: 1_000_000, spentMicroUsd: 1_000_000, remainingMicroUsd: 0, allowed: false } })) });
    const second = await setupSummary(capped);
    await click(second.fixture, second.el, 'summary-request');
    expect(byId(second.el, 'summary-request')?.textContent?.trim()).toBe('Generate summary');
    expect(byId(second.el, 'summary-disclosure-cap')?.textContent).toContain('over your monthly cap');
    await click(second.fixture, second.el, 'summary-request'); // pressing again re-previews, never sends
    expect(capped.summarize).not.toHaveBeenCalled();
  });

  it('shows the stale badge as text next to Regenerate, and Regenerate follows the same preview-first path', async () => {
    const admin = summaryAdmin({ getSummary: vi.fn(async () => ({ summary: summary({ stale: true }) })), summarize: vi.fn(async () => ({ summary: summary({ stale: false }), disclosure: {} })) });
    const { fixture, el } = await setupSummary(admin);
    expect(byId(el, 'summary-stale')?.textContent).toBe('Stale — the source changed');
    expect(byId(el, 'summary-request')?.textContent?.trim()).toBe('Regenerate');
    await click(fixture, el, 'summary-request');
    expect(admin.previewSummary).toHaveBeenCalledTimes(1);
    expect(admin.summarize).toHaveBeenCalledTimes(1);
    expect(byId(el, 'summary-stale')).toBeNull(); // the replacement is current
  });

  it('delete is an inline two-step: ask, then "Delete summary" removes it, "Keep" does not', async () => {
    const admin = summaryAdmin({ getSummary: vi.fn(async () => ({ summary: summary() })) });
    const { fixture, el } = await setupSummary(admin);
    await click(fixture, el, 'summary-delete');
    expect(admin.deleteSummary).not.toHaveBeenCalled();
    expect(byId(el, 'summary-delete-confirm')?.textContent).toContain('Delete this summary?');
    await click(fixture, el, 'summary-delete-keep');
    expect(admin.deleteSummary).not.toHaveBeenCalled();
    expect(byId(el, 'summary-delete-confirm')).toBeNull();
    await click(fixture, el, 'summary-delete');
    await click(fixture, el, 'summary-delete-yes');
    expect(admin.deleteSummary).toHaveBeenCalledExactlyOnceWith(summary().id);
    expect(byId(el, 'summary-article')).toBeNull();
    expect(byId(el, 'summary-status')?.textContent).toContain('Summary deleted.');
  });

  it("words a refusal in summary terms with a link to the AI settings, and never shows the Hub's own text", async () => {
    const admin = summaryAdmin({ previewSummary: vi.fn(async () => { throw new HubAdminError('task-disabled', 'Server text that must not be shown.'); }) });
    const { fixture, el } = await setupSummary(admin);
    await click(fixture, el, 'summary-request');
    const refusal = byId(el, 'summary-refusal');
    expect(refusal?.getAttribute('role')).toBe('alert');
    expect(refusal?.textContent).toContain('Summaries are turned off');
    expect(refusal?.textContent).not.toContain('Server text');
    expect(byId(el, 'summary-refusal-link')?.getAttribute('href')).toBe('/savesphere/ai');
    expect(admin.summarize).not.toHaveBeenCalled();
    const other = summaryAdmin({ previewSummary: vi.fn(async () => { throw new HubAdminError('<b>weird</b>', 'raw'); }) });
    const second = await setupSummary(other);
    await click(second.fixture, second.el, 'summary-request');
    expect(byId(second.el, 'summary-error')?.textContent).toBe('The summary could not be made. Nothing was changed.');
  });

  it('a refusal from the preview itself (no provider) is shown and nothing is sent', async () => {
    const admin = summaryAdmin({ previewSummary: vi.fn(async () => summaryPreview({ refusal: 'no-provider', egress: null, providerId: null, model: null })) });
    const { fixture, el } = await setupSummary(admin);
    await click(fixture, el, 'summary-request');
    expect(byId(el, 'summary-refusal')?.textContent).toContain('No provider is chosen for summaries');
    expect(admin.summarize).not.toHaveBeenCalled();
  });

  it('says "Summaries need your Hub" and calls nothing where the app has no summary members', async () => {
    const admin = fakeHubAdmin();
    const { el } = await setupSummary(admin, false);
    expect(byId(el, 'summary-needs-hub')?.textContent).toContain('Summaries need your Hub');
    expect(byId(el, 'summary-toggle')).toBeNull();
  });

  it('opens once for a token (Ctrl+K), removes the token from the address and reads only the stored summary', async () => {
    const admin = summaryAdmin();
    const { fixture, el, host } = await setupSummary(admin, false);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    host.token.set('abc1');
    await settle(fixture);
    expect(byId(el, 'summary-body')).not.toBeNull();
    expect(navigate).toHaveBeenCalledExactlyOnceWith([], { queryParams: { summarize: null }, queryParamsHandling: 'merge', replaceUrl: true });
    expect(admin.getSummary).toHaveBeenCalledTimes(1);
    expect(admin.summarize).not.toHaveBeenCalled();
    await click(fixture, el, 'summary-toggle');
    host.token.set('abc1');
    await settle(fixture);
    expect(byId(el, 'summary-body')).toBeNull();
  });

  it('follows the target: another item drops the old summary and an open panel reads the new one', async () => {
    const admin = summaryAdmin({ getSummary: vi.fn(async (target: { id: string }) => ({ summary: target.id === ID_A ? summary() : null })) });
    const { fixture, el, host } = await setupSummary(admin);
    expect(byId(el, 'summary-article')).not.toBeNull();
    host.id.set(ID_B);
    await settle(fixture);
    expect(admin.getSummary).toHaveBeenLastCalledWith({ kind: 'item', id: ID_B });
    expect(byId(el, 'summary-article')).toBeNull();
    host.kind.set('notebook');
    await settle(fixture);
    expect(el.textContent).toContain('Summary of this notebook');
  });

  it('renders hostile summary text, points and titles as inert text (no element, no link, no script)', async () => {
    const hostile = '<img src=x onerror="window.__pwned=1"> [click](javascript:window.__pwned=1) ![pic](https://evil.example/p.png) <script>window.__pwned=1</script>';
    const admin = summaryAdmin({
      getSummary: vi.fn(async () => ({
        summary: summary({
          summary: hostile,
          points: [{ text: hostile, citations: [{ itemId: ID_A, blockId: 'b1', title: '<img src=y onerror="window.__pwned=1">' }], unsupported: false }],
        }),
      })),
    });
    const { el } = await setupSummary(admin);
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('script')).toBeNull();
    const hrefs = Array.from(el.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.some((href) => href.toLowerCase().startsWith('javascript:'))).toBe(false);
    expect(hrefs.every((href) => href.startsWith('/'))).toBe(true);
    expect(el.textContent).toContain('<img src=x onerror="window.__pwned=1">');
    expect(el.textContent).toContain('<img src=y onerror="window.__pwned=1">');
    expect((window as unknown as Record<string, unknown>)['__pwned']).toBeUndefined();
  });

  it('a summary of a general-knowledge source says so', async () => {
    const admin = summaryAdmin({ getSummary: vi.fn(async () => ({ summary: summary({ source: 'general-knowledge', points: [], hasUnsupported: false }) })) });
    const { el } = await setupSummary(admin);
    expect(byId(el, 'summary-general')?.textContent).toBe('General knowledge — not backed by your notes');
  });
});

describe('SaveSphereRelatedPanel', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>)['__pwned'];
  });

  async function setup(admin: unknown, open = true) {
    TestBed.resetTestingModule();
    provideSummaries(admin);
    const fixture = TestBed.createComponent(RelatedHost);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    if (open && byId(el, 'related-toggle') !== null) {
      (byId(el, 'related-toggle') as HTMLButtonElement).click();
      await settle(fixture);
    }
    return { fixture, el, host: fixture.componentInstance };
  }

  it('is closed and reads nothing until opened; then lists linked, backlinks and similar as links with the similarity text', async () => {
    const admin = summaryAdmin();
    const closed = await setup(admin, false);
    expect(admin.getRelatedItems).not.toHaveBeenCalled();
    expect(byId(closed.el, 'related-body')).toBeNull();
    const { el } = await setup(admin);
    expect(admin.getRelatedItems).toHaveBeenCalledExactlyOnceWith(ID_A);
    expect(['linked', 'backlink', 'similar'].map((k) => byId(el, `related-section-${k}`) !== null)).toEqual([true, true, true]);
    expect(allById(el, 'related-link').map((a) => a.getAttribute('href'))).toEqual([`/savesphere/${ID_A}`, `/savesphere/${ID_B}`, '/savesphere/0198f8a0-0000-7000-8000-00000000000c']);
    expect(byId(el, 'related-similarity')?.textContent).toBe('87% similar');
    expect(byId(el, 'related-degraded')).toBeNull();
    expect(el.textContent).not.toMatch(/\bAI\b/);
  });

  it('shows the degraded note when there are no embeddings, and the empty state', async () => {
    const degraded = await setup(summaryAdmin({ getRelatedItems: vi.fn(async () => related({ degraded: 'no-embeddings', items: [{ itemId: ID_A, title: 'L', reason: 'linked', similarity: null }] })) }));
    expect(byId(degraded.el, 'related-degraded')?.textContent).toBe('Similar items need embeddings — showing links only');
    const empty = await setup(summaryAdmin({ getRelatedItems: vi.fn(async () => ({ items: [], degraded: null })) }));
    expect(byId(empty.el, 'related-empty')).not.toBeNull();
  });

  it('shows an error sentence (not the Hub text) when the read fails, and "needs your Hub" with no member', async () => {
    const failing = await setup(summaryAdmin({ getRelatedItems: vi.fn(async () => { throw new HubAdminError('network', 'raw text'); }) }));
    expect(byId(failing.el, 'related-error')?.textContent).toContain('could not be reached');
    expect(failing.el.textContent).not.toContain('raw text');
    const hubless = await setup(fakeHubAdmin(), false);
    expect(byId(hubless.el, 'related-needs-hub')?.textContent).toContain('Related items need your Hub');
  });

  it('opens once for a token and strips it; another item reloads the open list', async () => {
    const admin = summaryAdmin();
    const { fixture, el, host } = await setup(admin, false);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    host.token.set('r1');
    await settle(fixture);
    expect(byId(el, 'related-body')).not.toBeNull();
    expect(navigate).toHaveBeenCalledExactlyOnceWith([], { queryParams: { related: null }, queryParamsHandling: 'merge', replaceUrl: true });
    host.id.set(ID_B);
    await settle(fixture);
    expect(admin.getRelatedItems).toHaveBeenLastCalledWith(ID_B);
  });

  it('renders hostile titles as inert text', async () => {
    const admin = summaryAdmin({ getRelatedItems: vi.fn(async () => related({ items: [{ itemId: ID_A, title: '<img src=x onerror="window.__pwned=1">', reason: 'linked', similarity: null }] })) });
    const { el } = await setup(admin);
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('<img src=x onerror="window.__pwned=1">');
    expect((window as unknown as Record<string, unknown>)['__pwned']).toBeUndefined();
  });
});
