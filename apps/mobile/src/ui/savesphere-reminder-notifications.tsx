import { useCallback, useEffect, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { createReminderAlarms } from '../savesphere/notify/alarm-runtime';
import { nativeAlarms } from '../savesphere/notify/alarm-native';
import type { AlarmStatus } from '../savesphere/notify/alarm-native';
import { PERMISSION_BUTTON, describeReminderNotifications } from '../savesphere/notify/reminder-notify-model';
import { deviceTimeZone } from '../savesphere/notify/use-reminder-alarms';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { ActionButton, Button, Label, Section } from './primitives';
import { toneColor } from './savesphere-parts';

/**
 * Settings > SaveSphere > Reminder notifications (32-SS5, Milestone 1040, PD-260, PD-263). Native, like every Android structure screen. It states which timing tier is active and how late the approximate one can be,
 * asks for POST_NOTIFICATIONS IN CONTEXT (the button below, never at launch), shows the in-app fallback when notifications are off (the bell and the overdue count), and offers the exact-timing choice, which opens the
 * system "Alarms & reminders" screen; the alarms are re-planned when the owner comes back. The refusal counter is kept by the phone (a background receiver cannot report to the Hub), shown here with a reset, and reported to the Hub's audit while the app is on screen.
 * Words are in `savesphere/notify/reminder-notify-model.ts`.
 */
export function SaveSphereReminderNotifications() {
  const { theme, toolSettings } = useWorkbench();
  const { runtime, revision } = useSaveSphere();
  const [status, setStatus] = useState<AlarmStatus | null>(null);
  const [overdue, setOverdue] = useState(0);
  const native = nativeAlarms();

  const refresh = useCallback(async () => {
    if (native === null) return;
    try { setStatus(native.status()); } catch { setStatus(null); }
    try { setOverdue((await runtime?.replica.structureReads.dueReminders())?.reminders.length ?? 0); } catch { setOverdue(0); }
  }, [native, runtime]);
  const rearm = useCallback(async (options?: { exactOptIn?: boolean }) => {
    if (native === null || runtime === null) return;
    await createReminderAlarms({
      native, now: () => new Date(), timeZone: deviceTimeZone, reminders: () => runtime.replica.structureReads.armableReminders(),
      preferences: async () => (toolSettings === undefined ? null : toolSettings.get('savesphere.notify', 'preferences')),
    }).rearm(options);
  }, [native, runtime, toolSettings]);

  useEffect(() => { void refresh(); }, [refresh, revision]);
  // Coming back from the system's "Alarms & reminders" or notification screen: read the new state and re-plan.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void rearm().then(refresh); });
    return () => subscription.remove();
  }, [rearm, refresh]);

  if (Platform.OS !== 'android' || runtime === null) return null;
  const view = describeReminderNotifications(native === null ? null : status, overdue);
  return <Section title="Reminder notifications">
    <Label testID="reminder-notify-headline" accessibilityLiveRegion="polite" style={{ color: toneColor(theme, view.headlineTone), fontWeight: '700' }}>{view.headline}</Label>
    {view.showPermissionButton && <ActionButton title={PERMISSION_BUTTON} onPress={async () => {
      // Asked here, in context. On Android 12 and earlier the system grants it without a dialog.
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
      await rearm();
      await refresh();
      return { ok: true, value: undefined };
    }} />}
    {view.timing !== '' && <Label testID="reminder-notify-timing" muted>{view.timing}</Label>}
    {view.exact !== null && <ActionButton title={view.exact.label} selected={view.exact.action === 'disable'} onPress={async () => {
      const enable = view.exact?.action === 'enable';
      await rearm({ exactOptIn: enable });
      if (enable && native?.status().exactAvailable === false) native.openExactAlarmSettings();
      await refresh();
      return { ok: true, value: undefined };
    }} />}
    {view.exact?.note != null && <Label muted>{view.exact.note}</Label>}
    {view.denied !== null && <>
      <Label testID="reminder-notify-denied" muted>{view.denied}</Label>
      <Button title="Clear this count" onPress={() => { native?.resetDeniedCount(); void refresh(); }} />
    </>}
    {view.lines.map(line => <Label key={line} muted>{line}</Label>)}
  </Section>;
}
