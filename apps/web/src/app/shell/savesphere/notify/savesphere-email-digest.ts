import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import type { SaveSphereDigestState, SaveSphereDigestUpdate } from '@dude-devtools/contracts/hub';
import {
  DIGEST_ABOUT, DIGEST_CONSENT_TEXT, DIGEST_NO_ACCOUNTS, DIGEST_NO_HUB_URL_NOTE, DIGEST_PREVIEW_LABEL, PROVIDER_NAMES, REVOKE_GOOGLE_HINT, REVOKE_MICROSOFT_HINT, accountViews, disabledReasonLine,
  lastOutcomeLine, lastSendLine, nextSendLine, scheduleLine,
} from './digest-view';
import { SaveSphereDigestStore } from './digest.store';
import { WEEKDAY_NAMES } from './notify-view';

type Draft = SaveSphereDigestUpdate;

const draftOf = (state: SaveSphereDigestState): Draft => ({ ...state.schedule, accountId: state.accountId });
const sameDraft = (a: Draft, b: Draft): boolean => a.enabled === b.enabled && a.cadence === b.cadence && a.time === b.time && a.weekday === b.weekday && a.accountId === b.accountId;

/**
 * Settings > SaveSphere > Notifications > Email digest (32-SS5, Milestone 1041; PD-260), Hub web only (elsewhere one sentence says it needs the Hub and nothing else happens). The ONE place for the digest: the account
 * (Gmail or Microsoft 365 with the Hub's masked hint; IMAP listed but disabled), "Allow sending" (an explicit send consent: the owner reads the consent text, confirms, the provider's page opens in a new tab and this
 * section polls until it is granted or failed), "Stop allowing sending", the schedule and its zone, the next and last send, the last outcome and why it is off, a "Send test digest now" button and the EXACT fixed text
 * with sample numbers. Nothing that sends an email or starts a consent runs except an explicit click, and each of those also asks for the owner's password (step-up) before the Hub acts. Every sentence is fixed
 * (`digest-view.ts`); the preview is the Hub's fixed template rendered by interpolation, never as HTML.
 */
@Component({
  selector: 'app-savesphere-email-digest',
  template: `
    <section data-setting class="flex flex-col gap-2" data-testid="digest" aria-labelledby="digest-h">
      <h3 id="digest-h" class="text-ui-sm font-semibold text-text">Email digest</h3>
      @if (!store.available) {
        <p class="text-ui text-text-muted" data-testid="digest-needs-hub">{{ store.needsHubText }}</p>
      } @else if (state(); as s) {
        <p class="text-ui text-text-muted" data-testid="digest-about">{{ about }}</p>
        @if (!s.hubUrlConfigured) { <p class="text-ui text-warning" role="status" data-testid="digest-no-hub-url">{{ noHubUrl }}</p> }

        <fieldset class="flex flex-col gap-2 rounded border border-border px-3 py-2" data-testid="digest-accounts">
          <legend class="px-1 text-ui text-text">Send the digest from</legend>
          @if (accounts().length === 0) { <p class="text-ui text-text-muted" data-testid="digest-no-accounts">{{ noAccounts }}</p> }
          @for (a of accounts(); track a.id) {
            <div class="flex flex-col gap-1" [attr.data-account]="a.id">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                <label class="flex items-center gap-2 text-ui text-text">
                  <input type="radio" class="accent-accent" name="digest-account" [attr.data-testid]="'digest-account-' + a.id" [value]="a.id" [checked]="draft().accountId === a.id" [disabled]="!a.selectable" (change)="setAccount(a.id)" />
                  {{ a.label }}
                </label>
                <span class="text-ui-xs" [class.text-success]="a.tone === 'ok'" [class.text-text-muted]="a.tone !== 'ok'" [attr.data-testid]="'digest-account-status-' + a.id">{{ a.status }}</span>
                @if (a.action === 'allow') {
                  <button type="button" class="dude-chip dude-chip-off" [attr.data-testid]="'digest-allow-' + a.id" [disabled]="store.working() || confirming() !== null" (click)="askConsent(a.id)">Allow sending</button>
                } @else if (a.action === 'revoke') {
                  <button type="button" class="dude-chip dude-chip-off" [attr.data-testid]="'digest-revoke-' + a.id" [disabled]="store.working()" (click)="store.revoke(a.id)">Stop allowing sending</button>
                }
              </div>
              @if (a.note) { <p class="pl-6 text-ui-xs text-text-muted" [attr.data-testid]="'digest-account-note-' + a.id">{{ a.note }}</p> }
              @if (a.action === 'revoke') { <p class="pl-6 text-ui-xs text-text-muted">{{ revokeHint(a.provider) }}</p> }
              @if (confirming() === a.id) {
                <div class="flex flex-col gap-1 rounded border border-accent px-3 py-2" data-testid="digest-consent-confirm">
                  <p class="text-ui text-text" data-testid="digest-consent-text">{{ consentText }}</p>
                  <div class="flex flex-wrap gap-2">
                    <button type="button" class="dude-chip dude-chip-on" data-testid="digest-consent-continue" [disabled]="store.working()" (click)="confirmConsent(a.id)">Continue to {{ providerName(a.provider) }}</button>
                    <button type="button" class="dude-chip dude-chip-off" data-testid="digest-consent-cancel" (click)="confirming.set(null)">Cancel</button>
                  </div>
                </div>
              }
            </div>
          }
        </fieldset>

        @if (store.consent(); as c) {
          <div class="flex flex-col gap-1 rounded border border-border px-3 py-2" data-testid="digest-consent" role="status" aria-live="polite">
            @if (c.phase === 'waiting') {
              <p class="text-ui text-text" data-testid="digest-consent-waiting">Approve sending in the {{ providerName(c.provider) }} tab. This page keeps checking and will say when it is done.</p>
              <a class="w-fit text-ui font-semibold text-accent underline" data-testid="digest-consent-link" [href]="c.url" target="_blank" rel="noopener noreferrer">Open {{ providerName(c.provider) }} again (opens a new tab)</a>
              <div class="flex flex-wrap gap-2">
                <button type="button" class="dude-chip dude-chip-off" data-testid="digest-consent-check" (click)="store.checkConsent()">Check now</button>
                <button type="button" class="dude-chip dude-chip-off" data-testid="digest-consent-stop" (click)="store.cancelConsent()">Stop waiting</button>
              </div>
            } @else {
              <p class="text-ui" [class.text-success]="c.phase === 'granted'" [class.text-error]="c.phase === 'failed'" data-testid="digest-consent-result">{{ c.message }}</p>
            }
          </div>
        }

        <form class="flex flex-col gap-2" data-testid="digest-form" (submit)="$event.preventDefault(); save()">
          <label class="flex items-center gap-2 text-ui text-text">
            <input type="checkbox" class="accent-accent" data-testid="digest-enabled" [checked]="draft().enabled" [disabled]="!s.hubUrlConfigured && !draft().enabled" (change)="patch({ enabled: $any($event.target).checked })" />
            Send the email digest
          </label>
          <div class="flex flex-wrap items-end gap-3 pl-6">
            <label class="flex flex-col gap-1 text-ui text-text">Send
              <select class="dude-input w-28" data-testid="digest-cadence" [value]="draft().cadence" (change)="patch({ cadence: $any($event.target).value })">
                <option value="daily" [selected]="draft().cadence === 'daily'">daily</option>
                <option value="weekly" [selected]="draft().cadence === 'weekly'">weekly</option>
              </select>
            </label>
            @if (draft().cadence === 'weekly') {
              <label class="flex flex-col gap-1 text-ui text-text">On
                <select class="dude-input w-32" data-testid="digest-weekday" [value]="draft().weekday" (change)="patch({ weekday: +$any($event.target).value })">
                  @for (name of weekdays; track name; let i = $index) { <option [value]="i + 1" [selected]="draft().weekday === i + 1">{{ name }}</option> }
                </select>
              </label>
            }
            <label class="flex flex-col gap-1 text-ui text-text">At
              <input type="time" class="dude-input w-32" data-testid="digest-time" [value]="draft().time" (input)="patch({ time: $any($event.target).value })" />
            </label>
          </div>
          <p class="pl-6 text-ui-xs text-text-muted" data-testid="digest-schedule-line">{{ scheduleText() }}</p>
          <div class="flex items-center gap-2">
            <button type="submit" class="dude-chip dude-chip-on" data-testid="digest-save" [disabled]="!dirty() || store.working()">{{ store.busy() === 'save' ? 'Saving…' : 'Save digest settings' }}</button>
          </div>
        </form>

        <div class="flex flex-col gap-1" data-testid="digest-times">
          <p class="text-ui text-text-muted" data-testid="digest-next">{{ nextLine() }}</p>
          <p class="text-ui text-text-muted" data-testid="digest-last">{{ lastLine() }}</p>
          <p class="text-ui text-text" role="status" data-testid="digest-outcome">{{ outcomeLine() }}</p>
          @if (disabledLine(); as why) { <p class="text-ui text-warning" role="status" data-testid="digest-disabled">{{ why }}</p> }
        </div>

        <div class="flex flex-col gap-1">
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" class="dude-chip dude-chip-off" data-testid="digest-test" [disabled]="s.accountId === null || store.working()" (click)="store.sendTest()">Send test digest now</button>
            <span class="text-ui-xs text-text-muted">Sends one real email with sample numbers to your own address.</span>
          </div>
          @if (store.testResult(); as t) { <p class="text-ui" [class.text-success]="t.tone === 'ok'" [class.text-error]="t.tone === 'error'" role="status" data-testid="digest-test-result">{{ t.text }}</p> }
        </div>

        <div class="flex flex-col gap-1" data-testid="digest-preview">
          <p class="text-ui text-text">{{ previewLabel }}</p>
          <p class="text-ui-xs text-text-muted">Subject: <span data-testid="digest-preview-subject">{{ s.preview.subject }}</span></p>
          <pre class="overflow-x-auto whitespace-pre-wrap rounded border border-border bg-panel px-3 py-2 text-ui-xs text-text" data-testid="digest-preview-text">{{ s.preview.text }}</pre>
        </div>
      } @else if (store.status() === 'error') {
        <p class="text-ui text-error" role="alert" data-testid="digest-error">{{ store.notice()?.text }}</p>
      } @else {
        <p class="text-ui text-text-muted" role="status">Loading…</p>
      }
      @if (store.available) {
        <p class="text-ui" [class.text-success]="store.notice()?.tone === 'ok'" [class.text-error]="store.notice()?.tone === 'error'" role="status" aria-live="polite" data-testid="digest-notice">{{ state() ? store.notice()?.text : '' }}</p>
      }
    </section>
  `,
})
export class SaveSphereEmailDigest {
  protected readonly store = inject(SaveSphereDigestStore);
  protected readonly about = DIGEST_ABOUT;
  protected readonly consentText = DIGEST_CONSENT_TEXT;
  protected readonly noHubUrl = DIGEST_NO_HUB_URL_NOTE;
  protected readonly noAccounts = DIGEST_NO_ACCOUNTS;
  protected readonly previewLabel = DIGEST_PREVIEW_LABEL;
  protected readonly weekdays = WEEKDAY_NAMES;

  protected readonly state = this.store.state;
  protected readonly draft = signal<Draft>({ enabled: false, cadence: 'daily', time: '08:00', weekday: 1, accountId: null });
  /** The connection whose consent text is showing (the owner has not confirmed yet). */
  protected readonly confirming = signal<string | null>(null);

  private lastState: SaveSphereDigestState | null = null;
  protected readonly accounts = computed(() => { const s = this.state(); return s === null ? [] : accountViews(s); });
  protected readonly dirty = computed(() => { const s = this.state(); return s !== null && !sameDraft(this.draft(), draftOf(s)); });
  protected readonly scheduleText = computed(() => scheduleLine(this.draft(), this.state()?.timeZone ?? ''));
  protected readonly nextLine = computed(() => { const s = this.state(); return s === null ? '' : nextSendLine(s); });
  protected readonly lastLine = computed(() => { const s = this.state(); return s === null ? '' : lastSendLine(s); });
  protected readonly outcomeLine = computed(() => { const s = this.state(); return s === null ? '' : lastOutcomeLine(s); });
  protected readonly disabledLine = computed(() => { const s = this.state(); return s === null ? null : disabledReasonLine(s); });

  constructor() {
    effect(() => {
      const next = this.state();
      untracked(() => {
        if (next === null) return;
        // A background reload (a finished consent, a test) never drops an unsaved edit: the draft follows the Hub only while it is clean.
        const clean = this.lastState === null || sameDraft(this.draft(), draftOf(this.lastState));
        this.lastState = next;
        if (clean) this.draft.set(draftOf(next));
      });
    });
    if (this.store.available) void this.store.load();
  }

  protected providerName(provider: 'gmail' | 'microsoft' | 'imap'): string {
    return PROVIDER_NAMES[provider];
  }

  protected revokeHint(provider: 'gmail' | 'microsoft' | 'imap'): string {
    return provider === 'microsoft' ? REVOKE_MICROSOFT_HINT : REVOKE_GOOGLE_HINT;
  }

  protected patch(update: Partial<Draft>): void {
    this.draft.update((d) => ({ ...d, ...update }));
  }

  protected setAccount(id: string): void {
    this.patch({ accountId: id });
  }

  /** Step one of "Allow sending": show the consent text. Nothing is started yet. */
  protected askConsent(id: string): void {
    this.store.clearConsent();
    this.confirming.set(id);
  }

  /** Step two: the owner confirmed. The Hub asks for the password, then the provider's page opens in a new tab. */
  protected async confirmConsent(id: string): Promise<void> {
    const url = await this.store.startConsent(id);
    this.confirming.set(null);
    if (url !== null) window.open(url, '_blank', 'noopener,noreferrer');
  }

  protected async save(): Promise<void> {
    if (!this.dirty() || this.store.working()) return;
    await this.store.save(this.draft());
  }
}
