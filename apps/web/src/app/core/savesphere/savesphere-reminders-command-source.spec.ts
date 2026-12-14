import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_SOURCE } from '../../shared/models/command-source.model';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS } from './savesphere-command-source';
import { SaveSphereRemindersCommandSource, openItemOf } from './savesphere-reminders-command-source';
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
  return { port, navigate, source: TestBed.inject(SaveSphereRemindersCommandSource) };
};

describe('SaveSphereRemindersCommandSource', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers as a COMMAND_SOURCE and offers Reminders, which only navigates (no reads)', async () => {
    const { port, navigate, source } = setup('/savesphere');
    expect(TestBed.inject(COMMAND_SOURCE)).toContain(source);
    const commands = source.commands();
    expect(commands.map((c) => c.title)).toEqual(['Reminders']);
    await commands[0]!.execute();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere/reminders']);
    expect(port.search).not.toHaveBeenCalled();
  });

  it('adds "Remind me about this…" on the page of an item, which opens that item with the form token', async () => {
    const { navigate, source } = setup(`/savesphere/${ID}`);
    const commands = source.commands();
    expect(commands.map((c) => c.title)).toEqual(['Remind me about this…', 'Reminders']);
    await commands[0]!.execute();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere', ID], { queryParams: { remind: expect.stringMatching(/^[0-9a-z]+$/) } });
  });

  it('is absent where there is no inbox (reminders are Hub web only)', () => {
    const { source } = setup('/savesphere', { capabilities: { history: false, purge: false, markReviewed: false, vault: false, inbox: false } });
    expect(source.commands()).toEqual([]);
  });

  it('finds the open item only on an item page, not on the other SaveSphere pages', () => {
    expect(openItemOf(`/savesphere/${ID}`)).toBe(ID);
    expect(openItemOf(`/savesphere/${ID}?remind=abc`)).toBe(ID);
    expect(openItemOf(`/savesphere/${ID}/canvas`)).toBe(ID);
    for (const url of ['/savesphere', '/savesphere/agenda', '/savesphere/reminders', '/savesphere/vault', '/tools/base64', `/other/${ID}`]) expect(openItemOf(url)).toBeNull();
  });
});
