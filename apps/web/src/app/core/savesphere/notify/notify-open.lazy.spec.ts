import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { PLATFORM_BRIDGE } from '../../platform/platform-bridge.adapter';
import { fakeElectronBridge } from '../../platform/testing/fake-electron-bridge';
import { fakeSaveSphereBridge } from '../../platform/testing/fake-savesphere-bridge';
import { provideSaveSphereNotifyOpen } from './notify-open.lazy';

const ID = '0198f8a0-0000-7000-8000-000000000001';

async function boot(bridge: unknown) {
  TestBed.resetTestingModule();
  const navigateByUrl = vi.fn(async () => true);
  TestBed.configureTestingModule({ providers: [{ provide: PLATFORM_BRIDGE, useValue: { get: () => bridge } }, { provide: Router, useValue: { navigateByUrl } }, provideSaveSphereNotifyOpen()] });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  return navigateByUrl;
}

describe('provideSaveSphereNotifyOpen (Milestone 1040)', () => {
  it('subscribes nothing where the bridge has no onNotifyOpen', async () => {
    expect(await boot(undefined)).not.toHaveBeenCalled();
    expect(await boot(fakeElectronBridge({ savesphere: undefined }))).not.toHaveBeenCalled();
  });

  it('navigates only to a fixed SaveSphere path or one item, and drops anything else', async () => {
    const savesphere = fakeSaveSphereBridge();
    const navigate = await boot(fakeElectronBridge({ savesphere }));
    for (const path of ['/savesphere/reminders', '/app', `/savesphere/${ID}`]) savesphere.emitNotifyOpen(path);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledTimes(3));
    expect(navigate.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['/savesphere/reminders', '/app', `/savesphere/${ID}`]);
    navigate.mockClear();
    for (const bad of ['https://evil.example/', '//evil.example', '/settings', '/savesphere/../settings', '/savesphere/reminders?x=1', 'javascript:alert(1)', '', 5 as unknown as string]) savesphere.emitNotifyOpen(bad);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(navigate).not.toHaveBeenCalled();
  });
});
