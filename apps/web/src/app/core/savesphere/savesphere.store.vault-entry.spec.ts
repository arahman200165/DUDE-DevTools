import { TestBed } from '@angular/core/testing';
import { PLATFORM_BRIDGE } from '../platform/platform-bridge.adapter';
import { SaveSphereStore } from './savesphere.store';
import { SAVESPHERE } from './savesphere.token';
import { createFakeSaveSpherePort } from './testing/fake-savesphere-port';

const NONE = { history: false, purge: false, markReviewed: false, vault: false, inbox: false };

function canOpenVault(bridge: object | undefined): boolean {
  TestBed.configureTestingModule({
    providers: [
      { provide: SAVESPHERE, useValue: createFakeSaveSpherePort({ kind: 'desktop', capabilities: NONE }) },
      { provide: PLATFORM_BRIDGE, useValue: { get: () => bridge } },
    ],
  });
  return TestBed.inject(SaveSphereStore).canOpenVault;
}

describe('SaveSphereStore vault entry', () => {
  it('offers the vault on a desktop whose preload carries the vault bridge', () => {
    expect(canOpenVault({ savesphereVault: {} })).toBe(true);
  });

  it('offers no vault without that bridge', () => {
    expect(canOpenVault({})).toBe(false);
    TestBed.resetTestingModule();
    expect(canOpenVault(undefined)).toBe(false);
  });
});
