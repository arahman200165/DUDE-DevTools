import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useRootNavigationState, useRouter } from 'expo-router';
import { useWorkbench } from '../../state/workbench-provider';
import { nativeAlarms } from './alarm-native';
import { createReminderAlarms } from './alarm-runtime';
import { routeForNotifyPath } from './notify-open';

const REARM_DELAY_MS = 1_000;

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
  const { saveSphere, toolSettings } = useWorkbench();
  const router = useRouter();
  const navigationReady = !!useRootNavigationState()?.key;

  useEffect(() => {
    const native = nativeAlarms();
    if (native === null || saveSphere === undefined) return undefined;
    const alarms = createReminderAlarms({
      native, now: () => new Date(), timeZone: deviceTimeZone,
      reminders: () => saveSphere.replica.structureReads.armableReminders(),
      preferences: async () => (toolSettings === undefined ? null : toolSettings.get('savesphere.notify', 'preferences')),
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (delay: number) => { if (timer !== undefined) clearTimeout(timer); timer = setTimeout(() => { timer = undefined; void alarms.rearm().then(async (result) => { if (result !== null) await saveSphere.reportNotifications(result.status); }); }, delay); };
    schedule(0);
    const stop = saveSphere.subscribe(() => schedule(REARM_DELAY_MS));
    const foreground = AppState.addEventListener('change', (state) => { if (state === 'active') { try { native.clearNotification(); } catch { /* nothing to clear */ } schedule(0); } });
    return () => { if (timer !== undefined) clearTimeout(timer); stop(); foreground.remove(); };
  }, [saveSphere, toolSettings]);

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
