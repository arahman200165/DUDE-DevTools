import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { SaveSphereRelatedResponse, SaveSphereSummarizeResponse, SaveSphereSummary, SaveSphereSummaryPreviewResponse } from '@dude-devtools/contracts/hub';
import { vi } from 'vitest';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import { fakeHubAdmin } from '../../../hub/fake-hub-admin.spec-helper';
import { ID_A, ID_B } from '../../ask/testing/ask-fixtures';

export { ID_A, ID_B };
export const SUMMARY_ID = '0198f8a0-0000-7000-8000-0000000000d1';
export const byId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);
export const allById = (el: HTMLElement, id: string): HTMLElement[] => Array.from(el.querySelectorAll(`[data-testid="${id}"]`));

export function summary(over: Partial<SaveSphereSummary> = {}): SaveSphereSummary {
  return {
    id: SUMMARY_ID, target: { kind: 'item', id: ID_A }, summary: 'Tomatoes need **full sun**. See [Garden notes](savesphere:item/' + ID_A + ').',
    points: [
      { text: 'Tomatoes need full sun.', citations: [{ itemId: ID_A, blockId: 'b1', title: 'Garden notes' }], unsupported: false },
      { text: 'They fruit in July.', citations: [], unsupported: true },
    ],
    source: 'notes', hasUnsupported: true, processor: 'summaries', version: '1', providerId: 'ollama', model: 'llama3.2', createdAt: '2026-12-17T09:30:00.000Z',
    covered: { items: 2, passages: 3, candidateItems: 5, droppedPassages: 0 }, stale: false, ...over,
  };
}

export function summaryPreview(over: Partial<SaveSphereSummaryPreviewResponse> = {}): SaveSphereSummaryPreviewResponse {
  return {
    target: { kind: 'item', id: ID_A }, items: [{ itemId: ID_A, title: 'Garden notes', passages: 2 }, { itemId: ID_B, title: 'Seed list', passages: 1 }],
    passageCount: 3, itemCount: 2, candidateItems: 2, droppedPassages: 0, excludedNeverCloud: 0, egress: 'local', providerId: 'ollama', model: 'llama3.2', estimatedInputTokens: 900, estimatedCostMicroUsd: null,
    cap: { monthlyCapMicroUsd: 5_000_000, spentMicroUsd: 1_000_000, remainingMicroUsd: 4_000_000, allowed: true }, refusal: null, existing: false, ...over,
  };
}

export const cloudSummaryPreview = (over: Partial<SaveSphereSummaryPreviewResponse> = {}): SaveSphereSummaryPreviewResponse =>
  summaryPreview({ egress: 'cloud', providerId: 'claude', model: 'claude-sonnet-5-5', estimatedCostMicroUsd: 4_200, ...over });

export function summarized(over: Partial<SaveSphereSummary> = {}): SaveSphereSummarizeResponse {
  return { summary: summary(over), disclosure: { passageCount: 3, itemCount: 2, egress: 'local', providerId: 'ollama', model: 'llama3.2', estimatedCostMicroUsd: null, costMicroUsd: 0, inputTokens: 900, outputTokens: 80 } };
}

export function related(over: Partial<SaveSphereRelatedResponse> = {}): SaveSphereRelatedResponse {
  return {
    items: [
      { itemId: ID_A, title: 'Linked note', reason: 'linked', similarity: null },
      { itemId: ID_B, title: 'Backlinking note', reason: 'backlink', similarity: null },
      { itemId: '0198f8a0-0000-7000-8000-00000000000c', title: 'Similar note', reason: 'similar', similarity: 0.874 },
    ],
    degraded: null, ...over,
  };
}

/** The Hub admin port with the summary members (the Hub web adapter has them; the desktop adapter does not). */
export function summaryAdmin(over: Record<string, unknown> = {}) {
  return Object.assign(fakeHubAdmin(), {
    getSummary: vi.fn(async (_target: unknown) => ({ summary: null as SaveSphereSummary | null })),
    previewSummary: vi.fn(async (_target: unknown) => summaryPreview()),
    summarize: vi.fn(async (_target: unknown) => summarized()),
    deleteSummary: vi.fn(async (_id: string) => ({ deleted: 1 })),
    getRelatedItems: vi.fn(async (_id: string) => related()),
    ...over,
  });
}

export function provideSummaries(admin: unknown): void {
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: HUB_ADMIN, useValue: admin }] });
}
