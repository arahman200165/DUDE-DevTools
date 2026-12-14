import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_SOURCE } from '../../shared/models/command-source.model';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS } from './savesphere-command-source';
import { SaveSphereJournalCommandSource, journalEntryOf } from './savesphere-journal-command-source';
import { SAVESPHERE } from './savesphere.token';
import { createFakeSaveSpherePort } from './testing/fake-savesphere-port';

const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}, url = '/savesphere') => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, ...SAVESPHERE_COMMAND_SOURCE_PROVIDERS] });
  const router = TestBed.inject(Router);
  vi.spyOn(router, 'url', 'get').mockReturnValue(url);
  const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  return { port, navigate, source: TestBed.inject(SaveSphereJournalCommandSource) };
};

describe('SaveSphereJournalCommandSource', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers as a COMMAND_SOURCE and offers four static entries that only navigate (no reads)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
    try {
      const { port, navigate, source } = setup();
      expect(TestBed.inject(COMMAND_SOURCE)).toContain(source);
      const commands = source.commands();
      expect(commands.map((c) => c.title)).toEqual(['Today', 'Journal', 'Previous journal entry', 'Next journal entry']);
      await commands[0]!.execute();
      await commands[1]!.execute();
      const today = (navigate.mock.calls[0]![0] as string[])[2]!;
      expect(navigate.mock.calls[0]![0]).toEqual(['/savesphere/journal', 'day', today]);
      expect(today).toMatch(/^2026-12-1[34]$/);
      expect(navigate.mock.calls[1]![0]).toEqual(['/savesphere/journal']);
      expect(port.search).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('moves previous and next from the entry in the URL, by a day or a whole week', async () => {
    const day = setup({}, '/savesphere/journal/day/2026-12-14');
    const [, , previous, next] = day.source.commands();
    await previous!.execute();
    await next!.execute();
    expect(day.navigate.mock.calls).toEqual([[['/savesphere/journal', 'day', '2026-12-13']], [['/savesphere/journal', 'day', '2026-12-15']]]);
    const week = setup({}, '/savesphere/journal/week/2026-12-16');
    await week.source.commands()[3]!.execute();
    expect(week.navigate.mock.calls).toEqual([[['/savesphere/journal', 'week', '2026-12-21']]]);
  });

  it('reads the entry from a journal URL only', () => {
    expect(journalEntryOf('/savesphere/journal/day/2026-12-14?x=1')).toEqual({ period: 'day', date: '2026-12-14' });
    expect(journalEntryOf('/savesphere/journal/week/2026-12-16')).toEqual({ period: 'week', date: '2026-12-14' });
    expect(journalEntryOf('/savesphere/journal')).toBeNull();
    expect(journalEntryOf('/savesphere/journal/day/2026-02-30')).toBeNull();
    expect(journalEntryOf('/savesphere/journal/month/2026-12-01')).toBeNull();
  });

  it('is absent where there is no inbox (the journal is Hub web only)', () => {
    const { source } = setup({ capabilities: { history: false, purge: false, markReviewed: false, vault: false, inbox: false } });
    expect(source.commands()).toEqual([]);
  });
});
