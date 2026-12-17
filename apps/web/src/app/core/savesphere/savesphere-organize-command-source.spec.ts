import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_SOURCE } from '../../shared/models/command-source.model';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS } from './savesphere-command-source';
import { SaveSphereOrganizeCommandSource } from './savesphere-organize-command-source';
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
  return { port, navigate, source: TestBed.inject(SaveSphereOrganizeCommandSource) };
};

describe('SaveSphereOrganizeCommandSource', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers as a COMMAND_SOURCE and offers "Organize this item with AI" only on the page of an item, which opens it with a token and reads nothing', async () => {
    const { port, navigate, source } = setup(`/savesphere/${ID}`);
    expect(TestBed.inject(COMMAND_SOURCE)).toContain(source);
    const commands = source.commands();
    expect(commands.map((c) => c.title)).toEqual(['Organize this item with AI']);
    await commands[0]!.execute();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere', ID], { queryParams: { organize: expect.stringMatching(/^[0-9a-z]+$/) } });
    expect(port.search).not.toHaveBeenCalled();
  });

  it('has no entry away from an item, and none where there is no Hub inbox (proposals are Hub only)', () => {
    expect(setup('/savesphere').source.commands()).toEqual([]);
    expect(setup(`/savesphere/${ID}`, { capabilities: { history: false, purge: false, markReviewed: false, vault: false, inbox: false } }).source.commands()).toEqual([]);
  });
});
