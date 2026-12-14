import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { SaveSphereJournalStore, TEMPLATE_NOT_WRITTEN } from './journal.store';
import { JOURNAL_ENVIRONMENT, JOURNAL_TEMPLATE_APPLIER, SAVESPHERE_JOURNAL_PORT, type JournalEnvironment } from './journal.token';
import { createFakeJournalPort, fakeApplier, fixedEnvironment, openResponse } from './testing/journal-fixtures';

function setup(portOverrides: Parameters<typeof createFakeJournalPort>[0] = {}, applier = fakeApplier(), env: JournalEnvironment = fixedEnvironment()) {
  TestBed.resetTestingModule();
  const port = createFakeJournalPort(portOverrides);
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE_JOURNAL_PORT, useValue: port }, { provide: JOURNAL_ENVIRONMENT, useValue: env }, { provide: JOURNAL_TEMPLATE_APPLIER, useValue: applier }] });
  return { port, applier, store: TestBed.inject(SaveSphereJournalStore) };
}

afterEach(() => vi.restoreAllMocks());

describe('SaveSphereJournalStore: opening', () => {
  it("today is the owner's local date in the browser zone, not the UTC date", () => {
    const late = setup({}, fakeApplier(), fixedEnvironment({ now: () => new Date('2026-12-15T02:30:00.000Z') }));
    expect(late.store.today()).toBe('2026-12-14');
  });

  it('opening today twice reads the same entry and writes the template once', async () => {
    const { port, applier, store } = setup();
    await store.openToday();
    const first = store.entry();
    await store.openToday();
    expect(port.open.mock.calls).toEqual([['day', '2026-12-14'], ['day', '2026-12-14']]);
    expect(store.entry()!.id).toBe(first!.id);
    expect(store.status()).toBe('ready');
    expect(applier.apply).toHaveBeenCalledTimes(1);
    const [itemId, markdown] = applier.apply.mock.calls[0]!;
    expect(itemId).toBe(first!.id);
    expect(markdown).toBe('# Monday 2026-12-14\n\n## Notes\n');
  });

  it('shows the entry only after the template step, and says so when it could not be written', async () => {
    const { store } = setup({}, fakeApplier('failed'));
    await store.openToday();
    expect(store.entry()).not.toBeNull();
    expect(store.notice()?.text).toBe(TEMPLATE_NOT_WRITTEN);
  });

  it('an entry that already has a body is left alone (the writer reports it)', async () => {
    const { store } = setup({}, fakeApplier('not-empty'));
    await store.openToday();
    expect(store.notice()).toBeNull();
    expect(store.status()).toBe('ready');
  });

  it('never writes the template offline, or when the Hub names no template', async () => {
    const offline = setup({}, fakeApplier(), fixedEnvironment({ online: () => false }));
    await offline.store.openToday();
    expect(offline.applier.apply).not.toHaveBeenCalled();
    expect(offline.store.status()).toBe('ready');
    const none = setup({ open: vi.fn(async (p: 'day' | 'week', d: string) => openResponse(p, d, { template: null })) });
    await none.store.openToday();
    expect(none.applier.apply).not.toHaveBeenCalled();
  });

  it('a week entry is keyed by its Monday and fills the template with it', async () => {
    const { applier, store } = setup();
    await store.open('week', '2026-12-16');
    expect(store.target()).toEqual({ period: 'week', date: '2026-12-14' });
    expect(applier.apply.mock.calls[0]![1]).toContain('2026-12-14');
  });

  it('a refused open is an error with a fixed sentence and Retry opens again', async () => {
    const open = vi.fn().mockRejectedValueOnce(new TypeError('failed to fetch')).mockResolvedValueOnce(openResponse('day', '2026-12-14'));
    const { store } = setup({ open });
    await store.openToday();
    expect(store.status()).toBe('error');
    expect(store.error()).toBeInstanceOf(SaveSphereError);
    await store.retry();
    expect(store.status()).toBe('ready');
  });

  it('ignores a slow open that a newer one has overtaken', async () => {
    let release: (value: ReturnType<typeof openResponse>) => void = () => undefined;
    const open = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve as typeof release; }))
      .mockImplementationOnce(async () => openResponse('day', '2026-12-15'));
    const { store } = setup({ open });
    const slow = store.open('day', '2026-12-14');
    await store.open('day', '2026-12-15');
    release(openResponse('day', '2026-12-14'));
    await slow;
    expect(store.target()).toEqual({ period: 'day', date: '2026-12-15' });
    expect(store.entry()!.id).toContain('2026-12-15');
  });
});

describe('SaveSphereJournalStore: previous, next and the calendar', () => {
  it('previous and next are the neighbouring entries of the open period', async () => {
    const { store } = setup();
    await store.open('day', '2026-12-14');
    expect(store.previous()).toEqual({ period: 'day', date: '2026-12-13' });
    expect(store.next()).toEqual({ period: 'day', date: '2026-12-15' });
    await store.open('week', '2026-12-14');
    expect(store.next()).toEqual({ period: 'week', date: '2026-12-21' });
    expect(store.otherPeriod('week')).toBeNull();
    expect(store.otherPeriod('day')).toEqual({ period: 'day', date: '2026-12-14' });
  });

  it('reads the dots of the shown month once, marks the entry it opened, and moves months', async () => {
    const entries = vi.fn(async () => [{ id: 'x', date: '2026-12-02', period: 'day' as const }]);
    const { store } = setup({ entries });
    await store.openToday();
    await store.loadMonth();
    expect(entries).toHaveBeenCalledTimes(1);
    expect(entries).toHaveBeenCalledWith('2026-11-30', '2027-01-03');
    const cells = store.calendar()!.weeks.flatMap((week) => week.days);
    expect(cells.find((c) => c.date === '2026-12-02')!.hasEntry).toBe(true);
    expect(cells.find((c) => c.date === '2026-12-14')!.hasEntry).toBe(true);
    await store.shiftMonth(1);
    expect(store.month()).toEqual({ year: 2027, month: 1 });
    expect(entries).toHaveBeenCalledTimes(2);
    await store.shiftMonth(-1);
    expect(entries).toHaveBeenCalledTimes(2);
  });

  it('a failed month read leaves the page working without dots', async () => {
    const { store } = setup({ entries: vi.fn(async () => { throw new TypeError('x'); }) });
    await store.openToday();
    expect(store.status()).toBe('ready');
    expect(store.calendar()!.weeks.flatMap((w) => w.days).filter((c) => c.hasEntry).map((c) => c.date)).toEqual(['2026-12-14']);
  });

  it('lists earlier years on this day and tolerates a refusal', async () => {
    const rows = [{ id: 'p', date: '2025-12-14', yearsAgo: 1 }];
    const ok = setup({ onThisDay: vi.fn(async () => rows) });
    await ok.store.loadOnThisDay();
    expect(ok.store.onThisDay()).toEqual(rows);
    expect(ok.port.onThisDay).toHaveBeenCalledWith('2026-12-14', 20);
    const bad = setup({ onThisDay: vi.fn(async () => { throw new TypeError('x'); }) });
    await bad.store.loadOnThisDay();
    expect(bad.store.onThisDay()).toEqual([]);
  });
});
