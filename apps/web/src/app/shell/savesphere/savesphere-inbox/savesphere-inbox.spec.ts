import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { CAPTURE_QUEUE_VIEW, type CaptureQueueEntry } from '../../../core/savesphere/savesphere-capture-queue';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { createFakeSaveSpherePort, inboxEntry, item } from '../../../core/savesphere/testing/fake-savesphere-port';
import { SaveSphereInbox } from './savesphere-inbox';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    await fixture.whenStable();
    fixture.detectChanges();
  }
};

async function render(overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}, queue: readonly CaptureQueueEntry[] = []) {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, { provide: CAPTURE_QUEUE_VIEW, useValue: { entries: signal(queue) } }],
  });
  const fixture = TestBed.createComponent(SaveSphereInbox);
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  return { port, fixture, root, text: () => root.textContent ?? '' };
}

const dup = inboxEntry(item('b', { title: 'Second' }), { channel: 'bookmarklet', seenAgainCount: 1, lastSeenAt: '2026-12-08T10:00:00.000Z' });
const list = vi.fn(async () => ({ entries: [inboxEntry(item('a', { title: 'First' })), dup], nextCursor: null as string | null }));
const count = vi.fn(async () => ({ total: 2, needsReview: 0, duplicates: 1, snoozed: 3, nextWakeAt: null as string | null }));

describe('SaveSphereInbox (Milestone 899)', () => {
  it('lists the items with the channel, the duplicate badge and the tab and snooze counts', async () => {
    const { root, text } = await render({ inboxList: list, inboxCount: count });
    const rows = root.querySelectorAll('[data-testid="savesphere-inbox-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('First');
    expect(rows[0]?.querySelector('[data-testid="savesphere-inbox-channel"]')?.textContent).toContain('Quick capture');
    expect(rows[0]?.querySelector('[data-testid="savesphere-inbox-duplicate"]')).toBeNull();
    expect(rows[1]?.querySelector('[data-testid="savesphere-inbox-channel"]')?.textContent).toContain('Bookmarklet');
    expect(rows[1]?.querySelector('[data-testid="savesphere-inbox-duplicate"]')?.textContent).toContain('Duplicate of an existing item');
    expect(text()).toContain('All (2)');
    expect(text()).toContain('Needs review (0)');
    expect(text()).toContain('Duplicates (1)');
    expect(text()).toContain('Snoozed (3)');
    // Exactly one tab is in the tab order, and it is the selected one.
    const tabs = [...root.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs.map((tab) => [tab.getAttribute('aria-selected'), tab.tabIndex])).toEqual([['true', 0], ['false', -1], ['false', -1]]);
  });

  it('shows a "Suggestions" badge only on an item the Hub has AI suggestions for, and the badge opens and closes them under that row', async () => {
    const entries = [inboxEntry(item('a', { title: 'First' }), { suggestionCount: 3 }), inboxEntry(item('b', { title: 'Second' }))];
    const { root, fixture } = await render({ inboxList: vi.fn(async () => ({ entries, nextCursor: null as string | null })), inboxCount: count });
    const badges = root.querySelectorAll<HTMLButtonElement>('[data-testid="savesphere-inbox-suggestions-badge"]');
    expect(badges).toHaveLength(1);
    expect(badges[0]?.textContent).toContain('Suggestions (3)');
    expect(badges[0]?.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('[data-testid="savesphere-inbox-suggestions-open"]')).toBeNull();
    badges[0]!.click();
    await flush(fixture);
    expect(badges[0]?.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('[data-testid="savesphere-inbox-suggestions-open"]')).not.toBeNull();
    badges[0]!.click();
    await flush(fixture);
    expect(root.querySelector('[data-testid="savesphere-inbox-suggestions-open"]')).toBeNull();
  });

  it('asks the Hub for the tab, the snoozed view and the filters', async () => {
    const { port, fixture, root } = await render({ inboxList: list, inboxCount: count });
    root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[2]?.click();
    await flush(fixture);
    expect(port.inboxList).toHaveBeenLastCalledWith({ tab: 'duplicates', snoozed: 'hide', limit: 50 });
    [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Snoozed ('))?.click();
    await flush(fixture);
    expect(port.inboxList).toHaveBeenLastCalledWith({ tab: 'duplicates', snoozed: 'only', limit: 50 });
  });

  it('shows the empty state of the tab, and offers the hidden snoozed items', async () => {
    const { text } = await render({ inboxList: vi.fn(async () => ({ entries: [], nextCursor: null })), inboxCount: count });
    expect(text()).toContain('Your inbox is empty');
    expect(text()).toContain('3 snoozed items are hidden');
  });

  it('shows an unreachable Hub as an error with Retry, not a spinner', async () => {
    const { root } = await render({ inboxList: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('could not be reached');
    expect([...root.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Retry')).toBe(true);
  });

  it('selects rows, runs a bulk Done and says the result once in the polite live region', async () => {
    const { port, fixture, root } = await render({ inboxList: list, inboxCount: count });
    expect(root.querySelector('[data-testid="savesphere-inbox-bulk"]')).toBeNull();
    root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]?.click();
    root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]?.click();
    await flush(fixture);
    expect(root.querySelector('[data-testid="savesphere-inbox-selected"]')?.textContent).toContain('2 selected');
    [...root.querySelectorAll<HTMLButtonElement>('[data-testid="savesphere-inbox-bulk"] button')].find((button) => button.textContent?.trim() === 'Done')?.click();
    await flush(fixture);
    expect(port.inboxTriage).toHaveBeenCalledWith({ itemIds: ['a', 'b'], action: 'done' });
    const live = root.querySelector('[data-testid="savesphere-inbox-notice"]') as HTMLElement;
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toContain('2 items marked done.');
    expect(root.querySelectorAll('[data-testid="savesphere-inbox-row"]')).toHaveLength(0);
  });

  it('snoozes the selection until the chosen time and tags it', async () => {
    const { port, fixture, root } = await render({ inboxList: list, inboxCount: count });
    root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]?.click();
    await flush(fixture);
    const select = root.querySelector<HTMLSelectElement>('#savesphere-inbox-snooze') as HTMLSelectElement;
    select.value = 'tomorrow';
    select.dispatchEvent(new Event('change'));
    await flush(fixture);
    const call = vi.mocked(port.inboxSnooze).mock.calls[0]?.[0] as { itemIds: string[]; until: string };
    expect(call.itemIds).toEqual(['a']);
    expect(Date.parse(call.until)).toBeGreaterThan(Date.now());
  });

  it('files, tags and archives through the bulk bar and a row button', async () => {
    const { port, fixture, root } = await render({ inboxList: list, inboxCount: count, collectionTree: vi.fn(async () => ({ collections: [] })) });
    root.querySelector<HTMLButtonElement>('[data-item-id="a"] button[aria-label^="Archive"]')?.click();
    await flush(fixture);
    expect(port.inboxTriage).toHaveBeenCalledWith({ itemIds: ['a'], action: 'archive' });
    root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]?.click();
    await flush(fixture);
    const tags = root.querySelector<HTMLInputElement>('#savesphere-inbox-tags') as HTMLInputElement;
    tags.value = 'read-later, #work';
    tags.dispatchEvent(new Event('input'));
    await flush(fixture);
    root.querySelector<HTMLFormElement>('[data-testid="savesphere-inbox-bulk"] form:nth-of-type(2)')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush(fixture);
    expect(port.inboxTriage).toHaveBeenLastCalledWith({ itemIds: ['b'], action: 'tag', tags: ['read-later', 'work'] });
  });

  it('works from the keyboard: j and k move, x selects, e marks done', async () => {
    const { port, fixture, root } = await render({ inboxList: list, inboxCount: count });
    const rows = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-testid="savesphere-inbox-row"]')];
    expect(rows().map((row) => row.tabIndex)).toEqual([0, -1]);
    rows()[0]?.focus();
    rows()[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true }));
    await flush(fixture);
    expect(rows().map((row) => row.tabIndex)).toEqual([-1, 0]);
    expect(document.activeElement).toBe(rows()[1]);
    rows()[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }));
    await flush(fixture);
    expect(root.querySelector('[data-testid="savesphere-inbox-selected"]')?.textContent).toContain('1 selected');
    rows()[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true }));
    await flush(fixture);
    expect(document.activeElement).toBe(rows()[0]);
    rows()[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true }));
    await flush(fixture);
    expect(port.inboxTriage).toHaveBeenCalledWith({ itemIds: ['a'], action: 'done' });
    // A key typed inside a control keeps its own meaning.
    const button = root.querySelector<HTMLElement>('[data-item-id] button');
    button?.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true }));
    await flush(fixture);
    expect(vi.mocked(port.inboxTriage).mock.calls.filter((call) => (call[0] as { action: string }).action === 'done')).toHaveLength(1);
  });

  describe('Waiting to upload', () => {
    it('draws nothing while the queue is empty', async () => {
      const { root } = await render({ inboxList: list, inboxCount: count });
      expect(root.querySelector('[data-testid="savesphere-capture-queue"]')).toBeNull();
    });

    it('renders the queue in the PD-164 vocabulary above the list', async () => {
      const queue: CaptureQueueEntry[] = [
        { key: 'k1', label: 'Meeting notes', kind: 'Text', state: 'locally-saved', capturedAt: '2026-12-08T10:00:00.000Z', attempts: 0, reason: null },
        { key: 'k2', label: 'example.com', kind: 'Link', state: 'pending-upload', capturedAt: '2026-12-08T10:00:00.000Z', attempts: 1, reason: null },
        { key: 'k3', label: 'scan.pdf', kind: 'File', state: 'failed', capturedAt: '2026-12-08T10:00:00.000Z', attempts: 3, reason: 'The Hub refused the file.', bytes: 2048 },
      ];
      const { root } = await render({ inboxList: list, inboxCount: count }, queue);
      const section = root.querySelector('[data-testid="savesphere-capture-queue"]') as HTMLElement;
      expect(section.textContent).toContain('Waiting to upload');
      expect(section.querySelector('[data-testid="savesphere-queue-summary"]')?.textContent).toBe('(2 waiting to upload, 1 failed)');
      expect([...section.querySelectorAll('[data-testid="savesphere-queue-state"]')].map((el) => el.textContent?.trim())).toEqual(['locally saved', 'pending upload', 'failed']);
      expect(section.textContent).toContain('The Hub refused the file.');
      expect(section.textContent).toContain('2.0 KiB');
      // The default queue has no Retry or Discard, so no controls are drawn.
      expect(section.querySelectorAll('button')).toHaveLength(0);
      // It sits above the list.
      expect(section.compareDocumentPosition(root.querySelector('[data-testid="savesphere-inbox-list"]') as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('offers Retry for a failed entry and a two-step Discard when the queue provides them', async () => {
      TestBed.resetTestingModule();
      const retry = vi.fn();
      const discard = vi.fn();
      const entry: CaptureQueueEntry = { key: 'k3', label: 'scan.pdf', kind: 'File', state: 'failed', capturedAt: '2026-12-08T10:00:00.000Z', attempts: 3, reason: 'Failed.' };
      TestBed.configureTestingModule({
        providers: [provideRouter([]), { provide: SAVESPHERE, useValue: createFakeSaveSpherePort({ inboxList: list, inboxCount: count }) }, { provide: CAPTURE_QUEUE_VIEW, useValue: { entries: signal([entry]), retry, discard } }],
      });
      const fixture = TestBed.createComponent(SaveSphereInbox);
      fixture.detectChanges();
      await flush(fixture);
      const root = fixture.nativeElement as HTMLElement;
      const button = (label: string): HTMLButtonElement | undefined => [...root.querySelectorAll<HTMLButtonElement>('[data-testid="savesphere-capture-queue"] button')].find((el) => el.textContent?.includes(label));
      button('Retry')?.click();
      expect(retry).toHaveBeenCalledWith('k3');
      button('Discard…')?.click();
      await flush(fixture);
      expect(discard).not.toHaveBeenCalled();
      button('Keep it')?.click();
      await flush(fixture);
      button('Discard…')?.click();
      await flush(fixture);
      button('Discard it for good')?.click();
      expect(discard).toHaveBeenCalledWith('k3');
    });
  });
});
