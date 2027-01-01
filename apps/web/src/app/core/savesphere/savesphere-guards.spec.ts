import { TestBed } from '@angular/core/testing';
import type { Route, UrlSegment } from '@angular/router';
import { afterEach, describe, expect, it } from 'vitest';
import { saveSphereAvailableMatch, saveSphereGraphMatch, saveSphereInboxMatch, saveSphereInboxScreenMatch, saveSphereStructureMatch } from './savesphere-guards';
import { SAVESPHERE } from './savesphere.token';
import type { SaveSphereCapabilities, SaveSpherePort } from './savesphere.port';

const NONE: SaveSphereCapabilities = { history: false, purge: false, markReviewed: false, vault: false, inbox: false };

function match(guard: typeof saveSphereStructureMatch, port: Partial<SaveSpherePort>): Promise<unknown> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE, useValue: port }] });
  return TestBed.runInInjectionContext(() => guard({} as Route, [] as UrlSegment[], {} as never)) as Promise<unknown>;
}

afterEach(() => TestBed.resetTestingModule());

describe('SaveSphere route guards (Milestone 1021)', () => {
  it('the structure match is true on Hub web and on a desktop whose preload carries the structure methods', async () => {
    expect(await match(saveSphereStructureMatch, { available: true, capabilities: { ...NONE, inbox: true, structure: true } })).toBe(true);
    expect(await match(saveSphereStructureMatch, { available: true, capabilities: { ...NONE, structure: true } })).toBe(true);
  });

  it('the structure match is false where there is no replica, no structure methods, or an older capability literal', async () => {
    expect(await match(saveSphereStructureMatch, { available: false, capabilities: { ...NONE, structure: true } })).toBe(false);
    expect(await match(saveSphereStructureMatch, { available: true, capabilities: NONE })).toBe(false);
    expect(await match(saveSphereStructureMatch, { available: true, capabilities: { ...NONE, inbox: true } })).toBe(false);
  });

  it('waits for a desktop to learn its replica status before answering', async () => {
    let status = false;
    const port: Partial<SaveSpherePort> = { get available() { return status; }, capabilities: { ...NONE, structure: true }, ready: Promise.resolve().then(() => { status = true; }) };
    expect(await match(saveSphereStructureMatch, port)).toBe(true);
  });

  it('the inbox match stays Hub web only, so the graph and the inbox are absent on a desktop', async () => {
    expect(await match(saveSphereInboxMatch, { available: true, capabilities: { ...NONE, structure: true } })).toBe(false);
    expect(await match(saveSphereInboxMatch, { available: true, capabilities: { ...NONE, inbox: true, structure: true } })).toBe(true);
    expect(await match(saveSphereAvailableMatch, { available: true, capabilities: NONE })).toBe(true);
  });

  it('the inbox SCREEN also exists on a desktop with a replica (Milestone 1022), while capture and the graph stay Hub web only', async () => {
    expect(await match(saveSphereInboxScreenMatch, { available: true, capabilities: { ...NONE, inboxLocal: true } })).toBe(true);
    expect(await match(saveSphereInboxScreenMatch, { available: true, capabilities: { ...NONE, inbox: true } })).toBe(true);
    expect(await match(saveSphereInboxScreenMatch, { available: true, capabilities: { ...NONE, structure: true } })).toBe(false);
    expect(await match(saveSphereInboxScreenMatch, { available: false, capabilities: { ...NONE, inboxLocal: true } })).toBe(false);
    expect(await match(saveSphereInboxMatch, { available: true, capabilities: { ...NONE, inboxLocal: true } })).toBe(false);
  });
});

describe('the graph match (Milestone 1103)', () => {
  it('exists on Hub web and on a desktop whose replica answers the graph', async () => {
    expect(await match(saveSphereGraphMatch, { available: true, capabilities: { ...NONE, inbox: true } })).toBe(true);
    expect(await match(saveSphereGraphMatch, { available: true, capabilities: { ...NONE, graphLocal: true } })).toBe(true);
    expect(await match(saveSphereGraphMatch, { available: true, capabilities: { ...NONE, structure: true, inboxLocal: true } })).toBe(false);
    expect(await match(saveSphereGraphMatch, { available: false, capabilities: { ...NONE, graphLocal: true } })).toBe(false);
  });
});
