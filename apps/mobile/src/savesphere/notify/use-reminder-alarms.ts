import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useRootNavigationState, useRouter } from 'expo-router';
import { INK_HANDWRITING_CONSENT_KEY, INK_SETTINGS_NAMESPACE } from '@dude-devtools/persistence/settings/ink-settings';
import { useWorkbench } from '../../state/workbench-provider';
import type { ToolSettingsPort } from '../../kit/tool-preference-store';
import { createResurfacePort } from '../resurface-ui/resurface-port';
import type { SaveSphereRuntime } from '../runtime';
import { nativeAlarms } from './alarm-native';
import type { AlarmNativePort } from './alarm-native';
import { createReminderAlarms } from './alarm-runtime';
import type { ReminderAlarmDeps } from './alarm-runtime';
import { routeForNotifyPath } from './notify-open';

const REARM_DELAY_MS = 1_000;
/** The resurfacing rules the `review` notification counts (the portable collector's: reminders and cards are their own kinds). */
const REVIEW_RULES: ReadonlySet<string> = new Set(['linked', 'on-this-day', 'stale']);

/** What the alarms are planned from on this phone: the replica and the stored notification preferences. */
export function reminderAlarmDeps(native: AlarmNativePort, runtime: Pick<SaveSphereRuntime, 'replica'>, toolSettings: ToolSettingsPort | undefined): ReminderAlarmDeps {
  return {
    native, now: () => new Date(), timeZone: deviceTimeZone,
    reminders: () => runtime.replica.structureReads.armableReminders(),
    due: () => runtime.replica.structureReads.armableDue(),
    review: async (atIso, tz) => (await createResurfacePort(runtime.replica).list({ mode: 'review', now: atIso, tz })).rows.filter((row) => REVIEW_RULES.has(row.rule)).map((row) => row.itemId),
    preferences: async () => (toolSettings === undefined ? null : toolSettings.get('savesphere.notify', 'preferences')),
  };
}

/** The device's IANA zone (where the notify quiet hours are read), UTC when the engine cannot say. */
export function deviceTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

/**
 * Mounted ONCE in `WorkbenchNavigator` (`app/_layout.tsx`), like `useCaptureIntake`. While the app is on screen it (1) re-plans and re-arms the local reminder alarms at start, on every return to the foreground and a
 * second after the replica changes (a sync round, a local edit), and clears the reminder notification when the app is opened (the same reminders are in the bell); (2) opens the screen a tapped notification names.
 * Foreground only (PD-096): nothing runs while the app is closed except the module's own receivers, which read local data. A host without the native module does nothing.
 */
export function useReminderAlarms(): void {
  const { saveSphere, toolSettings, deviceSettings } = useWorkbench();
  const router = useRouter();
  const navigationReady = !!useRootNavigationState()?.key;

  useEffect(() => {
    const native = nativeAlarms();
    if (native === null || saveSphere === undefined) return undefined;
    const alarms = createReminderAlarms(reminderAlarmDeps(native, saveSphere, toolSettings));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (delay: number) => { if (timer !== undefined) clearTimeout(timer); timer = setTimeout(() => { timer = undefined; void alarms.rearm().then(async (result) => { if (result !== null) await saveSphere.reportNotifications({ ...result.status, handwritingConsent: await deviceSettings?.get(INK_SETTINGS_NAMESPACE, INK_HANDWRITING_CONSENT_KEY).catch(() => undefined) }); }); }, delay); };
    schedule(0);
    const stop = saveSphere.subscribe(() => schedule(REARM_DELAY_MS));
    const foreground = AppState.addEventListener('change', (state) => { if (state === 'active') { try { native.clearNotification(); } catch { /* nothing to clear */ } schedule(0); } });
    return () => { if (timer !== undefined) clearTimeout(timer); stop(); foreground.remove(); };
  }, [saveSphere, toolSettings, deviceSettings]);

  useEffect(() => {
    const native = nativeAlarms();
    if (native === null || !navigationReady) return undefined;
    const open = () => {
      const route = routeForNotifyPath((() => { try { return native.takeOpenRequest(); } catch { return null; } })());
      if (route !== null) router.navigate(route as never);
    };
    open();
    const stop = native.subscribeOpenRequest(open);
    const foreground = AppState.addEventListener('change', (state) => { if (state === 'active') open(); });
    return () => { stop(); foreground.remove(); };
  }, [navigationReady, router]);
}
