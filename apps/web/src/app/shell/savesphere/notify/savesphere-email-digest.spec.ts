import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { PlatformService } from '../../../core/platform/platform.service';
import { TASKS_ENVIRONMENT } from '../tasks/tasks.token';
import { fixedEnvironment } from '../tasks/testing/tasks-fixtures';
import { DIGEST_CONSENT_TEXT, DIGEST_FAILURE_WORDS, DIGEST_NEEDS_HUB } from './digest-view';
import { SaveSphereDigestStore } from './digest.store';
import { createUnavailableNotify } from './notify.adapter';
import { SAVESPHERE_NOTIFY_PORT } from './notify.token';
import { SaveSphereEmailDigest } from './savesphere-email-digest';
import { GMAIL_ID, GOOGLE_URL, GRAPH_ID, IMAP_ID, MS_URL, PENDING, createFakeDigestAdmin, digestState, refusal } from './testing/digest-fixtures';
import { createFakeNotifyPort } from './testing/notify-fixtures';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

async function mount(host: 'hub-web' | 'desktop' | 'web', fake = createFakeDigestAdmin()) {
  TestBed.resetTestingModule();
  const notifyPort = createFakeNotifyPort();
  TestBed.configureTestingModule({
    providers: [
      { provide: PlatformService, useValue: { hostKind: host } },
      { provide: HUB_ADMIN, useValue: host === 'hub-web' ? fake.admin : {} },
      { provide: SAVESPHERE_NOTIFY_PORT, useValue: host === 'hub-web' ? notifyPort : createUnavailableNotify() },
      { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() },
    ],
  });
  const fixture = TestBed.createComponent(SaveSphereEmailDigest);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  await flush(fixture);
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(id: string): T | null => el.querySelector<T>(`[data-testid="${id}"]`);
  const click = async (id: string): Promise<void> => {
    const button = q(id);
    expect(button, id).not.toBeNull();
    button!.click();
    await flush(fixture);
  };
  const set = async (id: string, patch: (input: HTMLInputElement) => void, event: 'change' | 'input' = 'change'): Promise<void> => {
    const input = q<HTMLInputElement>(id)!;
    expect(input, id).not.toBeNull();
    patch(input);
    input.dispatchEvent(new Event(event, { bubbles: true }));
    await flush(fixture);
  };
  return { fixture, el, q, click, set, admin: fake.admin, grant: fake.grant, notifyPort };
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('Settings > SaveSphere > Email digest (Milestone 1041)', () => {
  it('renders the state: schedule line with its zone, next and last send, the last outcome and the exact fixed text', async () => {
    const { q } = await mount('hub-web');
    expect(q('digest-schedule-line')?.textContent).toBe('Sent at 08:00 in Europe/London.');
    expect(q('digest-next')?.textContent).toMatch(/^Next send: .*(08:00|8:00)/);
    expect(q('digest-last')?.textContent).toMatch(/^Last send: /);
    expect(q('digest-outcome')?.textContent).toContain('Last digest sent');
    expect(q('digest-outcome')?.getAttribute('role')).toBe('status');
    expect(q('digest-disabled')).toBeNull();
    expect(q('digest')?.textContent).toContain('Example with sample numbers');
    const preview = q('digest-preview-text')!;
    expect(preview.tagName).toBe('PRE');
    expect(preview.textContent).toBe(digestState().preview.text);
    expect(q('digest-preview-subject')?.textContent).toBe(digestState().preview.subject);
    expect(q<HTMLInputElement>('digest-enabled')?.checked).toBe(true);
  });

  it('lists the accounts with their masked hint; the IMAP one is disabled with its note and cannot be allowed', async () => {
    const { q, el } = await mount('hub-web');
    expect(el.textContent).toContain('Gmail, a***@example.com');
    expect(el.textContent).toContain('Microsoft 365, b***@contoso.test');
    expect(q<HTMLInputElement>(`digest-account-${GMAIL_ID}`)?.disabled).toBe(false);
    expect(q<HTMLInputElement>(`digest-account-${GRAPH_ID}`)?.checked).toBe(true);
    expect(q<HTMLInputElement>(`digest-account-${IMAP_ID}`)?.disabled).toBe(true);
    expect(q(`digest-account-note-${IMAP_ID}`)?.textContent).toBe('IMAP connections cannot send email');
    expect(q(`digest-allow-${IMAP_ID}`)).toBeNull();
    expect(q(`digest-revoke-${IMAP_ID}`)).toBeNull();
    expect(q(`digest-allow-${GMAIL_ID}`)).not.toBeNull();
    expect(q(`digest-revoke-${GRAPH_ID}`)).not.toBeNull();
  });

  it('says what is left to do when no Hub address is set and will not let it be turned on', async () => {
    const { q } = await mount('hub-web', createFakeDigestAdmin(digestState({ hubUrlConfigured: false, schedule: { enabled: false, cadence: 'daily', time: '08:00', weekday: 1 }, disabledReason: 'no-hub-url' })));
    expect(q('digest-no-hub-url')?.textContent).toBe('Set up your Hub address first: the digest needs one link to your Hub.');
    expect(q<HTMLInputElement>('digest-enabled')?.disabled).toBe(true);
    expect(q('digest-disabled')?.textContent).toBe(DIGEST_FAILURE_WORDS['no-hub-url']);
  });

  it('saves the schedule and the account together, then reloads the notification preferences', async () => {
    const { q, set, click, admin, notifyPort } = await mount('hub-web');
    expect(q('digest-save')?.hasAttribute('disabled')).toBe(true);
    await set('digest-cadence', (i) => { i.value = 'weekly'; });
    expect(q('digest-weekday')).not.toBeNull();
    await set('digest-weekday', (i) => { i.value = '3'; });
    await set('digest-time', (i) => { i.value = '06:45'; }, 'input');
    expect(q('digest-schedule-line')?.textContent).toBe('Sent on Wednesday at 06:45 in Europe/London.');
    await set(`digest-account-${GMAIL_ID}`, (i) => { i.checked = true; });
    const before = notifyPort.preferences.mock.calls.length;
    await click('digest-save');
    expect(admin.updateSaveSphereDigest).toHaveBeenCalledWith({ enabled: true, cadence: 'weekly', time: '06:45', weekday: 3, accountId: GMAIL_ID });
    expect(q('digest-notice')?.textContent).toBe('Saved.');
    expect(q('digest-save')?.hasAttribute('disabled')).toBe(true);
    expect(notifyPort.preferences.mock.calls.length).toBeGreaterThan(before);
  });

  it('words a refused save by its closed reason and keeps the edit', async () => {
    const failing = createFakeDigestAdmin(undefined, { updateSaveSphereDigest: vi.fn(async () => { throw refusal('no-hub-url'); }) });
    const { q, set, click } = await mount('hub-web', failing);
    await set('digest-time', (i) => { i.value = '09:30'; }, 'input');
    await click('digest-save');
    expect(q('digest-notice')?.textContent).toBe(DIGEST_FAILURE_WORDS['no-hub-url']);
    expect(q('digest-save')?.hasAttribute('disabled')).toBe(false);
    expect(q<HTMLInputElement>('digest-time')?.value).toBe('09:30');
  });

  it('Allow sending shows the consent text first and starts nothing until the owner confirms', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { q, click, admin } = await mount('hub-web');
    await click(`digest-allow-${GMAIL_ID}`);
    expect(q('digest-consent-text')?.textContent).toBe(DIGEST_CONSENT_TEXT);
    expect(admin.startSaveSphereDigestConsent).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    await click('digest-consent-cancel');
    expect(q('digest-consent-confirm')).toBeNull();
    expect(admin.startSaveSphereDigestConsent).not.toHaveBeenCalled();
  });

  it('consent: confirm starts it, opens the provider in a new tab, polls, and shows granted when it is authorized', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const fake = createFakeDigestAdmin();
    const { q, click, admin, grant } = await mount('hub-web', fake);
    await click(`digest-allow-${GMAIL_ID}`);
    await click('digest-consent-continue');
    expect(admin.startSaveSphereDigestConsent).toHaveBeenCalledExactlyOnceWith(GMAIL_ID);
    expect(open).toHaveBeenCalledExactlyOnceWith(GOOGLE_URL, '_blank', 'noopener,noreferrer');
    expect(q('digest-consent-waiting')?.textContent).toContain('Gmail');
    expect(q('digest-consent-link')?.getAttribute('href')).toBe(GOOGLE_URL);
    expect(q('digest-consent-link')?.getAttribute('rel')).toBe('noopener noreferrer');
    await click('digest-consent-check');
    expect(admin.gmailConsentStatus).toHaveBeenCalledWith(PENDING);
    expect(q('digest-consent-result')).toBeNull();
    admin.gmailConsentStatus.mockResolvedValueOnce({ state: 'authorized', reason: null, connectionId: GMAIL_ID });
    grant(GMAIL_ID);
    await click('digest-consent-check');
    expect(q('digest-consent-result')?.textContent).toBe('Sending is allowed for this account.');
    expect(q(`digest-account-status-${GMAIL_ID}`)?.textContent).toBe('Sending allowed');
    expect(q(`digest-revoke-${GMAIL_ID}`)).not.toBeNull();
  });

  it('consent for Microsoft polls the Microsoft status call', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { click, admin, q } = await mount('hub-web', createFakeDigestAdmin(digestState({ accounts: digestState().accounts.map((a) => (a.id === GRAPH_ID ? { ...a, sendScopeGranted: false } : a)) })));
    await click(`digest-allow-${GRAPH_ID}`);
    await click('digest-consent-continue');
    expect(q('digest-consent-link')?.getAttribute('href')).toBe(MS_URL);
    await click('digest-consent-check');
    expect(admin.graphConsentStatus).toHaveBeenCalledWith(PENDING);
    expect(admin.gmailConsentStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['gmail', 'account-mismatch', 'different Google account'],
    ['gmail', 'scope-refused', 'permission to send was not granted'],
    ['gmail', 'declined', 'You declined the request'],
  ] as const)('consent failure (%s, %s) is worded in plain sentences', async (_provider, reason, words) => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { click, admin, q } = await mount('hub-web');
    await click(`digest-allow-${GMAIL_ID}`);
    await click('digest-consent-continue');
    admin.gmailConsentStatus.mockResolvedValueOnce({ state: 'failed', reason, connectionId: null });
    await click('digest-consent-check');
    expect(q('digest-consent-result')?.textContent).toContain(words);
    expect(q(`digest-allow-${GMAIL_ID}`)).not.toBeNull();
  });

  it('a Microsoft account mismatch and an expired consent are worded too', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const fake = createFakeDigestAdmin(digestState({ accounts: digestState().accounts.map((a) => (a.id === GRAPH_ID ? { ...a, sendScopeGranted: false } : a)) }));
    const { click, admin, q } = await mount('hub-web', fake);
    await click(`digest-allow-${GRAPH_ID}`);
    await click('digest-consent-continue');
    admin.graphConsentStatus.mockResolvedValueOnce({ state: 'failed', reason: 'account-mismatch', connectionId: null });
    await click('digest-consent-check');
    expect(q('digest-consent-result')?.textContent).toContain('different Microsoft account');
    await click(`digest-allow-${GRAPH_ID}`);
    await click('digest-consent-continue');
    admin.graphConsentStatus.mockResolvedValueOnce({ state: 'expired', reason: null, connectionId: null });
    await click('digest-consent-check');
    expect(q('digest-consent-result')?.textContent).toContain('ran out');
  });

  it('a refused consent start (step-up cancelled) opens nothing and says so', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const failing = createFakeDigestAdmin(undefined, { startSaveSphereDigestConsent: vi.fn(async () => { throw refusal('step-up-required'); }) });
    const { q, click } = await mount('hub-web', failing);
    await click(`digest-allow-${GMAIL_ID}`);
    await click('digest-consent-continue');
    expect(open).not.toHaveBeenCalled();
    expect(q('digest-notice')?.textContent).toContain('password was not confirmed');
    expect(q('digest-consent')).toBeNull();
  });

  it('never opens an address that is not https', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const bad = createFakeDigestAdmin(undefined, { startSaveSphereDigestConsent: vi.fn(async () => ({ provider: 'gmail', pendingId: PENDING, authorizationUrl: 'javascript:alert(1)', redirectUri: 'https://x.test/cb', expiresAt: '2099-01-01T00:00:00.000Z' })) });
    const { q, click } = await mount('hub-web', bad);
    await click(`digest-allow-${GMAIL_ID}`);
    await click('digest-consent-continue');
    expect(open).not.toHaveBeenCalled();
    expect(q('digest-notice')?.textContent).toContain('not a secure sign-in link');
  });

  it('Stop allowing sending revokes one account and tells the owner what is left at the provider', async () => {
    const { q, click, admin } = await mount('hub-web');
    expect(q('digest')?.textContent).toContain('app access page');
    await click(`digest-revoke-${GRAPH_ID}`);
    expect(admin.revokeSaveSphereDigest).toHaveBeenCalledExactlyOnceWith(GRAPH_ID);
    expect(q('digest-notice')?.textContent).toContain('Microsoft has no revoke call');
    expect(q('digest-notice')?.textContent).toContain('app access page');
  });

  it('Stop allowing sending on Google says that linking the account again for capture may be needed', async () => {
    const fake = createFakeDigestAdmin(digestState({ accounts: digestState().accounts.map((a) => (a.id === GMAIL_ID ? { ...a, sendScopeGranted: true } : a)) }));
    const { q, click, admin } = await mount('hub-web', fake);
    expect(q('digest')?.textContent).toContain('link the account again for capture');
    await click(`digest-revoke-${GMAIL_ID}`);
    expect(admin.revokeSaveSphereDigest).toHaveBeenCalledWith(GMAIL_ID);
    expect(q('digest-notice')?.textContent).toContain('Google was asked to revoke');
  });

  it('Send test digest now sends only when clicked and shows the result; a refusal is worded by its code', async () => {
    const { q, click, admin } = await mount('hub-web');
    expect(admin.sendSaveSphereDigestTest).not.toHaveBeenCalled();
    await click('digest-test');
    expect(admin.sendSaveSphereDigestTest).toHaveBeenCalledOnce();
    expect(q('digest-test-result')?.textContent).toContain('test digest was sent');
    admin.sendSaveSphereDigestTest.mockResolvedValueOnce({ sent: false, code: 'send-scope-missing', provider: null });
    await click('digest-test');
    expect(q('digest-test-result')?.textContent).toContain('DUDE-DevTools is not allowed to send from this account yet.');
    admin.sendSaveSphereDigestTest.mockRejectedValueOnce(refusal('imap-cannot-send'));
    await click('digest-test');
    expect(q('digest-test-result')?.textContent).toBe(DIGEST_FAILURE_WORDS['imap-cannot-send']);
  });

  it('the test button is off while no account is chosen', async () => {
    const { q } = await mount('hub-web', createFakeDigestAdmin(digestState({ accountId: null, schedule: { enabled: false, cadence: 'daily', time: '08:00', weekday: 1 } })));
    expect(q('digest-test')?.hasAttribute('disabled')).toBe(true);
  });

  it('shows the breaker\'s reason and the failed last outcome in status lines', async () => {
    const { q } = await mount('hub-web', createFakeDigestAdmin(digestState({ disabledReason: 'too-many-failures', lastOutcome: { at: '2026-12-17T08:00:00.000Z', outcome: 'failed', code: 'rejected' } })));
    expect(q('digest-disabled')?.textContent).toBe(DIGEST_FAILURE_WORDS['too-many-failures']);
    expect(q('digest-disabled')?.getAttribute('role')).toBe('status');
    expect(q('digest-outcome')?.textContent).toContain(DIGEST_FAILURE_WORDS['rejected']);
  });

  it('a failed read is one fixed sentence', async () => {
    const { q } = await mount('hub-web', createFakeDigestAdmin(undefined, { saveSphereDigest: vi.fn(async () => { throw refusal('network'); }) }));
    expect(q('digest-error')?.textContent).toContain('could not be reached');
    expect(q('digest-form')).toBeNull();
  });

  it.each(['desktop', 'web'] as const)('on the %s host it only says the digest needs the Hub and calls nothing', async (host) => {
    const { q, admin } = await mount(host);
    expect(q('digest-needs-hub')?.textContent).toBe(DIGEST_NEEDS_HUB);
    expect(q('digest-form')).toBeNull();
    expect(admin.saveSphereDigest).not.toHaveBeenCalled();
  });
});

describe('the digest consent polling (Milestone 1041)', () => {
  function storeFor(fake = createFakeDigestAdmin()) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: PlatformService, useValue: { hostKind: 'hub-web' } },
        { provide: HUB_ADMIN, useValue: fake.admin },
        { provide: SAVESPHERE_NOTIFY_PORT, useValue: createFakeNotifyPort() },
        { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() },
      ],
    });
    return { store: TestBed.inject(SaveSphereDigestStore), admin: fake.admin };
  }

  it('asks at a fixed interval until authorized, then stops', async () => {
    vi.useFakeTimers();
    const { store, admin } = storeFor();
    await store.load();
    await store.startConsent(GMAIL_ID);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(admin.gmailConsentStatus).toHaveBeenCalledTimes(2);
    admin.gmailConsentStatus.mockResolvedValueOnce({ state: 'authorized', reason: null, connectionId: GMAIL_ID });
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.consent()?.phase).toBe('granted');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(admin.gmailConsentStatus).toHaveBeenCalledTimes(3);
  });

  it('stops asking at the Hub\'s expiry and says the window ran out', async () => {
    vi.useFakeTimers();
    let now = new Date('2026-12-17T10:00:00.000Z');
    TestBed.resetTestingModule();
    const fake = createFakeDigestAdmin(undefined, {
      startSaveSphereDigestConsent: vi.fn(async () => ({ provider: 'gmail', pendingId: PENDING, authorizationUrl: GOOGLE_URL, redirectUri: 'https://x.test/cb', expiresAt: '2026-12-17T10:00:07.000Z' })),
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: PlatformService, useValue: { hostKind: 'hub-web' } },
        { provide: HUB_ADMIN, useValue: fake.admin },
        { provide: SAVESPHERE_NOTIFY_PORT, useValue: createFakeNotifyPort() },
        { provide: TASKS_ENVIRONMENT, useValue: { now: () => now, timeZone: 'UTC' } },
      ],
    });
    const store = TestBed.inject(SaveSphereDigestStore);
    await store.startConsent(GMAIL_ID);
    now = new Date('2026-12-17T10:00:03.000Z');
    await vi.advanceTimersByTimeAsync(3000);
    expect(fake.admin.gmailConsentStatus).toHaveBeenCalledTimes(1);
    now = new Date('2026-12-17T10:00:09.000Z');
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.consent()?.phase).toBe('failed');
    expect(store.consent()?.message).toContain('ran out');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fake.admin.gmailConsentStatus).toHaveBeenCalledTimes(1);
  });

  it('stops asking when the store is destroyed', async () => {
    vi.useFakeTimers();
    const { store, admin } = storeFor();
    await store.startConsent(GMAIL_ID);
    TestBed.resetTestingModule();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(admin.gmailConsentStatus).not.toHaveBeenCalled();
  });

  it('keeps asking after a failed check', async () => {
    vi.useFakeTimers();
    const { store, admin } = storeFor();
    await store.startConsent(GMAIL_ID);
    admin.gmailConsentStatus.mockRejectedValueOnce(refusal('network'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.consent()?.phase).toBe('waiting');
    await vi.advanceTimersByTimeAsync(3000);
    expect(admin.gmailConsentStatus).toHaveBeenCalledTimes(2);
  });
});
