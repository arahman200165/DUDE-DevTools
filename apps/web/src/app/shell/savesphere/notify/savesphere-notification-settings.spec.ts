import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { PlatformService } from '../../../core/platform/platform.service';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { fakeElectronBridge } from '../../../core/platform/testing/fake-electron-bridge';
import { fakeSaveSphereBridge } from '../../../core/platform/testing/fake-savesphere-bridge';
import { TASKS_ENVIRONMENT } from '../tasks/tasks.token';
import { fixedEnvironment } from '../tasks/testing/tasks-fixtures';
import { SaveSphereNotificationSettings } from './savesphere-notification-settings';
import { SAVESPHERE_NOTIFY_PORT } from './notify.token';
import { createUnavailableNotify } from './notify.adapter';
import { createFakeNotifyPort, prefsWith } from './testing/notify-fixtures';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

async function mount(host: 'hub-web' | 'desktop' | 'web', port = createFakeNotifyPort() as unknown) {
  TestBed.resetTestingModule();
  localStorage.clear();
  TestBed.configureTestingModule({
    providers: [
      { provide: PlatformService, useValue: { hostKind: host } },
      { provide: SAVESPHERE_NOTIFY_PORT, useValue: host === 'hub-web' ? port : createUnavailableNotify() },
      { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() },
    ],
  });
  const fixture = TestBed.createComponent(SaveSphereNotificationSettings);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  await flush(fixture);
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(id: string): T | null => el.querySelector<T>(`[data-testid="${id}"]`);
  const set = async (id: string, patch: (input: HTMLInputElement) => void, event: 'change' | 'input' = 'change'): Promise<void> => {
    const input = q<HTMLInputElement>(id)!;
    expect(input, id).not.toBeNull();
    patch(input);
    input.dispatchEvent(new Event(event, { bubbles: true }));
    await flush(fixture);
  };
  const click = async (id: string): Promise<void> => {
    q(id)!.click();
    await flush(fixture);
  };
  return { fixture, el, q, set, click, port: port as ReturnType<typeof createFakeNotifyPort> };
}

describe('Settings > SaveSphere > Notifications (Milestone 1039)', () => {
  it('on Hub web loads the Hub\'s preferences and saves the whole document back, then disables Save', async () => {
    const { q, set, click, port } = await mount('hub-web');
    expect(port.preferences).toHaveBeenCalledOnce();
    expect(q('notify-save')?.hasAttribute('disabled')).toBe(true);
    expect(q<HTMLInputElement>('notify-channel-in-app')?.checked).toBe(true);
    expect(q('notify-channel-email-digest')).toBeNull();
    await set('notify-pause', (i) => { i.checked = true; });
    await set('notify-quiet-toggle', (i) => { i.checked = true; });
    await set('notify-quiet-start', (i) => { i.value = '23:15'; }, 'input');
    await set('notify-snooze', (i) => { i.value = '25'; }, 'input');
    expect(q('notify-save')?.hasAttribute('disabled')).toBe(false);
    await click('notify-save');
    expect(port.updatePreferences).toHaveBeenCalledOnce();
    const sent = port.updatePreferences.mock.calls[0]![0];
    expect(sent).toMatchObject({ pauseAll: true, snoozeDefaultMinutes: 25, quietHours: { enabled: true, start: '23:15', end: '07:00' } });
    expect(q('notify-message')?.textContent).toBe('Saved.');
    expect(q('notify-save')?.hasAttribute('disabled')).toBe(true);
  });

  it('switching a kind changes only that one, and this form never writes the digest switch or schedule (the digest section does)', async () => {
    const stored = prefsWith((p) => { p.digest = { enabled: true, cadence: 'weekly', time: '06:45', weekday: 3 }; p.channels['email-digest'].enabled = true; });
    const { q, set, click, port } = await mount('hub-web', createFakeNotifyPort(stored));
    await set('notify-kind-desktop-toast-cards', (i) => { i.checked = true; });
    await set('notify-kind-email-digest-review', (i) => { i.checked = true; });
    expect(q('notify-digest-cadence')).toBeNull();
    expect(q('notify-digest-pointer')?.textContent).toContain('Email digest section');
    await click('notify-save');
    const sent = port.updatePreferences.mock.calls[0]![0];
    expect(sent.channels['desktop-toast'].kinds).toEqual({ reminder: true, task: true, cards: true, review: false });
    expect(sent.channels['email-digest'].kinds.review).toBe(true);
    expect(sent.channels['email-digest'].enabled).toBe(true);
    expect(sent.digest).toEqual({ enabled: true, cadence: 'weekly', time: '06:45', weekday: 3 });
  });

  it('refuses quiet hours with no window and says why', async () => {
    const { q, set } = await mount('hub-web');
    await set('notify-quiet-toggle', (i) => { i.checked = true; });
    await set('notify-quiet-start', (i) => { i.value = '07:00'; }, 'input');
    expect(q('notify-problem')?.textContent).toContain('no window');
    expect(q('notify-save')?.hasAttribute('disabled')).toBe(true);
  });

  it('states honestly what each channel does here: toast on the desktop only, Android on the phone, the digest through the Hub', async () => {
    const { q } = await mount('hub-web');
    expect(q('notify-note-desktop-toast')?.textContent).toContain('Only in the Windows desktop app');
    expect(q('notify-note-android-notification')?.textContent).toContain('Only on the Android app');
    expect(q('notify-note-email-digest')).toBeNull();
    expect(q('notify-note-in-app')).toBeNull();
    expect(q('notify-privacy')?.textContent).toContain('never contain the title');
  });

  it('"Send test (preview)" shows the content-free text, the lock-screen text and the link, and says nothing was sent', async () => {
    const { q, click, port } = await mount('hub-web');
    await click('notify-test-desktop-toast');
    expect(port.test).toHaveBeenCalledWith({ channel: 'desktop-toast', kind: 'reminder', count: 2 });
    expect(q('notify-preview-title')?.textContent).toBe('DUDE-DevTools');
    expect(q('notify-preview-text')?.textContent).toBe('2 reminders are due');
    expect(q('notify-preview-lock')?.textContent).toContain('DUDE-DevTools');
    expect(q('notify-preview-link')?.textContent).toContain('/savesphere/reminders');
    expect(q('notify-preview-reason')?.textContent).toContain('Nothing was sent');
  });

  it('a refused read or write is a fixed sentence and keeps the form', async () => {
    const failing = createFakeNotifyPort(undefined, { updatePreferences: vi.fn(async () => { throw new SaveSphereError('unreachable', 'The Hub could not be reached.'); }) });
    const { q, set, click } = await mount('hub-web', failing);
    await set('notify-pause', (i) => { i.checked = true; });
    await click('notify-save');
    expect(q('notify-message')?.textContent).toBe('The Hub could not be reached.');
    expect(q('notify-save')?.hasAttribute('disabled')).toBe(false);
  });

  it('on a desktop it edits the local setting (which settings sync carries), builds the preview locally and says where the settings live', async () => {
    const { q, set, click } = await mount('desktop');
    expect(q('notify-where')?.textContent).toContain('saved on this computer');
    await set('notify-pause', (i) => { i.checked = true; });
    await click('notify-save');
    expect(q('notify-message')?.textContent).toBe('Saved.');
    expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.includes('savesphere.notify'))!)!)).toMatchObject({ pauseAll: true });
    await click('notify-test-in-app');
    expect(q('notify-preview-text')?.textContent).toBe('2 reminders are due');
    expect(q('notify-preview-reason')?.textContent).toContain('paused');
  });

  it('elsewhere it only says the settings are not available', async () => {
    const { q } = await mount('web');
    expect(q('notify-unavailable')).not.toBeNull();
    expect(q('notify-form')).toBeNull();
  });

  it('the stored document is kept closed: a prefs object with extra keys is read through the parser', async () => {
    const odd = prefsWith((p) => { p.pauseAll = true; }) as unknown as Record<string, unknown>;
    odd['extra'] = 'Quarterly Salary';
    const { q, port } = await mount('hub-web', createFakeNotifyPort(odd as never));
    expect(q<HTMLInputElement>('notify-pause')?.checked).toBe(true);
    await q('notify-save')!.click();
    expect(port.updatePreferences).not.toHaveBeenCalled();
  });
});

describe('desktop notifications on the Electron desktop (Milestone 1040)', () => {
  async function mountDesktop(status?: { supported: boolean; deniedCount: number; lastFiredAt?: string }) {
    TestBed.resetTestingModule();
    localStorage.clear();
    const savesphere = fakeSaveSphereBridge();
    if (status !== undefined) savesphere.setNotifyStatus({ desktopToast: status });
    TestBed.configureTestingModule({
      providers: [
        { provide: PlatformService, useValue: { hostKind: 'desktop' } },
        { provide: PLATFORM_BRIDGE, useValue: { get: () => fakeElectronBridge({ savesphere }) } },
        { provide: SAVESPHERE_NOTIFY_PORT, useValue: createUnavailableNotify() },
        { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() },
      ],
    });
    const fixture = TestBed.createComponent(SaveSphereNotificationSettings);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    await flush(fixture);
    const el = fixture.nativeElement as HTMLElement;
    return { savesphere, q: <T extends HTMLElement = HTMLElement>(id: string): T | null => el.querySelector<T>(`[data-testid="${id}"]`) };
  }

  it('is live on the desktop: no "later step" note, and the Agent was asked for its counters', async () => {
    const { q, savesphere } = await mountDesktop();
    expect(q('notify-note-desktop-toast')).toBeNull();
    expect(q('notify-channel-desktop-toast')).not.toBeNull();
    expect(savesphere.calls.some((c) => c.method === 'notifyStatus')).toBe(true);
    expect(q('notify-toast-status')).toBeNull();
  });

  it('says the system blocked desktop notifications and that the bell still has the reminders', async () => {
    const { q } = await mountDesktop({ supported: false, deniedCount: 2 });
    const line = q('notify-toast-status')!;
    expect(line.textContent).toContain('Desktop notifications are blocked by the system; reminders still appear in the bell.');
    expect(line.textContent).toContain('2 notifications were refused');
  });

  it('shows when the last desktop notification was shown', async () => {
    const { q } = await mountDesktop({ supported: true, deniedCount: 0, lastFiredAt: '2026-12-17T10:00:00.000Z' });
    expect(q('notify-toast-status')?.textContent).toContain('The last desktop notification was shown');
  });
});
