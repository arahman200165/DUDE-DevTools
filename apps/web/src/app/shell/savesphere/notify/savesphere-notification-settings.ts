import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { NOTIFY_KINDS, defaultNotifyPreferences, notifyPreferencesEqual, parseNotifyPreferences } from '@dude-devtools/savesphere';
import type { NotifyChannel, NotifyKind, NotifyPreferences } from '@dude-devtools/savesphere';
import {
  DELIVERY_REASON_TEXT, KIND_LABELS, NOTIFY_LOCAL_ONLY_NOTE, NOTIFY_PREVIEW_NOTE, NOTIFY_PRIVACY_NOTE, NOTIFY_QUIET_NOTE, NOTIFY_UNAVAILABLE, SNOOZE_BOUNDS, channelRows, snoozeFromInput, toastStatusLine,
} from './notify-view';
import { SaveSphereEmailDigest } from './savesphere-email-digest';
import { SaveSphereNotifyStore } from './notify.store';

/**
 * Settings > SaveSphere > Notifications (32-SS5, Milestone 1039; PD-260). Pause all, which channels are on and which kinds each carries (reminders, tasks due, flashcards due, items to review), quiet hours (a time window
 * that holds desktop, Android and email notifications until it ends and never touches the in-app counts), the default snooze, the email digest (its own section, `app-savesphere-email-digest`, Milestone 1041: the digest's switch and schedule are saved there, not in this form) and a "Send test (preview)"
 * button per channel that shows the exact, content-free text a notification would have. Hub web edits the Hub's copy; a desktop edits the local setting. Lazy (the settings page mounts it inside `@defer`). Every
 * sentence is fixed: a title is never part of a notification, so none is on this screen.
 */
@Component({
  selector: 'app-savesphere-notification-settings',
  imports: [SaveSphereEmailDigest],
  template: `
    <section data-setting class="flex flex-col gap-2" data-testid="notify-settings" aria-labelledby="notify-settings-h">
      <h3 id="notify-settings-h" class="text-ui-sm font-semibold text-text">Notifications</h3>
      <p class="text-ui text-text-muted" data-testid="notify-privacy">{{ privacy }}</p>
      @if (!store.available) {
        <p class="text-ui text-text-muted" data-testid="notify-unavailable">{{ unavailable }}</p>
      } @else if (store.status() === 'loading' || store.status() === 'idle') {
        <p class="text-ui text-text-muted" role="status">Loading…</p>
      } @else {
        @if (store.status() === 'error') { <p class="text-ui text-error" role="alert" data-testid="notify-error">{{ store.message() }}</p> }
        <p class="text-ui text-text-muted" data-testid="notify-where">{{ where() }}</p>
        <form class="flex flex-col gap-3" data-testid="notify-form" (submit)="$event.preventDefault(); save()">
          <label class="flex items-center gap-2 text-ui text-text">
            <input type="checkbox" class="accent-accent" data-testid="notify-pause" [checked]="form().pauseAll" (change)="setPause($any($event.target).checked)" />
            Pause all notifications
          </label>

          @for (row of rows(); track row.channel) {
            <fieldset class="flex flex-col gap-1 rounded border border-border px-3 py-2" [attr.data-channel]="row.channel">
              <legend class="px-1 text-ui text-text">{{ row.label }}</legend>
              @if (row.channel !== 'email-digest') {
                <label class="flex items-center gap-2 text-ui text-text">
                  <input type="checkbox" class="accent-accent" [attr.data-testid]="'notify-channel-' + row.channel" [checked]="form().channels[row.channel].enabled" [disabled]="form().pauseAll" (change)="setChannel(row.channel, $any($event.target).checked)" />
                  On
                </label>
              }
              <p class="text-ui-xs text-text-muted">{{ row.about }}</p>
              @if (row.note) { <p class="text-ui-xs text-text-muted" [attr.data-testid]="'notify-note-' + row.channel">{{ row.note }}</p> }
              @if (row.channel === 'desktop-toast' && toastLine(); as line) {
                <p class="text-ui-xs" [class.text-warning]="line.blocked" [class.text-text-muted]="!line.blocked" role="status" data-testid="notify-toast-status">{{ line.text }}@if (line.detail) { <span> {{ line.detail }}</span> }</p>
              }
              <div class="flex flex-wrap gap-x-4 gap-y-1 pl-6">
                @for (kind of kinds; track kind) {
                  <label class="flex items-center gap-1 text-ui text-text">
                    <input type="checkbox" class="accent-accent" [attr.data-testid]="'notify-kind-' + row.channel + '-' + kind" [checked]="form().channels[row.channel].kinds[kind]"
                      [disabled]="form().pauseAll || (row.channel !== 'email-digest' && !form().channels[row.channel].enabled)" (change)="setKind(row.channel, kind, $any($event.target).checked)" />
                    {{ kindLabels[kind] }}
                  </label>
                }
              </div>
              @if (row.channel === 'email-digest') {
                <p class="pl-6 text-ui-xs text-text-muted" data-testid="notify-digest-pointer">Switch the digest on or off, and choose its account and schedule, in the Email digest section below.</p>
              }
              <div class="pl-6">
                <button type="button" class="dude-chip dude-chip-off" [attr.data-testid]="'notify-test-' + row.channel" (click)="store.test(row.channel, testKind(row.channel))">Send test (preview)</button>
              </div>
            </fieldset>
          }

          <fieldset class="flex flex-col gap-1 rounded border border-border px-3 py-2" data-testid="notify-guests">
            <legend class="px-1 text-ui text-text">Guest activity</legend>
            <p class="text-ui-xs text-text-muted">Invites accepted, comments and changes by guests in what you share. No names, titles or comment text are sent; the Sharing screen shows who and what.</p>
            <label class="flex items-center gap-2 text-ui text-text">
              <input type="checkbox" class="accent-accent" data-testid="notify-guest-bell" [checked]="form().guestActivity.bell" [disabled]="form().pauseAll" (change)="setGuest({ bell: $any($event.target).checked })" />
              Show in the notification bell
            </label>
            <label class="flex items-center gap-2 text-ui text-text">
              <input type="checkbox" class="accent-accent" data-testid="notify-guest-digest" [checked]="form().guestActivity.digest" [disabled]="form().pauseAll" (change)="setGuest({ digest: $any($event.target).checked })" />
              Count it in the email digest
            </label>
          </fieldset>

          <fieldset class="flex flex-col gap-1">
            <label class="flex items-center gap-2 text-ui text-text">
              <input type="checkbox" class="accent-accent" data-testid="notify-quiet-toggle" [checked]="form().quietHours.enabled" (change)="setQuiet({ enabled: $any($event.target).checked })" />
              Quiet hours
            </label>
            @if (form().quietHours.enabled) {
              <div class="flex flex-wrap items-end gap-3 pl-6">
                <label class="flex flex-col gap-1 text-ui text-text">From
                  <input type="time" class="dude-input w-32" data-testid="notify-quiet-start" [value]="form().quietHours.start" (input)="setQuiet({ start: $any($event.target).value })" />
                </label>
                <label class="flex flex-col gap-1 text-ui text-text">Until
                  <input type="time" class="dude-input w-32" data-testid="notify-quiet-end" [value]="form().quietHours.end" (input)="setQuiet({ end: $any($event.target).value })" />
                </label>
              </div>
            }
            <p class="text-ui-xs text-text-muted">{{ quietNote }}</p>
          </fieldset>

          <label class="flex items-center gap-2 text-ui text-text">Snooze for
            <input type="number" class="dude-input w-20" data-testid="notify-snooze" [min]="snooze.min" [max]="snooze.max" [value]="form().snoozeDefaultMinutes" (input)="setSnooze($any($event.target).value)" />
            minutes
          </label>

          @if (problem(); as text) { <p class="text-ui-sm text-error" role="alert" data-testid="notify-problem">{{ text }}</p> }
          <div class="flex items-center gap-2">
            <button type="submit" class="dude-chip dude-chip-on" data-testid="notify-save" [disabled]="!dirty() || problem() !== null || saving()">{{ saving() ? 'Saving…' : 'Save settings' }}</button>
            <span class="text-ui-xs text-text-muted" role="status" aria-live="polite" data-testid="notify-message">{{ store.status() === 'error' ? '' : store.message() }}</span>
          </div>
        </form>

        @if (store.preview(); as preview) {
          <div class="rounded border border-border px-3 py-2" role="status" data-testid="notify-preview">
            <p class="text-ui text-text"><span class="font-semibold" data-testid="notify-preview-title">{{ preview.payload.title }}</span>: <span data-testid="notify-preview-text">{{ preview.payload.text }}</span></p>
            <p class="text-ui-xs text-text-muted" data-testid="notify-preview-lock">On a lock screen: {{ preview.payload.publicText }}</p>
            <p class="text-ui-xs text-text-muted" data-testid="notify-preview-link">Opens {{ preview.payload.deepLink }}</p>
            <p class="text-ui-xs text-text-muted" data-testid="notify-preview-reason">{{ reasonText(preview.reason) }} {{ previewNote }}</p>
            <button type="button" class="mt-1 rounded px-1.5 py-0.5 text-ui-xs text-accent hover:bg-panel-elevated" (click)="store.clearPreview()">Dismiss preview</button>
          </div>
        }
      }
    </section>
    <app-savesphere-email-digest />
  `,
})
export class SaveSphereNotificationSettings {
  protected readonly store = inject(SaveSphereNotifyStore);
  protected readonly kinds = NOTIFY_KINDS;
  protected readonly kindLabels = KIND_LABELS;
  protected readonly privacy = NOTIFY_PRIVACY_NOTE;
  protected readonly quietNote = NOTIFY_QUIET_NOTE;
  protected readonly unavailable = NOTIFY_UNAVAILABLE;
  protected readonly previewNote = NOTIFY_PREVIEW_NOTE;
  protected readonly snooze = SNOOZE_BOUNDS;
  protected readonly form = signal<NotifyPreferences>(defaultNotifyPreferences());
  protected readonly saving = signal(false);
  private lastSaved: NotifyPreferences = defaultNotifyPreferences();
  protected readonly toastLine = computed(() => toastStatusLine(this.store.toastStatus()));
  protected readonly rows = computed(() => channelRows(this.store.host));
  protected readonly dirty = computed(() => !notifyPreferencesEqual(this.form(), this.store.prefs()));
  protected readonly where = computed(() => (this.store.host === 'hub-web' ? 'These settings are kept on your Hub and follow you to your other devices.' : NOTIFY_LOCAL_ONLY_NOTE));
  protected readonly problem = computed(() => {
    const q = this.form().quietHours;
    return q.enabled && q.start === q.end ? 'Quiet hours start and end at the same time, so there is no window. Choose two different times, or turn quiet hours off.' : null;
  });

  constructor() {
    effect(() => {
      const saved = parseNotifyPreferences(this.store.prefs());
      untracked(() => {
        // The digest section saves the digest switch and schedule itself and reloads the preferences; a reload never drops an unsaved edit here, it only brings those parts in.
        const clean = notifyPreferencesEqual(this.form(), this.lastSaved);
        this.lastSaved = saved;
        this.form.set(clean ? saved : withDigestOf(this.form(), saved));
      });
    });
    void this.store.load();
    inject(DestroyRef).onDestroy(() => this.store.clearPreview());
  }

  protected reasonText(reason: keyof typeof DELIVERY_REASON_TEXT): string {
    return DELIVERY_REASON_TEXT[reason];
  }

  protected testKind(channel: NotifyChannel): NotifyKind {
    const kinds = this.form().channels[channel].kinds;
    return NOTIFY_KINDS.find((kind) => kinds[kind]) ?? 'reminder';
  }

  private change(update: (draft: NotifyPreferences) => void): void {
    this.form.update((current) => {
      const next = parseNotifyPreferences(current);
      update(next);
      return next;
    });
  }

  protected setPause(on: boolean): void { this.change((d) => { d.pauseAll = on; }); }
  protected setChannel(channel: NotifyChannel, on: boolean): void {
    this.change((d) => { d.channels[channel].enabled = on; });
  }
  protected setKind(channel: NotifyChannel, kind: NotifyKind, on: boolean): void { this.change((d) => { d.channels[channel].kinds[kind] = on; }); }
  protected setQuiet(patch: Partial<NotifyPreferences['quietHours']>): void { this.change((d) => { d.quietHours = { ...d.quietHours, ...patch }; }); }
  protected setGuest(patch: Partial<NotifyPreferences['guestActivity']>): void { this.change((d) => { d.guestActivity = { ...d.guestActivity, ...patch }; }); }
  protected setSnooze(text: string): void { this.change((d) => { d.snoozeDefaultMinutes = snoozeFromInput(text, d.snoozeDefaultMinutes); }); }

  protected async save(): Promise<void> {
    if (this.problem() !== null || this.saving() || !this.dirty()) return;
    this.saving.set(true);
    try {
      await this.store.save(withDigestOf(this.form(), this.store.prefs()));
    } finally {
      this.saving.set(false);
    }
  }
}

/** `prefs` with the email digest's switch and schedule taken from `source`: those are saved only by the digest section, so this form never overwrites them. */
function withDigestOf(prefs: NotifyPreferences, source: NotifyPreferences): NotifyPreferences {
  const next = parseNotifyPreferences(prefs);
  next.digest = { ...source.digest };
  next.channels['email-digest'].enabled = source.channels['email-digest'].enabled;
  return next;
}
