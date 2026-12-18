import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { DigestSendProvider, GmailConsentFailure, GraphConsentFailure, SaveSphereDigestState, SaveSphereDigestUpdate } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { PlatformService } from '../../../core/platform/platform.service';
import { CONSENT_POLL_INTERVAL_MS, gmailConsentFailureWords, graphConsentFailureWords, isSafeConsentUrl } from '../../../core/savesphere/savesphere-mail-connections';
import { TASKS_ENVIRONMENT } from '../tasks/tasks.token';
import {
  CONSENT_EXPIRED_TEXT, CONSENT_GRANTED_TEXT, CONSENT_MAX_WAIT_MS, CONSENT_SEND_REFUSED_TEXT, DIGEST_NEEDS_HUB, digestErrorWords, revokeNote, testResultLine,
} from './digest-view';
import { SaveSphereNotifyStore } from './notify.store';

export type DigestStatus = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';
export type DigestBusy = 'save' | 'test' | 'consent' | 'revoke' | null;

/** A send consent in progress: the owner approves in the provider's tab and the store asks the Hub where it stands. */
export interface DigestConsent {
  readonly connectionId: string;
  readonly provider: DigestSendProvider;
  readonly pendingId: string;
  readonly url: string;
  readonly phase: 'waiting' | 'granted' | 'failed';
  readonly message: string | null;
  /** Epoch ms after which the store stops asking. */
  readonly until: number;
}

export interface DigestNotice {
  readonly tone: 'ok' | 'error';
  readonly text: string;
}

/**
 * The email digest state (32-SS5, Milestone 1041; PD-260), Hub web only: the Hub's digest document read and written through the optional `HubAdminPort` members (never an api-client call from a component). Provided in
 * root but only injected by the lazy settings component. A consent start needs step-up (the adapter prompts); the store then polls the EXISTING connector consent-status call of that provider (Gmail or Microsoft) at a fixed
 * interval until it is authorized, failed or expired, and stops at the Hub's expiry (or a hard ten-minute bound) and when the component goes away. Nothing here holds an address, a token or item text: only the Hub's masked
 * hint and closed codes, and every sentence shown comes from `digest-view.ts`.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereDigestStore {
  private readonly admin = inject(HUB_ADMIN);
  private readonly env = inject(TASKS_ENVIRONMENT);
  private readonly notify = inject(SaveSphereNotifyStore);
  private timer: ReturnType<typeof setInterval> | undefined;
  private checking = false;
  private request = 0;

  readonly hubWeb = inject(PlatformService).hostKind === 'hub-web';
  /** True when this host's port can read the digest (Hub web with the digest members). */
  readonly available = this.hubWeb && this.admin.saveSphereDigest !== undefined && this.admin.updateSaveSphereDigest !== undefined;
  readonly needsHubText = DIGEST_NEEDS_HUB;

  private readonly stateSignal = signal<SaveSphereDigestState | null>(null);
  private readonly statusSignal = signal<DigestStatus>(this.available ? 'idle' : 'unavailable');
  private readonly busySignal = signal<DigestBusy>(null);
  private readonly noticeSignal = signal<DigestNotice | null>(null);
  private readonly testSignal = signal<DigestNotice | null>(null);
  private readonly consentSignal = signal<DigestConsent | null>(null);

  readonly state = this.stateSignal.asReadonly();
  readonly status = this.statusSignal.asReadonly();
  readonly busy = this.busySignal.asReadonly();
  /** The result of the last save, consent or revoke (a polite live region). */
  readonly notice = this.noticeSignal.asReadonly();
  /** The result of the last test send. */
  readonly testResult = this.testSignal.asReadonly();
  readonly consent = this.consentSignal.asReadonly();
  readonly working = computed(() => this.busySignal() !== null);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopPolling());
  }

  async load(): Promise<void> {
    if (!this.available) return;
    const request = ++this.request;
    if (this.statusSignal() !== 'ready') this.statusSignal.set('loading');
    try {
      const state = await this.admin.saveSphereDigest!();
      if (request !== this.request) return;
      this.stateSignal.set(state);
      this.statusSignal.set('ready');
    } catch (error) {
      if (request !== this.request) return;
      this.noticeSignal.set({ tone: 'error', text: digestErrorWords(codeOf(error)) });
      if (this.statusSignal() !== 'ready') this.statusSignal.set('error');
    }
  }

  /** Saves the schedule and the account. After a save the notification preferences are reloaded (the Hub keeps the digest channel and schedule in that document). */
  async save(update: SaveSphereDigestUpdate): Promise<boolean> {
    if (!this.available || this.busySignal() !== null) return false;
    this.busySignal.set('save');
    this.noticeSignal.set(null);
    try {
      this.stateSignal.set(await this.admin.updateSaveSphereDigest!(update));
      this.noticeSignal.set({ tone: 'ok', text: 'Saved.' });
      void this.notify.load();
      return true;
    } catch (error) {
      this.noticeSignal.set({ tone: 'error', text: digestErrorWords(codeOf(error)) });
      return false;
    } finally {
      this.busySignal.set(null);
    }
  }

  /** Sends one real test email (the Hub asks for the owner's password first). Always shows a result sentence. */
  async sendTest(): Promise<void> {
    if (!this.available || this.admin.sendSaveSphereDigestTest === undefined || this.busySignal() !== null) return;
    this.busySignal.set('test');
    this.testSignal.set(null);
    try {
      const result = await this.admin.sendSaveSphereDigestTest();
      this.testSignal.set({ tone: result.sent ? 'ok' : 'error', text: testResultLine(result) });
      await this.load();
    } catch (error) {
      this.testSignal.set({ tone: 'error', text: digestErrorWords(codeOf(error)) });
    } finally {
      this.busySignal.set(null);
    }
  }

  /**
   * Starts the send consent for one connection and begins polling; returns the provider's https sign-in address for the caller to open in a new tab, or null when it did not start (the reason is in `notice`).
   * Only called after the owner read the consent text and confirmed.
   */
  async startConsent(connectionId: string): Promise<string | null> {
    if (!this.available || this.admin.startSaveSphereDigestConsent === undefined || this.busySignal() !== null) return null;
    this.stopPolling();
    this.consentSignal.set(null);
    this.noticeSignal.set(null);
    this.busySignal.set('consent');
    try {
      const started = await this.admin.startSaveSphereDigestConsent(connectionId);
      if (!isSafeConsentUrl(started.authorizationUrl)) {
        this.noticeSignal.set({ tone: 'error', text: 'The Hub gave an address that is not a secure sign-in link, so it was not opened.' });
        return null;
      }
      const expires = Date.parse(started.expiresAt);
      const now = this.env.now().getTime();
      const until = Math.min(Number.isNaN(expires) ? now + CONSENT_MAX_WAIT_MS : expires, now + CONSENT_MAX_WAIT_MS);
      this.consentSignal.set({ connectionId, provider: started.provider, pendingId: started.pendingId, url: started.authorizationUrl, phase: 'waiting', message: null, until });
      this.timer = setInterval(() => void this.checkConsent(), CONSENT_POLL_INTERVAL_MS);
      return started.authorizationUrl;
    } catch (error) {
      this.noticeSignal.set({ tone: 'error', text: digestErrorWords(codeOf(error)) });
      return null;
    } finally {
      this.busySignal.set(null);
    }
  }

  /** Asks the provider's existing consent-status call where the consent stands; the polling timer calls this, and "Check now" may too. */
  async checkConsent(): Promise<void> {
    const current = this.consentSignal();
    if (current === null || current.phase !== 'waiting' || this.checking) return;
    if (this.env.now().getTime() > current.until) {
      this.finishConsent(current, 'failed', CONSENT_EXPIRED_TEXT);
      return;
    }
    if ((current.provider === 'gmail' ? this.admin.gmailConsentStatus : this.admin.graphConsentStatus) === undefined) return;
    this.checking = true;
    try {
      const result = await (current.provider === 'gmail' ? this.admin.gmailConsentStatus!(current.pendingId) : this.admin.graphConsentStatus!(current.pendingId));
      if (this.consentSignal()?.pendingId !== current.pendingId) return;
      switch (result.state) {
        case 'waiting': return;
        case 'authorized':
          this.finishConsent(current, 'granted', CONSENT_GRANTED_TEXT);
          await this.load();
          return;
        case 'expired': this.finishConsent(current, 'failed', CONSENT_EXPIRED_TEXT); return;
        case 'failed': this.finishConsent(current, 'failed', consentFailureWords(current.provider, result.reason)); return;
        default: this.finishConsent(current, 'failed', 'The Hub no longer knows this sign-in (it may have restarted). Start again.');
      }
    } catch {
      // A failed check while waiting is not the end of the consent: the next tick asks again.
    } finally {
      this.checking = false;
    }
  }

  /** Stops waiting for the consent (the owner closed the panel or gave up); a grant that already happened shows after the next load. */
  cancelConsent(): void {
    this.stopPolling();
    this.consentSignal.set(null);
    void this.load();
  }

  clearConsent(): void {
    this.stopPolling();
    this.consentSignal.set(null);
  }

  /** Forgets the send grant of one connection (the Hub asks for the password first) and says what is left to do at the provider. */
  async revoke(connectionId: string): Promise<boolean> {
    if (!this.available || this.admin.revokeSaveSphereDigest === undefined || this.busySignal() !== null) return false;
    this.busySignal.set('revoke');
    this.noticeSignal.set(null);
    try {
      const result = await this.admin.revokeSaveSphereDigest(connectionId);
      this.noticeSignal.set({ tone: 'ok', text: revokeNote(result.provider, result.providerRevoked) });
      await this.load();
      return true;
    } catch (error) {
      this.noticeSignal.set({ tone: 'error', text: digestErrorWords(codeOf(error)) });
      return false;
    } finally {
      this.busySignal.set(null);
    }
  }

  private finishConsent(current: DigestConsent, phase: 'granted' | 'failed', message: string): void {
    this.stopPolling();
    this.consentSignal.set({ ...current, phase, message });
  }

  private stopPolling(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }
}

const codeOf = (error: unknown): string => (error instanceof HubAdminError ? error.code : '');

/** The words of a failed SEND consent: the connector's own table, except that "scope refused" means the send permission here. */
function consentFailureWords(provider: DigestSendProvider, reason: string | null): string {
  if (reason === 'scope-refused') return CONSENT_SEND_REFUSED_TEXT;
  return provider === 'gmail' ? gmailConsentFailureWords(reason as GmailConsentFailure | null) : graphConsentFailureWords(reason as GraphConsentFailure | null);
}
