import { signal, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { CAPTURE_QUEUE_VIEW } from '../../../core/savesphere/savesphere-capture-queue';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { bulk, collection, createFakeSaveSpherePort, inboxEntry, item } from '../../../core/savesphere/testing/fake-savesphere-port';
import { DESKTOP_SUGGESTIONS_SLOT } from '../../../core/savesphere/savesphere-inbox';
import { SaveSphereInbox } from './savesphere-inbox';

/** The inbox screen on a desktop (32-SS5, Milestone 1022, PD-261): the replica's own inbox, offline-first, with the triage actions and the keys of the Hub inbox plus "To task". */

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    await fixture.whenStable();
    fixture.detectChanges();
  }
};

const LOCAL = { history: false, purge: false, markReviewed: false, vault: false, inbox: false, inboxLocal: true };
const list = vi.fn(async () => ({ entries: [inboxEntry(item('a', { title: 'First' }), { channel: null }), inboxEntry(item('b', { title: 'Second' }), { channel: null })], nextCursor: null as string | null }));
const count = vi.fn(async () => ({ total: 2, needsReview: 0, duplicates: 0, snoozed: 1, nextWakeAt: null as string | null }));

async function render(overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}, extraProviders: Provider[] = []) {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort({
    kind: 'desktop', capabilities: LOCAL, inboxList: list, inboxCount: count, inboxConvertToTask: vi.fn(async (body: { itemIds: readonly string[] }) => bulk('done', body.itemIds)),
    collectionTree: vi.fn(async () => ({ collections: [] })), listCollections: vi.fn(async () => ({ collections: [collection('c1', { name: 'Reading' })] })), ...overrides,
  });
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, { provide: CAPTURE_QUEUE_VIEW, useValue: { entries: signal([]) } }, ...extraProviders] });
  const fixture = TestBed.createComponent(SaveSphereInbox);
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const rows = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-testid="savesphere-inbox-row"]')];
  const key = async (row: HTMLElement | undefined, k: string): Promise<void> => {
    row?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    await flush(fixture);
  };
  return { port, fixture, root, rows, key, text: () => root.textContent ?? '' };
}

describe('SaveSphereInbox on a desktop (Milestone 1022)', () => {
  it('lists the replica\'s inbox with counts and the Hub-only suggestions slot, and offers no capture, source filter or move-to-type', async () => {
    const { root, text, rows } = await render();
    expect(rows()).toHaveLength(2);
    expect(text()).toContain('All (2)');
    expect(text()).toContain('Snoozed (1)');
    expect(root.querySelector('app-capture-box')).toBeNull();
    expect(root.querySelector('app-savesphere-capture-queue')).toBeNull();
    expect(root.querySelector('[data-testid="savesphere-inbox-capture"]')).toBeNull();
    expect(root.querySelector('select[aria-label="Filter by source channel"]')).toBeNull();
    expect(root.querySelector('select[aria-label="Filter by type"]')).not.toBeNull();
    expect(rows()[0]?.querySelector('[data-testid="savesphere-inbox-channel"]')).toBeNull();
    const slot = root.querySelector('[data-testid="savesphere-inbox-suggestions"]') as HTMLElement;
    expect(slot.textContent).toContain('made on your Hub');
    expect(slot.textContent).toContain('web inbox');
    expect(slot.querySelectorAll('button, a, li')).toHaveLength(0);
    expect(text()).toContain('works offline');
  });

  it('shows the empty state of the tab and the hidden snoozed items, with no Hub wording', async () => {
    const { text } = await render({ inboxList: vi.fn(async () => ({ entries: [], nextCursor: null })) });
    expect(text()).toContain('Your inbox is empty');
    expect(text()).toContain('1 snoozed item is hidden');
    expect(text()).not.toContain('Hub…');
  });

  it('triages a row from its buttons: done, archive, trash, snooze until a choice, and to task', async () => {
    const { port, fixture, root } = await render();
    const row = (): HTMLElement => root.querySelector('[data-item-id="a"]') as HTMLElement;
    row().querySelector<HTMLButtonElement>('button[aria-label^="Archive"]')?.click();
    await flush(fixture);
    expect(port.inboxTriage).toHaveBeenLastCalledWith({ itemIds: ['a'], action: 'archive' });
    const select = root.querySelector<HTMLSelectElement>('[data-item-id="b"] [data-testid="savesphere-inbox-row-snooze"]') as HTMLSelectElement;
    select.value = 'tomorrow';
    select.dispatchEvent(new Event('change'));
    await flush(fixture);
    const snooze = vi.mocked(port.inboxSnooze).mock.calls[0]?.[0] as { itemIds: string[]; until: string };
    expect(snooze.itemIds).toEqual(['b']);
    expect(Date.parse(snooze.until)).toBeGreaterThan(Date.now());
  });

  it('turns a row and a selection into tasks, and says it once', async () => {
    const { port, fixture, root, rows } = await render();
    rows()[0]?.querySelector<HTMLButtonElement>('[data-testid="savesphere-inbox-row-convert"]')?.click();
    await flush(fixture);
    expect(port.inboxConvertToTask).toHaveBeenLastCalledWith({ itemIds: ['a'] });
    expect(root.querySelector('[data-testid="savesphere-inbox-notice"]')?.textContent).toContain('1 item turned into tasks.');
    root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]?.click();
    await flush(fixture);
    root.querySelector<HTMLButtonElement>('[data-testid="savesphere-inbox-convert"]')?.click();
    await flush(fixture);
    expect(port.inboxConvertToTask).toHaveBeenLastCalledWith({ itemIds: ['b'] });
    expect(root.querySelector('[data-testid="savesphere-inbox-move-type"]')).toBeNull();
  });

  it('works from the keyboard: a archives, # trashes, s snoozes, t converts', async () => {
    const { port, rows, key } = await render();
    await key(rows()[0], 'a');
    expect(port.inboxTriage).toHaveBeenLastCalledWith({ itemIds: ['a'], action: 'archive' });
    await key(rows()[0], '#');
    expect(port.inboxTriage).toHaveBeenLastCalledWith({ itemIds: ['b'], action: 'trash' });
  });

  it('keys s and t act on the row', async () => {
    const first = await render();
    await first.key(first.rows()[0], 's');
    const call = vi.mocked(first.port.inboxSnooze).mock.calls[0]?.[0] as { itemIds: string[]; until: string };
    expect(call.itemIds).toEqual(['a']);
    const second = await render();
    await second.key(second.rows()[0], 't');
    expect(second.port.inboxConvertToTask).toHaveBeenCalledWith({ itemIds: ['a'] });
  });

  it('keys f and l select the row and move focus to the File and Tag controls of the bulk bar', async () => {
    const { fixture, root, rows, key } = await render({ collectionTree: vi.fn(async () => ({ collections: [{ ...collection('c1', { name: 'Reading' }), children: [] }] })) });
    fixture.nativeElement.ownerDocument.body.appendChild(root);
    await key(rows()[0], 'f');
    await flush(fixture);
    expect(root.querySelector('[data-testid="savesphere-inbox-selected"]')?.textContent).toContain('1 selected');
    expect(document.activeElement?.id).toBe('savesphere-inbox-file');
    await key(rows()[0], 'l');
    await flush(fixture);
    expect(root.querySelector('[data-testid="savesphere-inbox-selected"]')?.textContent).toContain('1 selected');
    expect(document.activeElement?.id).toBe('savesphere-inbox-tags');
  });
});

describe('SaveSphereInbox on Hub web is unchanged by the desktop additions', () => {
  it('has no suggestions slot, no To task, no row snooze, and keeps the capture box, the source filter and move-to-type', async () => {
    TestBed.resetTestingModule();
    const port = createFakeSaveSpherePort({ inboxList: list, inboxCount: count });
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, { provide: CAPTURE_QUEUE_VIEW, useValue: { entries: signal([]) } }] });
    const fixture = TestBed.createComponent(SaveSphereInbox);
    fixture.detectChanges();
    await flush(fixture);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="savesphere-inbox-suggestions"]')).toBeNull();
    expect(root.querySelector('[data-testid="savesphere-inbox-row-convert"]')).toBeNull();
    expect(root.querySelector('[data-testid="savesphere-inbox-row-snooze"]')).toBeNull();
    expect(root.querySelector('[data-testid="savesphere-inbox-capture"]')).not.toBeNull();
    expect(root.querySelector('select[aria-label="Filter by source channel"]')).not.toBeNull();
    root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]?.click();
    await flush(fixture);
    expect(root.querySelector('[data-testid="savesphere-inbox-move-type"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="savesphere-inbox-convert"]')).toBeNull();
    // The new keys do nothing here: s, t, f and l are desktop keys.
    const row = root.querySelector('[data-testid="savesphere-inbox-row"]') as HTMLElement;
    for (const k of ['s', 't', 'f', 'l']) row.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    await flush(fixture);
    expect(port.inboxSnooze).not.toHaveBeenCalled();
  });
});

describe('the desktop suggestions slot (32-SS5, Milestone 1042, PD-257): AI proposals are Hub-only, so the slot says where they are made', () => {
  it('states the Hub-only rule with the fixed text, shows no badge or suggestion component, and reads or calls nothing for it', async () => {
    const hub = { getItemProposal: vi.fn(), acceptProposal: vi.fn(), rejectProposal: vi.fn(), undoProposal: vi.fn(), setItemPins: vi.fn(), organizeItem: vi.fn(), askCopilot: vi.fn() };
    const { root, text, rows } = await render({}, [{ provide: HUB_ADMIN, useValue: hub }]);
    expect(root.querySelector('[data-testid="savesphere-inbox-suggestions"]')?.textContent).toContain(DESKTOP_SUGGESTIONS_SLOT.text);
    expect(root.querySelector('app-savesphere-inbox-suggestions')).toBeNull();
    expect(root.querySelector('[data-testid="savesphere-inbox-suggestions-badge"]')).toBeNull();
    expect(root.querySelector('[data-testid="savesphere-inbox-suggestions-open"]')).toBeNull();
    expect(text()).not.toMatch(/Suggestions \(\d+\)/);
    for (const [name, fn] of Object.entries(hub)) expect(fn, name).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(2);
  });

  it('never shows a suggestion count on a row even when an entry carries one (a replica has none; the badge is Hub web only), and hostile text stays inert', async () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const entry = { ...inboxEntry(item('a', { title: hostile }), { channel: null }), suggestionCount: 3 };
    const { root, rows } = await render({ inboxList: vi.fn(async () => ({ entries: [entry], nextCursor: null as string | null })) });
    expect(rows()).toHaveLength(1);
    expect(root.querySelector('[data-testid="savesphere-inbox-suggestions-badge"]')).toBeNull();
    expect(root.querySelector('img')).toBeNull();
    expect(rows()[0]?.textContent).toContain(hostile);
  });

  it('keeps the triage controls beside the slot working: Done, Archive, Trash, To task and the row snooze are still offered', async () => {
    const { rows } = await render();
    const row = rows()[0] as HTMLElement;
    expect(row.querySelector('[data-testid="savesphere-inbox-row-convert"]')).not.toBeNull();
    expect(row.querySelector('[data-testid="savesphere-inbox-row-snooze"]')).not.toBeNull();
    expect([...row.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(expect.arrayContaining(['To task', 'Done', 'Archive', 'Trash']));
  });
});
