import { requireOptionalNativeModule } from 'expo-modules-core';

/** What `status()` of the `dude-devtools-alarms` module answers: facts about this device, never content. */
export interface AlarmStatus {
  readonly sdk: number;
  /** POST_NOTIFICATIONS (Android 13 and later), the app-wide switch and the reminders channel all allow posting. */
  readonly notificationsAllowed: boolean;
  /** Exact timing could be used right now (SDK below 31, or `canScheduleExactAlarms()` is true). */
  readonly exactAvailable: boolean;
  /** The owner chose exact timing. */
  readonly exactOptIn: boolean;
  /** What a new alarm would use now. */
  readonly tier: 'inexact' | 'exact';
  readonly armedCount: number;
  /** Notifications the system refused since the counter was last reset (a local counter; the app reports it to the Hub while on screen). */
  readonly deniedCount: number;
}

export interface ArmReport { readonly armed: number; readonly exact: number; readonly inexact: number; readonly fellBack: number; readonly tier: 'inexact' | 'exact' }

/** The module as the JavaScript side uses it. Only ids and instants go in; nothing with content comes out. */
export interface AlarmNativePort {
  /** `entries` is JSON `[{id, at}]` (reminders); `nudges` is JSON `[{id, at, kind, count, itemId}]` (tasks, cards, review). */
  arm(entries: string, exactOptIn: boolean, nudges: string): ArmReport;
  status(): AlarmStatus;
  resetDeniedCount(): void;
  /** Opens the system "Alarms & reminders" screen of this app (SDK 31 and later); false where there is none. */
  openExactAlarmSettings(): boolean;
  clearNotification(): void;
  takeOpenRequest(): string | null;
  subscribeOpenRequest(listener: () => void): () => void;
}

interface NativeAlarmsModule {
  arm(entries: string, exactOptIn: boolean, nudges: string): ArmReport;
  status(): AlarmStatus;
  resetDeniedCount(): void;
  openExactAlarmSettings(): boolean;
  clearNotification(): void;
  takeOpenRequest(): string | null;
  addListener(name: 'onOpenRequest', listener: () => void): { remove(): void };
}

/** The `dude-devtools-alarms` module (Android), or null where it is absent (a test run, another platform): then nothing is scheduled and the bell is the only channel. Nothing here is ever logged. */
export function nativeAlarms(): AlarmNativePort | null {
  const native = requireOptionalNativeModule<NativeAlarmsModule>('DudeDevToolsAlarms');
  if (native === null) return null;
  return {
    arm: (entries, exactOptIn, nudges) => native.arm(entries, exactOptIn, nudges),
    status: () => native.status(),
    resetDeniedCount: () => native.resetDeniedCount(),
    openExactAlarmSettings: () => native.openExactAlarmSettings(),
    clearNotification: () => native.clearNotification(),
    takeOpenRequest: () => native.takeOpenRequest() ?? null,
    subscribeOpenRequest: (listener) => {
      try {
        const subscription = native.addListener('onOpenRequest', listener);
        return () => subscription.remove();
      } catch {
        return () => undefined;
      }
    },
  };
}
