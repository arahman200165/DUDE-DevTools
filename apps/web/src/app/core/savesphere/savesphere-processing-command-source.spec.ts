import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_SOURCE } from '../../shared/models/command-source.model';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS } from './savesphere-command-source';
import { SaveSphereProcessingCommandSource } from './savesphere-processing-command-source';
import { SAVESPHERE } from './savesphere.token';
import { createFakeSaveSpherePort } from './testing/fake-savesphere-port';

const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeSaveSpherePort(overrides);
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, ...SAVESPHERE_COMMAND_SOURCE_PROVIDERS] });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  return { navigate, source: TestBed.inject(SaveSphereProcessingCommandSource) };
};

describe('SaveSphereProcessingCommandSource', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers as a COMMAND_SOURCE and "SaveSphere: Processing" only navigates', async () => {
    const { navigate, source } = setup();
    expect(TestBed.inject(COMMAND_SOURCE)).toContain(source);
    const commands = source.commands();
    expect(commands.map((c) => c.title)).toEqual(['SaveSphere: Processing', 'AI settings']);
    await commands[0]!.execute();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/savesphere/processing']);
    await commands[1]!.execute();
    expect(navigate).toHaveBeenLastCalledWith(['/savesphere/ai']);
  });

  it('is absent where there is no inbox (the page is Hub web only)', () => {
    const { source } = setup({ capabilities: { history: false, purge: false, markReviewed: false, vault: false, inbox: false } });
    expect(source.commands()).toEqual([]);
  });
});
