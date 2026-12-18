import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereNotifyPreferences, SaveSphereNotifyTestResponse } from '@dude-devtools/contracts/hub';
import { buildNotificationPayload, decideDelivery, notifyPreferencesEqual, parseNotifyPreferences } from '@dude-devtools/savesphere';
import type { NotifyChannel, NotifyKind, NotifyPreferences } from '@dude-devtools/savesphere';
import { PersistenceService } from '../../../core/persistence/persistence.service';
import { PlatformService } from '../../../core/platform/platform.service';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import type { SaveSphereNotifyStatus } from '@dude-devtools/contracts';
import { mapTasksError } from '../tasks/tasks-errors';
import { TASKS_ENVIRONMENT } from '../tasks/tasks.token';
import type { NotifyHost } from './notify-view';
import { SAVESPHERE_NOTIFY_PORT } from './notify.token';

export type NotifyStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * The notification preferences (32-SS5, Milestone 1039; PD-260), one document read through `parseNotifyPreferences`, so what the screens hold is always complete and closed. On Hub web the Hub's copy is the source
 * (the port) and the store mirrors it into the local setting `savesphere.notify:preferences` (environment scope, so settings sync carries it to the desktop and the phone); on a desktop the local setting IS the
 * source. The bell reads `prefs()` and so honours the pause and the per-kind switches. Provided in root but only ever injected by lazy components (the bell chunk and the settings panel), so it is not in the initial
 * bundle. Nothing here holds or sends an item title.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereNotifyStore {
  private readonly port = inject(SAVESPHERE_NOTIFY_PORT);
  private readonly env = inject(TASKS_ENVIRONMENT);
  private readonly platformBridge = inject(PLATFORM_BRIDGE);
  private readonly prefsSetting = inject(PersistenceService).signal<unknown>('savesphere.notify', 'preferences', 'local', null, { writeDefault: false });

  readonly host: NotifyHost = ((): NotifyHost => {
    const kind = inject(PlatformService).hostKind;
    return kind === 'hub-web' ? 'hub-web' : kind === 'desktop' ? 'desktop' : 'other';
  })();
  /** True where preferences can be read and changed: Hub web (the Hub) and a desktop (the local setting). */
  readonly available = this.host !== 'other';
  readonly timeZone = this.env.timeZone;

  private readonly prefsState = signal<NotifyPreferences>(parseNotifyPreferences(this.prefsSetting()));
  private readonly statusState = signal<NotifyStatus>('idle');
  private readonly messageState = signal<string | null>(null);
  private readonly previewState = signal<SaveSphereNotifyTestResponse | null>(null);
  private request = 0;

  private readonly toastState = signal<SaveSphereNotifyStatus['desktopToast'] | null>(null);
  /** The Agent's desktop-toast counters (Milestone 1040): whether the system lets this device show toasts, how many it refused, when one last went out. Null off the desktop or until read. Counts and a time only. */
  readonly toastStatus = this.toastState.asReadonly();
  readonly prefs = this.prefsState.asReadonly();
  readonly status = this.statusState.asReadonly();
  readonly message = this.messageState.asReadonly();
  readonly preview = this.previewState.asReadonly();
  readonly paused = computed(() => this.prefsState().pauseAll);

  /** Reads the Agent's desktop-toast counters (a desktop only); a failed or missing read leaves the line out. */
  async loadToastStatus(): Promise<void> {
    if (this.host !== 'desktop') return;
    const bridge = this.platformBridge.get()?.savesphere;
    if (bridge?.notifyStatus === undefined) return;
    try {
      const result = await bridge.notifyStatus();
      if (result.ok) this.toastState.set(result.result.desktopToast);
    } catch { /* the line is simply left out */ }
  }

  /** Reads the preferences: the Hub's on Hub web (mirrored locally), the local setting on a desktop. A failed read keeps what is shown and says so. */
  async load(): Promise<void> {
    if (!this.available) return;
    void this.loadToastStatus();
    const request = ++this.request;
    if (this.statusState() !== 'ready') this.statusState.set('loading');
    if (!this.port.available) {
      this.prefsState.set(parseNotifyPreferences(this.prefsSetting()));
      this.statusState.set('ready');
      return;
    }
    try {
      const prefs = parseNotifyPreferences(await this.port.preferences());
      if (request !== this.request) return;
      this.prefsState.set(prefs);
      this.mirror(prefs);
      this.messageState.set(null);
      this.statusState.set('ready');
    } catch (error) {
      if (request !== this.request) return;
      this.messageState.set(mapTasksError(error).message);
      this.statusState.set(this.statusState() === 'ready' ? 'ready' : 'error');
    }
  }

  /** Saves the whole document; true when it was stored. */
  async save(next: NotifyPreferences): Promise<boolean> {
    const clean = parseNotifyPreferences(next);
    this.messageState.set(null);
    try {
      const stored = this.port.available ? parseNotifyPreferences(await this.port.updatePreferences(clean as SaveSphereNotifyPreferences)) : clean;
      this.prefsState.set(stored);
      this.mirror(stored);
      this.messageState.set('Saved.');
      return true;
    } catch (error) {
      this.messageState.set(mapTasksError(error).message);
      return false;
    }
  }

  /**
   * The preview of a test notification on a channel: the Hub's on Hub web, built here with the same portable functions on a desktop. Either way it is a fixed sentence, a count and a path, and nothing is sent.
   */
  async test(channel: NotifyChannel, kind: NotifyKind = 'reminder', count = 2): Promise<void> {
    this.messageState.set(null);
    try {
      if (this.port.available) {
        this.previewState.set(await this.port.test({ channel, kind, count }));
        return;
      }
      const payload = buildNotificationPayload({ channel, counts: { [kind]: count } });
      if (payload === null) return;
      const decision = decideDelivery(this.prefsState(), channel, kind, this.env.now(), this.timeZone);
      this.previewState.set({
        payload, deliver: decision.deliver, reason: decision.reason, ...(decision.deferUntil === undefined ? {} : { deferUntil: decision.deferUntil.toISOString() }), preview: true,
      });
    } catch (error) {
      this.messageState.set(mapTasksError(error).message);
    }
  }

  clearPreview(): void {
    this.previewState.set(null);
  }

  private mirror(prefs: NotifyPreferences): void {
    if (!notifyPreferencesEqual(prefs, parseNotifyPreferences(this.prefsSetting()))) this.prefsSetting.set(prefs);
  }
}

