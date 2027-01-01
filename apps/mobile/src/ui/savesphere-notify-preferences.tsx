import { useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import { NOTIFY_KINDS } from '@dude-devtools/savesphere/notify/model';
import { createReminderAlarms } from '../savesphere/notify/alarm-runtime';
import { nativeAlarms } from '../savesphere/notify/alarm-native';
import { reminderAlarmDeps } from '../savesphere/notify/use-reminder-alarms';
import { KIND_LABELS, createNotifyPrefsPort, draftError, draftOf, type NotifyPrefsDraft } from '../savesphere/notify-prefs-ui/notify-prefs';
import { PHONE_OWNER_MESSAGES, PhoneOwnerError } from '../savesphere/owner/phone-owner';
import { usePhoneOwner } from '../savesphere/owner/use-phone-owner';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { ActionButton, Button, Field, Label, Section } from './primitives';

const failure = (error: unknown): { ok: false; reason: string } => ({ ok: false, reason: error instanceof PhoneOwnerError ? error.message : PHONE_OWNER_MESSAGES.offline });

/** Settings > SaveSphere > Notification settings (32-SS6, Milestone 1109, PD-290): read from and saved to the Hub with the owner sign-in. Nothing is read until the owner asks, so no biometric prompt appears by itself. */
export function SaveSphereNotifyPreferences() {
  const { toolSettings } = useWorkbench();
  const { runtime } = useSaveSphere();
  const { owner, view } = usePhoneOwner();
  const [draft, setDraft] = useState<NotifyPrefsDraft | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { void owner?.refresh(); }, [owner]);
  const port = useMemo(() => (owner === null ? null : createNotifyPrefsPort(owner, toolSettings)), [owner, toolSettings]);

  if (Platform.OS !== 'android' || runtime === null || port === null || view === null || view.state === 'unavailable') return null;
  const rearm = async () => {
    const native = nativeAlarms();
    if (native !== null) await createReminderAlarms(reminderAlarmDeps(native, runtime, toolSettings)).rearm();
  };
  const edit = (change: Partial<NotifyPrefsDraft>) => { setSaved(false); setDraft((current) => (current === null ? current : { ...current, ...change })); };
  const toggle = (label: string, on: boolean, onPress: () => void, testID: string) => <Button testID={testID} title={`${label}: ${on ? 'on' : 'off'}`} selected={on} onPress={onPress} />;

  return <Section title="Notification settings">
    {draft === null ? <>
      {view.state === 'signed-out'
        ? <Label muted>Sign in under Settings, Owner sign-in, to change what notifies and the quiet hours. This phone keeps using the settings it last had.</Label>
        : <ActionButton title="Change notification settings" onPress={async () => {
          try { setDraft(draftOf(await port.load())); await rearm(); return { ok: true, value: undefined }; } catch (error) { return failure(error); }
        }} />}
    </> : <>
      <Label muted>Pause and quiet hours apply to every device. The switches below them are for this phone's notifications.</Label>
      {toggle('Pause all notifications', draft.pauseAll, () => edit({ pauseAll: !draft.pauseAll }), 'notify-pause')}
      {toggle('Quiet hours', draft.quietEnabled, () => edit({ quietEnabled: !draft.quietEnabled }), 'notify-quiet')}
      {draft.quietEnabled && <>
        <Field label="Quiet from (HH:MM)" testID="notify-quiet-start" value={draft.quietStart} onChangeText={(quietStart) => edit({ quietStart })} autoCorrect={false} />
        <Field label="Quiet until (HH:MM)" testID="notify-quiet-end" value={draft.quietEnd} onChangeText={(quietEnd) => edit({ quietEnd })} autoCorrect={false} />
      </>}
      {toggle('Android notifications', draft.enabled, () => edit({ enabled: !draft.enabled }), 'notify-android')}
      {draft.enabled && NOTIFY_KINDS.map((kind) => <Button key={kind} testID={`notify-kind-${kind}`} title={`${KIND_LABELS[kind]}: ${draft.kinds[kind] ? 'on' : 'off'}`} selected={draft.kinds[kind]} onPress={() => edit({ kinds: { ...draft.kinds, [kind]: !draft.kinds[kind] } })} />)}
      <ActionButton title="Save notification settings" disabled={draftError(draft) !== null} onPress={async () => {
        try { setDraft(draftOf(await port.save(draft))); setSaved(true); await rearm(); return { ok: true, value: undefined }; } catch (error) { return failure(error); }
      }} />
      {draftError(draft) !== null && <Label accessibilityRole="alert">{draftError(draft)}</Label>}
      {saved && <Label accessibilityLiveRegion="polite">Saved.</Label>}
    </>}
  </Section>;
}
