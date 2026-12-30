import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import type { PresenceEntry } from '@dude-devtools/contracts/hub';
import { HubAdminError, type HubAdminPort } from '../../../core/hub/hub-admin.port';
import { HUB_EVENTS, HubEventsFeed } from '../../../core/hub-events/hub-events.port';
import { HUB_REFETCH_DEBOUNCE_MS } from '../../../core/hub-events/refetch-on-hub-change';
import { DevicesSettings } from './devices-settings';
import { buttonWithText, configureHubTest, createTestPort, device, settle, typeInto } from './hub/testing/hub-test-port';

const PASSWORD = 'correct horse battery';
const LIST = [
  device('0190aaaa-0000-7000-8000-000000000001', 'This PC', { current: true, lastSeenAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), online: true, recoveryTrusted: true }),
  device('0190aaaa-0000-7000-8000-000000000002', 'Phone browser', { kind: 'browser', platform: 'web', lastSeenAt: null }),
  device('0190aaaa-0000-7000-8000-000000000003', 'Old laptop', { revokedAt: '2026-02-01T00:00:00.000Z' }),
  device('0190aaaa-0000-7000-8000-000000000004', 'Gone laptop', { unenrolledAt: '2026-02-01T00:00:00.000Z' }),
  device('0190aaaa-0000-7000-8000-000000000005', 'Work PC'),
];
const text = (el: HTMLElement, id: string): string => el.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? '';

async function mount(overrides: Partial<HubAdminPort> = {}, host: 'desktop' | 'hub-web' = 'desktop', signedIn = true) {
  const test = createTestPort({ listDevices: async () => LIST, ...overrides });
  configureHubTest(test.port, host);
  const fixture = TestBed.createComponent(DevicesSettings);
  fixture.detectChanges();
  await settle(fixture);
  const el = fixture.nativeElement as HTMLElement;
  if (signedIn && el.querySelector('[data-testid="owner-gate"]')) {
    typeInto(el.querySelector('#owner-gate-password') as HTMLInputElement, PASSWORD);
    await settle(fixture);
    buttonWithText(el, 'Sign in').click();
    await settle(fixture);
  }
  return { ...test, fixture, el };
}
const row = (el: HTMLElement, index: number): HTMLElement => el.querySelectorAll('[data-testid="device-table"] tbody tr')[index] as HTMLElement;

const PHONE_ID = '0190aaaa-0000-7000-8000-000000000006';
const PRESENCE_LIST = [
  ...LIST.slice(0, 2),
  device(PHONE_ID, 'Pixel', { platform: 'android', online: true }),
];

describe('DevicesSettings', () => {
  it('is behind the owner gate and loads nothing until signed in', async () => {
    const { el, port } = await mount({}, 'desktop', false);
    expect(el.querySelector('[data-testid="owner-gate"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="devices"]')).toBeNull();
    expect(port.listDevices).not.toHaveBeenCalled();
  });

  it('shows a wrong-password error with the gate still up', async () => {
    const { fixture, el } = await mount({}, 'desktop', false);
    typeInto(el.querySelector('#owner-gate-password') as HTMLInputElement, 'nope');
    await settle(fixture);
    buttonWithText(el, 'Sign in').click();
    await settle(fixture);
    expect(text(el, 'owner-error')).toContain('incorrect');
    expect(el.querySelector('[data-testid="devices"]')).toBeNull();
  });

  it('tells a locked owner when to retry', async () => {
    const { fixture, el } = await mount(
      { ownerSignIn: async () => { throw new HubAdminError('locked', 'Too many attempts.', 30_000); } },
      'desktop',
      false,
    );
    typeInto(el.querySelector('#owner-gate-password') as HTMLInputElement, 'x');
    await settle(fixture);
    buttonWithText(el, 'Sign in').click();
    await settle(fixture);
    expect(text(el, 'owner-error')).toContain('Try again in 30 seconds');
  });

  it('renders the dense table with tags, status text and relative last-seen', async () => {
    const { el } = await mount();
    expect(el.querySelectorAll('[data-testid="device-table"] tbody tr').length).toBe(5);
    expect(row(el, 0).textContent).toContain('This device');
    expect(row(el, 0).textContent).toContain('Online');
    expect(row(el, 0).textContent).toContain('2 h ago');
    expect(row(el, 0).textContent).toContain('Recovery-trusted');
    expect(row(el, 1).textContent).toContain('Offline');
    expect(row(el, 1).textContent).toContain('Never');
    expect(row(el, 2).textContent).toContain('Revoked');
    expect(row(el, 3).textContent).toContain('Unenrolled');
  });

  it('does not offer recovery trust for web or revoked devices, nor revoke for an already revoked one', async () => {
    const { el } = await mount();
    expect(row(el, 0).textContent).toContain('Remove recovery trust');
    expect(row(el, 1).textContent).not.toContain('recovery');
    expect(row(el, 2).textContent).not.toContain('recovery');
    expect(row(el, 2).textContent).not.toContain('Revoke…');
    expect(row(el, 1).textContent).toContain('Revoke…');
  });

  it('falls back to the gate when the owner session expires mid-session', async () => {
    let calls = 0;
    const { fixture, el } = await mount({
      listDevices: async () => {
        if (++calls > 1) throw new HubAdminError('owner-session-expired', 'expired');
        return LIST;
      },
    });
    buttonWithText(el, 'Refresh').click();
    await settle(fixture);
    expect(el.querySelector('[data-testid="owner-gate"]')).not.toBeNull();
    expect(text(el, 'owner-error')).toContain('expired');
    expect(el.querySelector('[data-testid="devices"]')).toBeNull();
  });

  it('on the Hub web build the cookie session is already signed in, so no gate shows', async () => {
    const { el } = await mount({ ownerStatus: async () => ({ signedIn: true, ownerDisplayName: 'Alex', expiresAt: null }) }, 'hub-web');
    expect(el.querySelector('[data-testid="owner-gate"]')).toBeNull();
    expect(el.querySelector('[data-testid="device-table"]')).not.toBeNull();
  });

  it('refreshes the list when a status event arrives', async () => {
    const { fixture, port, emit } = await mount();
    const before = port.listDevices.mock.calls.length;
    emit({ enrollmentState: 'enrolled', hubUrl: null, environmentId: null, hubInstanceId: null, hubVersion: null, reachable: true });
    await settle(fixture);
    expect(port.listDevices.mock.calls.length).toBe(before + 1);
  });

  it('shows the Pair this desktop hint only when the setup page asked for it', async () => {
    const without = await mount();
    expect(without.el.querySelector('[data-testid="pair-desktop-hint"]')).toBeNull();
    TestBed.resetTestingModule();
    const test = createTestPort({ listDevices: async () => LIST, ownerStatus: async () => ({ signedIn: true, ownerDisplayName: 'Alex', expiresAt: null }) });
    configureHubTest(test.port, 'hub-web');
    TestBed.configureTestingModule({ providers: [{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({ hint: 'pair-desktop' }) } } }] });
    const fixture = TestBed.createComponent(DevicesSettings);
    fixture.detectChanges();
    await settle(fixture);
    const hint = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="pair-desktop-hint"]');
    expect(hint?.textContent).toContain('Settings � Environment & Hub � Connect to a Hub');
    expect(hint?.textContent).toContain('paste the pairing string');
  });

  describe('sync stats', () => {
    const stat = (deviceId: string, extra: Record<string, unknown> = {}) => ({ deviceId, kind: 'desktop' as const, paused: false, cursor: 5, lag: 0, lastPushAt: null, lastPullAt: null, quarantined: 0, conflicts: 0, pending: 0, ...extra });
    const summary = (devices: ReturnType<typeof stat>[]) => ({
      floor: 0, headRevision: 5, retentionDays: 90, devices,
      counts: { settings: 0, favorites: 0, pipelines: 0, projects: 0, workspaces: 0, home: 0, usage: 0, 'workspace-layout': 0, scratchpad: 0 },
    });

    it('shows last sync, lag and attention badges, and never synced for devices without state', async () => {
      const recent = new Date(Date.now() - 10 * 60_000).toISOString();
      const older = new Date(Date.now() - 3 * 3_600_000).toISOString();
      const { el } = await mount({
        syncSummary: async () => summary([
          stat(LIST[0].deviceId, { lastPushAt: older, lastPullAt: recent, lag: 4, quarantined: 2, conflicts: 1, pending: 3 }),
          stat(LIST[4].deviceId),
        ]),
      });
      const mine = el.querySelector(`[data-testid="device-sync-${LIST[0].deviceId}"]`) as HTMLElement;
      expect(mine.querySelector('[data-testid="sync-last"]')?.textContent).toContain('10 min ago');
      expect(mine.querySelector('[data-testid="sync-lag"]')?.textContent).toContain('4 behind');
      expect(mine.querySelector('[data-testid="sync-quarantined"]')?.textContent).toContain('2 quarantined');
      expect(mine.querySelector('[data-testid="sync-conflicts"]')?.textContent).toContain('1 conflicts');
      expect(mine.querySelector('[data-testid="sync-pending"]')?.textContent).toContain('3 pending');
      const never = (id: string) => el.querySelector(`[data-testid="device-sync-${id}"] [data-testid="sync-never"]`);
      expect(never(LIST[1].deviceId)?.textContent).toContain('Never synced');
      expect(never(LIST[4].deviceId)).not.toBeNull();
    });

    it('shows up to date with no badges when the device is caught up', async () => {
      const { el } = await mount({ syncSummary: async () => summary([stat(LIST[0].deviceId, { lastPullAt: new Date().toISOString() })]) });
      const cell = el.querySelector(`[data-testid="device-sync-${LIST[0].deviceId}"]`) as HTMLElement;
      expect(cell.querySelector('[data-testid="sync-lag"]')?.textContent).toContain('up to date');
      expect(cell.querySelector('[data-testid="sync-quarantined"]')).toBeNull();
      expect(cell.querySelector('[data-testid="sync-pending"]')).toBeNull();
    });

    it('reports a summary failure inline and keeps the device list', async () => {
      const { el } = await mount({ syncSummary: async () => { throw new HubAdminError('not-found', 'No such route.'); } });
      expect(text(el, 'sync-error')).toContain('No such route');
      expect(el.querySelectorAll('[data-testid="device-table"] tbody tr')).toHaveLength(LIST.length);
      expect(el.querySelector(`[data-testid="device-sync-${LIST[0].deviceId}"] [data-testid="sync-unknown"]`)).not.toBeNull();
    });
  });

  describe('pairing', () => {
    it('shows the string, the separate code, the countdown and a QR frame', async () => {
      const { fixture, el, port } = await mount();
      buttonWithText(el, 'Pair a device').click();
      await settle(fixture);
      expect(port.createPairingCode).toHaveBeenCalledOnce();
      expect(text(el, 'pairing-string')).toContain('dude-pair:v1:');
      expect(text(el, 'pairing-code')).toBe('ABCD-2345');
      expect(text(el, 'pairing-countdown')).toMatch(/Expires in \d+:\d\d/);
      expect(text(el, 'pairing-panel')).toContain('Settings › Environment & Hub › Connect to a Hub');
    });

    it('once expired hides the secrets and offers a new code', async () => {
      const past = { pairingCode: 'ABCD-2345', pairingString: 'dude-pair:v1:hub.local:47600:ABCD2345:' + 'A'.repeat(43), expiresAt: new Date(Date.now() - 1000).toISOString(), hubUrl: 'u', spkiSha256: 'A'.repeat(43) };
      const { fixture, el, port } = await mount({ createPairingCode: async () => past });
      buttonWithText(el, 'Pair a device').click();
      await settle(fixture);
      expect(text(el, 'pairing-expired')).toContain('expired');
      expect(el.querySelector('[data-testid="pairing-string"]')).toBeNull();
      expect(el.querySelector('[data-testid="pairing-code"]')).toBeNull();
      buttonWithText(el, 'Create a new code').click();
      await settle(fixture);
      expect(port.createPairingCode).toHaveBeenCalledTimes(2);
    });
  });

  describe('re-pair after a Hub restore', () => {
    const RESTORED = '0190aaaa-0000-7000-8000-000000000006';
    const WITH_RESTORED = [
      ...LIST,
      device(RESTORED, 'Restored PC', { needsRePair: true }),
      device('0190aaaa-0000-7000-8000-000000000007', 'Restored and revoked', { needsRePair: true, revokedAt: '2026-02-01T00:00:00.000Z' }),
      device('0190aaaa-0000-7000-8000-000000000008', 'Fine PC', { needsRePair: false }),
    ];
    const restoredRow = (el: HTMLElement): HTMLElement => el.querySelector(`[data-testid="device-row-${RESTORED}"]`) as HTMLElement;

    it('badges only a device that needs re-pair and offers the code action only there', async () => {
      const { el } = await mount({ listDevices: async () => WITH_RESTORED });
      expect(el.querySelectorAll('[data-testid="needs-re-pair"]')).toHaveLength(1);
      expect(restoredRow(el).textContent).toContain('Needs re-pair');
      expect(restoredRow(el).textContent).toContain('This device was paired before the Hub was restored. Create a one-time code, then enter it in that device\'s Settings > Environment & Hub > Reconnect. Its local data and pending changes are kept.');
      expect(Array.from(el.querySelectorAll('button')).filter((b) => b.textContent?.trim() === 'Create re-pair code')).toHaveLength(1);
      expect(restoredRow(el).querySelector('button[aria-label="Create re-pair code for Restored PC"]')).not.toBeNull();
      expect(restoredRow(el).textContent).toContain('Rename');
      expect(restoredRow(el).textContent).toContain('Revoke…');
      expect(row(el, 0).textContent).not.toContain('Needs re-pair');
    });

    it('creates a code bound to that device, shows the reconnect instructions and repeats it on renew', async () => {
      const { fixture, el, port } = await mount({ listDevices: async () => WITH_RESTORED });
      buttonWithText(el, 'Create re-pair code').click();
      await settle(fixture);
      expect(port.createPairingCode).toHaveBeenCalledExactlyOnceWith(undefined, { reattachDeviceId: RESTORED });
      expect(text(el, 'pairing-string')).toContain('dude-pair:v1:');
      expect(text(el, 'pairing-reattach')).toContain('Restored PC');
      expect(text(el, 'pairing-reattach')).toContain('Settings › Environment & Hub › Reconnect');
      expect(el.textContent).not.toContain('Connect to a Hub');
      buttonWithText(el, 'Create a new code').click();
      await settle(fixture);
      expect(port.createPairingCode).toHaveBeenCalledTimes(2);
      expect(port.createPairingCode).toHaveBeenLastCalledWith(undefined, { reattachDeviceId: RESTORED });
    });

    it('leaves an ordinary pairing code unchanged and drops the re-pair target', async () => {
      const { fixture, el, port } = await mount({ listDevices: async () => WITH_RESTORED });
      buttonWithText(el, 'Create re-pair code').click();
      await settle(fixture);
      buttonWithText(el, 'Pair a device').click();
      await settle(fixture);
      expect(port.createPairingCode).toHaveBeenLastCalledWith();
      expect(el.querySelector('[data-testid="pairing-reattach"]')).toBeNull();
      expect(text(el, 'pairing-panel')).toContain('Connect to a Hub');
    });

    it('shows nothing when the step-up prompt is cancelled or the Hub refuses', async () => {
      const { fixture, el } = await mount({
        listDevices: async () => WITH_RESTORED,
        createPairingCode: async () => { throw new HubAdminError('step-up-required', 'Password confirmation was cancelled.'); },
      });
      buttonWithText(el, 'Create re-pair code').click();
      await settle(fixture);
      expect(text(el, 'action-error')).toContain('Password confirmation was cancelled.');
      expect(el.querySelector('[data-testid="pairing-panel"]')).toBeNull();
    });
  });

  describe('rename', () => {
    it('validates 1 to 64 characters without control characters', async () => {
      const { fixture, el, port } = await mount();
      buttonWithText(el, 'Rename').click();
      await settle(fixture);
      const field = el.querySelector('input[aria-label^="New name"]') as HTMLInputElement;
      typeInto(field, '   ');
      await settle(fixture);
      expect(text(el, 'name-error')).toContain('empty');
      expect(buttonWithText(el, 'Save name').disabled).toBe(true);
      typeInto(field, 'x'.repeat(65));
      await settle(fixture);
      expect(text(el, 'name-error')).toContain('64');
      typeInto(field, 'bad\u0007name');
      await settle(fixture);
      expect(text(el, 'name-error')).toContain('control');
      expect(port.renameDevice).not.toHaveBeenCalled();
    });

    it('saves a valid name through the port', async () => {
      const { fixture, el, port } = await mount({ renameDevice: async (id, name) => ({ ...LIST[0], deviceId: id, displayName: name }) });
      buttonWithText(el, 'Rename').click();
      await settle(fixture);
      typeInto(el.querySelector('input[aria-label^="New name"]') as HTMLInputElement, '  Desk  ');
      await settle(fixture);
      buttonWithText(el, 'Save name').click();
      await settle(fixture);
      expect(port.renameDevice).toHaveBeenCalledWith(LIST[0].deviceId, 'Desk');
      expect(text(el, 'device-name')).toBe('Desk');
    });
  });

  describe('recovery trust', () => {
    it('asks for the owner password every time and explains what trusted means', async () => {
      const { fixture, el, port } = await mount();
      buttonWithText(el, 'Remove recovery trust').click();
      await settle(fixture);
      expect(port.setRecoveryTrust).not.toHaveBeenCalled();
      expect(text(el, 'trust-prompt')).toContain('no longer be able to reset the owner password');
      expect(buttonWithText(el, 'Remove trust').disabled).toBe(true);
      typeInto(el.querySelector('#trust-password') as HTMLInputElement, PASSWORD);
      await settle(fixture);
      buttonWithText(el, 'Remove trust').click();
      await settle(fixture);
      expect(port.setRecoveryTrust).toHaveBeenCalledExactlyOnceWith(LIST[0].deviceId, PASSWORD, false);
      expect(el.querySelector('[data-testid="trust-prompt"]')).toBeNull();
      expect(row(el, 0).textContent).not.toContain('Recovery-trusted');
    });

    it('describes trusting and keeps the prompt open on a wrong password', async () => {
      const { fixture, el, port } = await mount();
      buttonWithText(el, 'Trust for recovery').click();
      await settle(fixture);
      expect(text(el, 'trust-prompt')).toContain('may reset the owner password after Windows confirms');
      typeInto(el.querySelector('#trust-password') as HTMLInputElement, 'wrong');
      await settle(fixture);
      buttonWithText(el, 'Trust this device').click();
      await settle(fixture);
      expect(port.setRecoveryTrust).toHaveBeenCalledWith(LIST[4].deviceId, 'wrong', true);
      expect(text(el, 'action-error')).toContain('incorrect');
      expect(el.querySelector('[data-testid="trust-prompt"]')).not.toBeNull();
      expect((el.querySelector('#trust-password') as HTMLInputElement).value).toBe('');
    });
  });

  describe('notification-reader grant (PD-110)', () => {
    const PHONE = '0190aaaa-0000-7000-8000-000000000006';
    const GRANT_LIST = [...LIST, device(PHONE, 'Pixel', { platform: 'android' })];
    const switchFor = (el: HTMLElement, id: string) => el.querySelector(`[data-testid="notifications-access-${id}"]`) as HTMLInputElement | null;

    it('offers the switch on active desktop rows only, with the one-line explanation', async () => {
      const { el } = await mount({ listDevices: async () => GRANT_LIST });
      expect(switchFor(el, LIST[0]!.deviceId)).not.toBeNull();
      expect(switchFor(el, LIST[4]!.deviceId)).not.toBeNull();
      for (const hidden of [LIST[1]!, LIST[2]!, LIST[3]!]) expect(switchFor(el, hidden.deviceId), hidden.displayName).toBeNull();
      expect(switchFor(el, PHONE)).toBeNull();
      expect(text(el, 'notifications-access-note')).toContain('without signing in; it can only read and dismiss them');
    });

    it('shows the current grant and tags a reader', async () => {
      const { el } = await mount({ listDevices: async () => [LIST[0]!, { ...LIST[4]!, notificationsAccess: true }] });
      expect(switchFor(el, LIST[0]!.deviceId)!.checked).toBe(false);
      expect(switchFor(el, LIST[4]!.deviceId)!.checked).toBe(true);
      expect(row(el, 1).querySelector('[data-testid="notification-reader-tag"]')).not.toBeNull();
      expect(row(el, 0).querySelector('[data-testid="notification-reader-tag"]')).toBeNull();
    });

    it('grants through the port and reflects the answer', async () => {
      const { fixture, el, port } = await mount({ setNotificationsAccess: async (id, enabled) => ({ ...LIST[4]!, deviceId: id, notificationsAccess: enabled }) });
      const box = switchFor(el, LIST[4]!.deviceId)!;
      box.click();
      await settle(fixture);
      expect(port.setNotificationsAccess).toHaveBeenCalledExactlyOnceWith(LIST[4]!.deviceId, true);
      expect(switchFor(el, LIST[4]!.deviceId)!.checked).toBe(true);
      expect(text(el, 'message')).toContain('can now read Hub notifications');
      switchFor(el, LIST[4]!.deviceId)!.click();
      await settle(fixture);
      expect(port.setNotificationsAccess).toHaveBeenLastCalledWith(LIST[4]!.deviceId, false);
      expect(text(el, 'message')).toContain('can no longer read');
    });

    it('puts the switch back and says why when the step-up prompt is cancelled or the Hub refuses', async () => {
      const { fixture, el, port } = await mount({ setNotificationsAccess: async () => { throw new HubAdminError('step-up-required', 'Password confirmation was cancelled.'); } });
      switchFor(el, LIST[4]!.deviceId)!.click();
      await settle(fixture);
      expect(port.setNotificationsAccess).toHaveBeenCalledOnce();
      expect(text(el, 'action-error')).toContain('Password confirmation was cancelled.');
      expect(switchFor(el, LIST[4]!.deviceId)!.checked).toBe(false);
    });
  });

  describe('presence (PD-108)', () => {
    const entries: PresenceEntry[] = [
      { deviceId: LIST[0]!.deviceId, online: true, activity: { kind: 'tool', id: 'base64' } },
      { deviceId: PHONE_ID, online: true, activity: { kind: 'destination', id: 'settings' } },
      { deviceId: LIST[1]!.deviceId, online: false, activity: { kind: 'tool', id: 'base64' } },
    ];

    it('labels an Android device as Android', async () => {
      const { el } = await mount({ listDevices: async () => PRESENCE_LIST });
      expect(row(el, 2).querySelector('[data-testid="device-platform"]')?.textContent?.trim()).toBe('Android');
      expect(row(el, 0).querySelector('[data-testid="device-platform"]')?.textContent?.trim()).toBe('Windows');
    });

    it('shows what an online device is using, by registry name, and a destination label for shell pages', async () => {
      const { el } = await mount({ listDevices: async () => PRESENCE_LIST, presence: async () => ({ entries }) });
      expect(text(el, 'device-activity-' + LIST[0]!.deviceId)).toBe('Using Base64 Encoder / Decoder');
      expect(text(el, 'device-activity-' + PHONE_ID)).toBe('Viewing Settings');
    });

    it('shows no activity line for an offline device even if the Hub still held one', async () => {
      const { el } = await mount({ listDevices: async () => PRESENCE_LIST, presence: async () => ({ entries }) });
      expect(el.querySelector('[data-testid="device-activity-' + LIST[1]!.deviceId + '"]')).toBeNull();
    });

    it('keeps the list when presence cannot be loaded', async () => {
      const { el } = await mount({ presence: async () => { throw new HubAdminError('not-found', 'No such route.'); } });
      expect(el.querySelectorAll('[data-testid="device-table"] tbody tr').length).toBe(5);
      expect(el.querySelector('[data-testid^="device-activity-"]')).toBeNull();
      expect(el.querySelector('[data-testid="load-error"]')).toBeNull();
    });

    it('applies a live presence change on the Hub web build without a refresh', async () => {
      let push: ((entry: PresenceEntry) => void) | undefined;
      const { fixture, el } = await mount({
        listDevices: async () => PRESENCE_LIST,
        presence: async () => ({ entries: [] }),
        onPresenceChanged: (cb) => { push = cb; return () => undefined; },
      }, 'hub-web');
      expect(el.querySelector('[data-testid^="device-activity-"]')).toBeNull();
      push!(entries[1]!);
      await settle(fixture);
      expect(text(el, 'device-activity-' + PHONE_ID)).toBe('Viewing Settings');
      push!({ deviceId: PHONE_ID, online: false, activity: null });
      await settle(fixture);
      expect(el.querySelector('[data-testid="device-activity-' + PHONE_ID + '"]')).toBeNull();
      expect(row(el, 2).textContent).toContain('Offline');
    });
  });

  describe('live refetch (PD-113)', () => {
    /** Delivers events on the fake clock, then lets the real one settle the refetch. */
    const fire = async (fixture: Parameters<typeof settle>[0], ...topics: string[]): Promise<void> => {
      vi.useFakeTimers();
      try {
        const feed = TestBed.inject(HUB_EVENTS) as HubEventsFeed;
        for (const topic of topics) feed.notify(topic);
        vi.advanceTimersByTime(HUB_REFETCH_DEBOUNCE_MS);
      } finally {
        vi.useRealTimers();
      }
      await settle(fixture);
    };

    it('refetches the list once for a burst of devices events', async () => {
      const renamed = [...LIST.slice(0, 4), device('0190aaaa-0000-7000-8000-000000000005', 'Work PC (renamed)')];
      let next = LIST;
      const { fixture, el, port } = await mount({ listDevices: async () => next }, 'hub-web');
      expect(port.listDevices).toHaveBeenCalledTimes(1);
      next = renamed;
      await fire(fixture, 'devices', 'devices', 'devices', 'devices');
      expect(port.listDevices).toHaveBeenCalledTimes(2);
      expect(row(el, 4).textContent).toContain('Work PC (renamed)');
    });

    it('refetches only the sync stats for a sync event, and nothing for other topics', async () => {
      const { fixture, port } = await mount({}, 'hub-web');
      const before = { devices: port.listDevices.mock.calls.length, sync: port.syncSummary.mock.calls.length };
      await fire(fixture, 'backup', 'alerts', 'diagnostics', 'jobs');
      expect(port.listDevices.mock.calls.length).toBe(before.devices);
      expect(port.syncSummary.mock.calls.length).toBe(before.sync);
      await fire(fixture, 'sync', 'sync');
      expect(port.listDevices.mock.calls.length).toBe(before.devices);
      expect(port.syncSummary.mock.calls.length).toBe(before.sync + 1);
    });

    it('does not refetch while the owner gate is up', async () => {
      const { fixture, port } = await mount({}, 'hub-web', false);
      await fire(fixture, 'devices');
      expect(port.listDevices).not.toHaveBeenCalled();
    });

    it('keeps a rename in progress through a refetch', async () => {
      const { fixture, el } = await mount({}, 'hub-web');
      buttonWithText(el, 'Rename').click();
      await settle(fixture);
      const field = el.querySelector('input[type="text"]') as HTMLInputElement;
      typeInto(field, 'Typing');
      await settle(fixture);
      await fire(fixture, 'devices');
      expect((el.querySelector('input[type="text"]') as HTMLInputElement).value).toBe('Typing');
    });
  });
});

describe('DevicesSettings phone sign-ins (PD-283)', () => {
  const SIGN_IN = { credentialId: 'cred-1', deviceId: LIST[0]!.deviceId, deviceName: 'S25 Ultra', createdAt: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-31T00:00:00.000Z', lastUsedAt: null };

  it('lists a signed-in phone and signs it out only after confirming', async () => {
    let live = [SIGN_IN];
    let revoked: string | null = null;
    const { fixture, el } = await mount({ listPhoneSignIns: async () => live, revokePhoneSignIn: async (id) => { revoked = id; live = []; return { ok: true }; } }, 'hub-web');
    expect(text(el, 'phone-sign-in-cred-1')).toContain('S25 Ultra');
    buttonWithText(el, 'Sign out…').click();
    await settle(fixture);
    expect(revoked).toBeNull();
    buttonWithText(el, 'Confirm sign out S25 Ultra').click();
    await settle(fixture);
    expect(revoked).toBe('cred-1');
    expect(el.querySelector('[data-testid="phone-sign-ins"]')).toBeNull();
  });

  it('shows nothing where the port has no phone sign-ins (desktop)', async () => {
    const { el } = await mount();
    expect(el.querySelector('[data-testid="phone-sign-ins"]')).toBeNull();
  });
});
