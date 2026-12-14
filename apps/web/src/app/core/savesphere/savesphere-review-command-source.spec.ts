import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_SOURCE } from '../../shared/models/command-source.model';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS } from './savesphere-command-source';
import { SaveSphereReviewCommandSource } from './savesphere-review-command-source';
import { SAVESPHERE } from './savesphere.token';
import { createFakeSaveSpherePort } from './testing/fake-savesphere-port';

const ID = '0198f8a0-0000-7000-8000-000000000001';

const setup = (url: string, overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, ...SAVESPHERE_COMMAND_SOURCE_PROVIDERS] });
  const router = TestBed.inject(Router);
  vi.spyOn(router, 'url', 'get').mockReturnValue(url);
  const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  return { port, navigate, source: TestBed.inject(SaveSphereReviewCommandSource) };
};

describe('SaveSphereReviewCommandSource', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers as a COMMAND_SOURCE and offers Review flashcards, which only navigates (no reads)', async () => {
    const { port, navigate, source } = setup('/savesphere');
    expect(TestBed.inject(COMMAND_SOURCE)).toContain(source);
    const commands = source.commands();
    expect(commands.map((c) => c.title)).toEqual(['Review flashcards']);
    await commands[0]!.execute();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere/review']);
    expect(port.search).not.toHaveBeenCalled();
  });

  it('adds "Make flashcards from this note" only on the page of an item, which opens the panel and makes nothing', async () => {
    const { navigate, source } = setup(`/savesphere/${ID}`);
    const commands = source.commands();
    expect(commands.map((c) => c.title)).toEqual(['Make flashcards from this note', 'Review flashcards']);
    await commands[0]!.execute();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere', ID], { queryParams: { cards: expect.stringMatching(/^[0-9a-z]+$/) } });
  });

  it('is absent where there is no inbox (flashcard review is Hub web only)', () => {
    const { source } = setup('/savesphere', { capabilities: { history: false, purge: false, markReviewed: false, vault: false, inbox: false } });
    expect(source.commands()).toEqual([]);
  });
});
