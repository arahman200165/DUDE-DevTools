import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import type { SaveSphereOrganizeProposal } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { fakeHubAdmin, settle } from '../../hub/fake-hub-admin.spec-helper';
import { proposalFixture } from './testing/organize-fixtures';
import { SaveSphereInboxSuggestions } from './savesphere-inbox-suggestions';

const byId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);
const all = (el: HTMLElement, id: string): HTMLElement[] => Array.from(el.querySelectorAll(`[data-testid="${id}"]`));
const field = (el: HTMLElement, kind: string): HTMLElement => el.querySelector(`[data-testid="suggestion-field"][data-kind="${kind}"]`) as HTMLElement;
const within = (root: HTMLElement, id: string): HTMLElement => root.querySelector(`[data-testid="${id}"]`) as HTMLElement;

const ACCEPTED = { proposalId: 'prop-1', itemId: 'item-1', mode: 'suggest' as const, status: 'applied' as const, revisionId: 'rev-1', applied: [{ field: 'title' as const, detail: 'x', confidence: 0.9, reason: 'r' }], skipped: [] };

async function setup(proposal: SaveSphereOrganizeProposal | null = proposalFixture(), extra: Record<string, unknown> = {}) {
  const admin = Object.assign(fakeHubAdmin(), {
    getItemProposal: vi.fn(async () => ({ proposal })),
    getItemNearDuplicates: vi.fn(async (itemId: string) => ({ itemId, duplicates: [], mergeHint: { flow: 'merge-by-hand' as const, copy: 'Open the item and merge by hand.' } })),
    acceptProposal: vi.fn(async () => ACCEPTED),
    rejectProposal: vi.fn(async () => ({ proposalId: 'prop-1', itemId: 'item-1', rejected: ['tags' as const], pinned: ['tags' as const], blockedTags: 1, status: 'open' as const })),
    undoProposal: vi.fn(async () => ({ proposalId: 'prop-1', itemId: 'item-1', restored: 1, skipped: 0, pinned: ['title' as const], status: 'open' as const })),
    organizeItem: vi.fn(async (itemId: string) => ({ itemId, queued: true })),
    ...extra,
  });
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: HUB_ADMIN, useValue: admin }] });
  const fixture = TestBed.createComponent(SaveSphereInboxSuggestions);
  fixture.componentRef.setInput('itemId', 'item-1');
  fixture.componentRef.setInput('collections', [{ id: 'col-work', path: 'Work' }]);
  const el = fixture.nativeElement as HTMLElement;
  const changed = vi.fn();
  fixture.componentInstance.changed.subscribe(changed);
  await settle(fixture);
  return { fixture, el, admin, changed };
}

describe('SaveSphereInboxSuggestions', () => {
  it('shows each field with its proposed value, a worded and metered confidence, the reason and new tags marked, and applies nothing by itself', async () => {
    const { el, admin } = await setup();
    expect(all(el, 'suggestion-field').map((f) => f.getAttribute('data-kind'))).toEqual(['title', 'type_id', 'tags', 'notebook', 'links', 'properties']);
    const title = field(el, 'title');
    expect(within(title, 'suggestion-value').textContent).toContain('Quarterly planning notes');
    expect(within(title, 'suggestion-confidence-text').textContent).toContain('High confidence, 92%');
    expect(within(title, 'suggestion-reason').textContent).toContain('The first heading names the quarter.');
    const meter = title.querySelector('[role="meter"]') as HTMLElement;
    expect(meter.getAttribute('aria-valuenow')).toBe('92');
    expect(meter.getAttribute('aria-valuetext')).toBe('High confidence, 92%');
    expect(all(field(el, 'tags'), 'suggestion-new').map((n) => n.textContent?.trim())).toEqual(['New tag']);
    expect(byId(el, 'suggestions-provenance')?.textContent).toContain('organize@1');
    expect(admin.acceptProposal).not.toHaveBeenCalled();
    expect(admin.rejectProposal).not.toHaveBeenCalled();
  });

  it('renders a hostile title and reason as text, never as HTML', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const { el } = await setup(proposalFixture({ fields: { title: { value: hostile, confidence: 0.9, reason: hostile } } }));
    expect(el.querySelector('img')).toBeNull();
    expect(within(el, 'suggestion-value').textContent).toBe(hostile);
    expect(within(el, 'suggestion-reason').textContent).toBe(hostile);
  });

  it('Accept sends only that field, then offers Undo with the AI-revision wording and tells the page', async () => {
    const { el, fixture, admin, changed } = await setup();
    within(field(el, 'title'), 'suggestion-accept').click();
    await settle(fixture);
    expect(admin.acceptProposal).toHaveBeenCalledExactlyOnceWith('prop-1', { fields: ['title'] });
    expect(byId(el, 'suggestions-applied-text')?.textContent).toContain('"AI" revision');
    expect(changed).toHaveBeenCalledTimes(1);
    byId(el, 'suggestions-undo')!.click();
    await settle(fixture);
    expect(admin.undoProposal).toHaveBeenCalledExactlyOnceWith('prop-1');
    expect(byId(el, 'suggestions-applied')).toBeNull();
    expect(byId(el, 'suggestions-notice')?.textContent).toContain('Undone: 1 part put back');
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('Accept all names every field that is not pinned, and pinned fields show why they cannot be accepted', async () => {
    const { el, fixture, admin } = await setup(proposalFixture({ pins: { title: true } }));
    expect(within(field(el, 'title'), 'suggestion-pinned').textContent).toContain('AI will not change this.');
    expect((within(field(el, 'title'), 'suggestion-accept') as HTMLButtonElement).disabled).toBe(true);
    byId(el, 'suggestions-accept-all')!.click();
    await settle(fixture);
    expect(admin.acceptProposal).toHaveBeenCalledExactlyOnceWith('prop-1', { fields: ['type_id', 'tags', 'notebook', 'links', 'properties'] });
  });

  it('Edit opens an editor with the suggested value and "Save and accept" sends the owner\'s own value for that field', async () => {
    const { el, fixture, admin } = await setup();
    within(field(el, 'title'), 'suggestion-edit').click();
    await settle(fixture);
    const input = within(field(el, 'title'), 'suggestion-edit-input') as HTMLInputElement;
    expect(input.value).toBe('Quarterly planning notes');
    input.value = 'Q1 plan';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    within(field(el, 'title'), 'suggestion-edit-save').click();
    await settle(fixture);
    expect(admin.acceptProposal).toHaveBeenCalledExactlyOnceWith('prop-1', { fields: ['title'], edits: { title: 'Q1 plan' } });
  });

  it('an invalid edit is refused in words and calls nothing', async () => {
    const { el, fixture, admin } = await setup();
    within(field(el, 'title'), 'suggestion-edit').click();
    await settle(fixture);
    const input = within(field(el, 'title'), 'suggestion-edit-input') as HTMLInputElement;
    input.value = '   ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    within(field(el, 'title'), 'suggestion-edit-save').click();
    await settle(fixture);
    expect(within(el, 'suggestion-edit-error').textContent).toContain('cannot be empty');
    expect(admin.acceptProposal).not.toHaveBeenCalled();
  });

  it('Reject of tags carries the tags marked "never suggest" and says the field is now pinned', async () => {
    const { el, fixture, admin } = await setup();
    const boxes = all(field(el, 'tags'), 'suggestion-never') as HTMLInputElement[];
    boxes[1]!.click();
    await settle(fixture);
    within(field(el, 'tags'), 'suggestion-reject').click();
    await settle(fixture);
    expect(admin.rejectProposal).toHaveBeenCalledExactlyOnceWith('prop-1', { fields: ['tags'], neverSuggestTags: ['q1-okrs'] });
    expect(byId(el, 'suggestions-notice')?.textContent).toContain('will not change the tags of this item again');
  });

  it('Reject all names every shown field', async () => {
    const { el, fixture, admin } = await setup();
    byId(el, 'suggestions-reject-all')!.click();
    await settle(fixture);
    expect(admin.rejectProposal).toHaveBeenCalledExactlyOnceWith('prop-1', { fields: ['title', 'type_id', 'tags', 'notebook', 'links', 'properties'] });
  });

  it('a stale proposal blocks Accept and offers "Content changed — refresh suggestions", which only asks for a new proposal', async () => {
    const { el, fixture, admin } = await setup(proposalFixture({ stale: true }));
    expect((byId(el, 'suggestions-accept-all') as HTMLButtonElement).disabled).toBe(true);
    expect((within(field(el, 'title'), 'suggestion-accept') as HTMLButtonElement).disabled).toBe(true);
    const refresh = byId(el, 'suggestions-refresh')!;
    expect(refresh.textContent).toContain('Content changed — refresh suggestions');
    refresh.click();
    await settle(fixture);
    expect(admin.organizeItem).toHaveBeenCalledExactlyOnceWith('item-1');
    expect(admin.acceptProposal).not.toHaveBeenCalled();
    expect(byId(el, 'suggestions-notice')?.textContent).toContain('Asked the AI');
  });

  it('refresh with the task off says so and links to the AI settings', async () => {
    const { el, fixture } = await setup(proposalFixture({ stale: true }), { organizeItem: vi.fn(async (itemId: string) => ({ itemId, queued: false, reason: 'task-disabled' as const })) });
    byId(el, 'suggestions-refresh')!.click();
    await settle(fixture);
    expect(byId(el, 'suggestions-notice')?.textContent).toContain('turned off');
    expect(byId(el, 'suggestions-notice-link')?.textContent).toContain('AI settings');
  });

  it('a 409 stale-proposal on accept is worded and reloads the current proposal', async () => {
    const { el, fixture, admin } = await setup(proposalFixture(), { acceptProposal: vi.fn(async () => { throw new HubAdminError('stale-proposal', 'stale'); }) });
    within(field(el, 'title'), 'suggestion-accept').click();
    await settle(fixture);
    expect(byId(el, 'suggestions-notice')?.textContent).toContain('The text changed after this suggestion was made');
    expect(admin.getItemProposal).toHaveBeenCalledTimes(2);
  });

  it('shows "Looks like <title>" with the small diff and a link that opens that item, and never calls anything that merges', async () => {
    const dup = { itemId: 'item-2', title: 'Quarterly plan', similarity: 0.93, reason: 'Nearly the same text.', diff: { titleEqual: false, sameTags: true, sameSourceUrl: false } };
    const { el, admin } = await setup(proposalFixture({ nearDuplicates: [dup], mergeHint: { flow: 'merge-by-hand', copy: 'Open the item and merge by hand.' } }));
    expect(byId(el, 'suggestion-duplicate-title')?.textContent).toBe('Quarterly plan');
    expect(byId(el, 'suggestion-duplicate')?.textContent).toContain('Looks like');
    expect(byId(el, 'suggestion-duplicate-diff')?.textContent).toContain('Has the same tags.');
    expect(byId(el, 'suggestion-duplicate-open')?.getAttribute('href')).toBe('/savesphere/item-2');
    expect(byId(el, 'suggestion-merge-hint')?.textContent).toContain('The AI never merges');
    expect(admin.acceptProposal).not.toHaveBeenCalled();
  });

  it('with no open proposal it still shows near-duplicates from the Hub route and otherwise says there are no suggestions', async () => {
    const dup = { itemId: 'item-2', title: 'Same thing', similarity: 0.9, reason: 'r' };
    const { el } = await setup(null, { getItemNearDuplicates: vi.fn(async (itemId: string) => ({ itemId, duplicates: [dup], mergeHint: { flow: 'merge-by-hand' as const, copy: 'c' } })) });
    expect(byId(el, 'suggestions-none')).not.toBeNull();
    expect(byId(el, 'suggestion-duplicate-title')?.textContent).toBe('Same thing');
  });
});
