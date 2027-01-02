import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SyncStatusService } from '../sync/sync-status.service';
import { injectSaveSphereSetupPointer } from './savesphere-setup-pointer';
import { SAVESPHERE } from './savesphere.token';

describe('SaveSphere setup pointer', () => {
  it('points only where a connected desktop has the local copy off', () => {
    const phase = signal<string | null>(null);
    const enrolled = signal(true);
    const port = { available: false, replica: { status: () => (phase() === null ? null : { phase: phase() }) } };
    TestBed.configureTestingModule({
      providers: [{ provide: SAVESPHERE, useValue: port }, { provide: SyncStatusService, useValue: { enrolled } }],
    });
    const pointer = TestBed.runInInjectionContext(() => injectSaveSphereSetupPointer());
    expect(pointer()).toBe(false);
    for (const off of ['category-off', 'not-enabled', 'needs-confirm']) {
      phase.set(off);
      expect(pointer()).toBe(true);
    }
    enrolled.set(false);
    expect(pointer()).toBe(false);
    enrolled.set(true);
    for (const on of ['idle', 'syncing', 'offline']) {
      phase.set(on);
      expect(pointer()).toBe(false);
    }
  });
});
