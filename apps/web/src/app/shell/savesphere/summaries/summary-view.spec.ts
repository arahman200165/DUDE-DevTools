import { SAVESPHERE_SUMMARY_REFUSAL_REASONS } from '@dude-devtools/contracts/hub';
import { describe, expect, it } from 'vitest';
import { SUMMARY_REFUSAL_CODES } from '../../../core/hub/hub-web-admin.adapter';
import { ID_A, ID_B, cloudSummaryPreview, related, summary, summaryPreview } from './testing/summary-spec-setup';
import {
  RELATED_DEGRADED_NOTE, STALE_BADGE, SUMMARY_LABEL, SUMMARY_UNSUPPORTED_FLAG, coverageLine, formatCreated, isSummaryRefusalReason, relatedView, similarityText, summaryDisclosureView, summaryErrorView, summaryRefusalView, summaryView,
  targetHeading, targetKey,
} from './summary-view';

describe('summary refusals', () => {
  it('words every closed reason in summary terms, and the adapter and the contract hold the same set', () => {
    for (const reason of SAVESPHERE_SUMMARY_REFUSAL_REASONS) {
      expect(isSummaryRefusalReason(reason), reason).toBe(true);
      const view = summaryRefusalView(reason);
      expect(view.text.length, reason).toBeGreaterThan(10);
      expect(view.text, reason).not.toMatch(/question|Copilot/i);
      expect(SUMMARY_REFUSAL_CODES.has(reason), reason).toBe(true);
    }
    expect([...SUMMARY_REFUSAL_CODES].sort()).toEqual([...SAVESPHERE_SUMMARY_REFUSAL_REASONS].sort());
    expect(isSummaryRefusalReason('thread-full')).toBe(false);
  });

  it('links to the AI settings where that is the fix, and nowhere otherwise', () => {
    for (const reason of ['task-disabled', 'paused', 'no-provider', 'spend-cap', 'unsupported-slot']) expect(summaryRefusalView(reason).action, reason).toBe('settings');
    for (const reason of ['vault', 'never-cloud', 'no-sources', 'timeout']) expect(summaryRefusalView(reason).action, reason).toBeNull();
  });

  it('never echoes an unknown code or the Hub text', () => {
    const view = summaryRefusalView('<img src=x onerror=alert(1)>');
    expect(view.text).toBe('The summary could not be made. Nothing was changed.');
    expect(summaryErrorView('<b>boom</b>').text).not.toContain('boom');
    expect(summaryErrorView('network').text).toContain('could not be reached');
    expect(summaryErrorView('spend-cap').action).toBe('settings');
  });
});

describe('summaryView', () => {
  it("labels it as not the owner's text, with provenance, coverage and no stale badge when current", () => {
    const view = summaryView(summary());
    expect(view.label).toBe(SUMMARY_LABEL);
    expect(view.label).toBe('AI summary — not your text');
    expect(view.provenance).toBe('Written by ollama (llama3.2) on 2026-12-17 09:30 UTC');
    expect(view.staleBadge).toBeNull();
    expect(view.generalKnowledgeNote).toBeNull();
    expect(view.coverage).toBe('Based on 2 of 5 items, 3 passages');
  });

  it('shows the stale badge as text, and the general-knowledge note for an uncited summary', () => {
    expect(summaryView(summary({ stale: true })).staleBadge).toBe(STALE_BADGE);
    expect(STALE_BADGE).toBe('Stale — the source changed');
    expect(summaryView(summary({ source: 'general-knowledge' })).generalKnowledgeNote).toBe('General knowledge — not backed by your notes');
  });

  it('words the coverage line, including dropped passages and a target with no candidate count', () => {
    expect(coverageLine({ items: 12, passages: 20, candidateItems: 40, droppedPassages: 0 })).toBe('Based on 12 of 40 items, 20 passages');
    expect(coverageLine({ items: 1, passages: 1, candidateItems: 1, droppedPassages: 4 })).toBe('Based on 1 of 1 item, 1 passage (4 more passages did not fit)');
    expect(coverageLine({ items: 3, passages: 6, candidateItems: 0, droppedPassages: 0 })).toBe('Based on 3 items, 6 passages');
  });

  it('formats the creation time without guessing a time zone', () => {
    expect(formatCreated('2026-12-17T09:30:00.000Z')).toBe('2026-12-17 09:30 UTC');
    expect(formatCreated('<b>soon</b>')).toBe('an unknown time');
  });

  it('keeps each point with only its own verified citations and flags an unsupported one as text', () => {
    const view = summaryView(summary());
    expect(view.points).toHaveLength(2);
    expect(view.points[0]!.citations.map((c) => [c.itemId, c.title])).toEqual([[ID_A, 'Garden notes']]);
    expect(view.points[0]!.flag).toBeNull();
    expect(view.points[1]!.citations).toEqual([]);
    expect(view.points[1]!.flag).toBe(SUMMARY_UNSUPPORTED_FLAG);
    expect(view.hasUnsupported).toBe(true);
  });

  it('links an item in the text only when one of the points cites it (any other link is plain label text)', () => {
    const text = `Cited [A](savesphere:item/${ID_A}) and uncited [B](savesphere:item/${ID_B}).`;
    const view = summaryView(summary({ summary: text }));
    const first = view.blocks[0]!;
    expect(first.type).toBe('paragraph');
    const tokens = first.type === 'paragraph' ? first.children : [];
    expect(tokens.filter((t) => t.type === 'item-link').map((t) => (t.type === 'item-link' ? t.itemId : ''))).toEqual([ID_A]);
    expect(JSON.stringify(tokens)).toContain('"B"');
  });

  it('headings per target kind', () => {
    expect(targetHeading('item')).toBe('Summary of this item');
    expect(targetHeading('notebook')).toBe('Summary of this notebook');
    expect(targetHeading('collection')).toBe('Summary of this collection');
    expect(targetKey({ kind: 'item', id: ID_A })).toBe(`item:${ID_A}`);
  });
});

describe('summaryDisclosureView', () => {
  it('a cloud preview names the passages, items, provider, cost and cap, and needs an explicit send', () => {
    const view = summaryDisclosureView(cloudSummaryPreview());
    expect(view.headline).toBe('3 passages from 2 items will be sent to claude (claude-sonnet-5-5).');
    expect(view.items.map((i) => [i.title, i.passages])).toEqual([['Garden notes', 2], ['Seed list', 1]]);
    expect(view.cost).toBe('Estimated cost: $0.0042');
    expect(view.cap).toBe('Within your monthly cap: $1.00 spent of $5.00, $4.00 left.');
    expect(view.needsExplicitSend).toBe(true);
    expect(view.canSend).toBe(true);
  });

  it('a local preview shows the passage count only', () => {
    const view = summaryDisclosureView(summaryPreview());
    expect(view.headline).toBe('3 passages will go to your local provider ollama (llama3.2). Nothing leaves your machine.');
    expect(view.items).toEqual([]);
    expect(view.cost).toBeNull();
    expect(view.cap).toBeNull();
    expect(view.needsExplicitSend).toBe(false);
    expect(view.canSend).toBe(true);
  });

  it('notes the never-cloud exclusion, dropped passages and a replaced summary; a cap that does not allow it blocks the send', () => {
    const view = summaryDisclosureView(cloudSummaryPreview({ excludedNeverCloud: 2, droppedPassages: 1, existing: true, candidateItems: 9, cap: { monthlyCapMicroUsd: 0, spentMicroUsd: 0, remainingMicroUsd: 0, allowed: false } }));
    expect(view.notes.join(' ')).toContain('2 items marked "never send to cloud" were left out.');
    expect(view.notes.join(' ')).toContain('1 more passage did not fit and was left out.');
    expect(view.notes.join(' ')).toContain('replaces it');
    expect(view.cap).toContain('$0.00, so no cloud summary can run');
    expect(view.canSend).toBe(false);
  });

  it('words a refusal and never sends one; no provider or no passage also blocks', () => {
    const refused = summaryDisclosureView(summaryPreview({ refusal: 'task-disabled' }));
    expect(refused.canSend).toBe(false);
    expect(refused.refusal?.text).toContain('Summaries are turned off');
    expect(summaryDisclosureView(summaryPreview({ egress: null, providerId: null, model: null })).canSend).toBe(false);
    expect(summaryDisclosureView(summaryPreview({ passageCount: 0, itemCount: 0, items: [] })).canSend).toBe(false);
  });
});

describe('relatedView', () => {
  it('groups into linked, backlinks and similar with the similarity as percent text', () => {
    const view = relatedView(related());
    expect(view.sections.map((s) => s.key)).toEqual(['linked', 'backlink', 'similar']);
    expect(view.sections.map((s) => s.heading)).toEqual(['Linked from this item', 'Linking to this item', 'Similar items']);
    expect(view.sections[2]!.rows[0]).toMatchObject({ title: 'Similar note', similarity: '87% similar' });
    expect(view.sections[0]!.rows[0]!.similarity).toBeNull();
    expect(view.degradedNote).toBeNull();
    expect(view.empty).toBe(false);
  });

  it('says similar items need embeddings when degraded, and drops empty sections', () => {
    const view = relatedView(related({ degraded: 'no-embeddings', items: [{ itemId: ID_A, title: '', reason: 'linked', similarity: null }] }));
    expect(view.degradedNote).toBe(RELATED_DEGRADED_NOTE);
    expect(view.degradedNote).toBe('Similar items need embeddings — showing links only');
    expect(view.sections.map((s) => s.key)).toEqual(['linked']);
    expect(view.sections[0]!.rows[0]!.title).toBe('Untitled');
  });

  it('is empty without items, and similarity text is clamped', () => {
    expect(relatedView({ items: [], degraded: null }).empty).toBe(true);
    expect(similarityText(1.4)).toBe('100% similar');
    expect(similarityText(null)).toBeNull();
  });
});
