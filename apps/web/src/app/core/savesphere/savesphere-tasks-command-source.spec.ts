import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_SOURCE } from '../../shared/models/command-source.model';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS } from './savesphere-command-source';
import { SaveSphereTasksCommandSource } from './savesphere-tasks-command-source';
import { SAVESPHERE } from './savesphere.token';
import { createFakeSaveSpherePort } from './testing/fake-savesphere-port';

const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, ...SAVESPHERE_COMMAND_SOURCE_PROVIDERS] });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  return { port, navigate, source: TestBed.inject(SaveSphereTasksCommandSource) };
};

describe('SaveSphereTasksCommandSource', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers as a COMMAND_SOURCE and offers three static entries that only navigate (no reads)', async () => {
    const { port, navigate, source } = setup();
    expect(TestBed.inject(COMMAND_SOURCE)).toContain(source);
    const commands = source.commands();
    expect(commands.map((c) => c.title)).toEqual(['New task…', 'Agenda', "Today's tasks"]);
    await commands[0]!.execute();
    await commands[1]!.execute();
    await commands[2]!.execute();
    expect(navigate.mock.calls).toEqual([
      [['/savesphere/agenda'], { queryParams: { new: '1' } }],
      [['/savesphere/agenda'], { queryParams: {} }],
      [['/savesphere/agenda'], { queryParams: { bucket: 'today' } }],
    ]);
    expect(port.search).not.toHaveBeenCalled();
  });

  it('is absent where there are no structure screens', () => {
    const { source } = setup({ capabilities: { history: false, purge: false, markReviewed: false, vault: false, inbox: false } });
    expect(source.commands()).toEqual([]);
  });

  it('is present on a desktop with a replica (structure, no inbox)', () => {
    const { source } = setup({ capabilities: { history: false, purge: false, markReviewed: false, vault: false, inbox: false, structure: true } });
    expect(source.commands().length).toBeGreaterThan(0);
  });
});
