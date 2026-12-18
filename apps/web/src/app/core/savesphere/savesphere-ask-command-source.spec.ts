import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_SOURCE } from '../../shared/models/command-source.model';
import { SaveSphereAskCommandSource } from './savesphere-ask-command-source';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS } from './savesphere-command-source';
import { SAVESPHERE } from './savesphere.token';
import { createFakeSaveSpherePort } from './testing/fake-savesphere-port';

const ID = '0198f8a0-0000-7000-8000-000000000001';
const NO_INBOX = { history: false, purge: false, markReviewed: false, vault: false, inbox: false };

const setup = (url: string, overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, ...SAVESPHERE_COMMAND_SOURCE_PROVIDERS] });
  const router = TestBed.inject(Router);
  vi.spyOn(router, 'url', 'get').mockReturnValue(url);
  const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  return { port, navigate, source: TestBed.inject(SaveSphereAskCommandSource) };
};

describe('SaveSphereAskCommandSource', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers as a COMMAND_SOURCE and offers "Ask SaveSphere", which opens the lazy page and reads nothing', async () => {
    const { port, navigate, source } = setup('/savesphere');
    expect(TestBed.inject(COMMAND_SOURCE)).toContain(source);
    const commands = source.commands();
    expect(commands.map((c) => c.title)).toEqual(['Ask SaveSphere']);
    await commands[0]!.execute();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere/ask']);
    expect(port.search).not.toHaveBeenCalled();
  });

  it('adds "Ask about this item" on the page of an item, which opens it with a one-time token', async () => {
    const { navigate, source } = setup(`/savesphere/${ID}?x=1`);
    const commands = source.commands();
    expect(commands.map((c) => c.title)).toEqual(['Ask SaveSphere', 'Ask about this item', 'Summarize this item', 'Show related items']);
    await commands[1]!.execute();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere', ID], { queryParams: { ask: expect.stringMatching(/^[0-9a-z]+$/) } });
  });

  it('adds "Summarize this item" and "Show related items" on the page of an item, each opening its section with its own one-time token (Milestone 1037)', async () => {
    const { navigate, source } = setup(`/savesphere/${ID}`);
    const commands = source.commands();
    expect(commands.map((c) => c.id)).toEqual(['savesphere:ask', 'savesphere:ask-item', 'savesphere:summarize-item', 'savesphere:related-items']);
    await commands[2]!.execute();
    expect(navigate).toHaveBeenLastCalledWith(['/savesphere', ID], { queryParams: { summarize: expect.stringMatching(/^[0-9a-z]+$/) } });
    await commands[3]!.execute();
    expect(navigate).toHaveBeenLastCalledWith(['/savesphere', ID], { queryParams: { related: expect.stringMatching(/^[0-9a-z]+$/) } });
  });

  it('lists only "Ask SaveSphere" where there is no Hub inbox (the desktop: the page explains the Hub is needed), and nothing where SaveSphere is absent', () => {
    expect(setup(`/savesphere/${ID}`, { capabilities: NO_INBOX }).source.commands().map((c) => c.title)).toEqual(['Ask SaveSphere']); // no Summarize / Related either
    expect(setup('/savesphere', { available: false }).source.commands()).toEqual([]);
  });
});
