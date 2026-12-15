import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { useRouter } from 'expo-router';
import { itemRoute } from '../savesphere/item-route';
import { deviceTimeZone } from '../savesphere/structure-ui/agenda-model';
import { errorText } from '../savesphere/structure-ui/errors';
import { DUE_REFRESH_MS, bellSnoozeChoices, dueBadge, dueReminderRows, dueSummary, type DueReminderRowModel } from '../savesphere/structure-ui/reminder-model';
import { useStructure } from '../savesphere/structure-ui/use-structure';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Section } from './primitives';
import { Row, StatusLine, useAction } from './structure-parts';

/**
 * The reminders due now on the SaveSphere home (32-SS5, Milestone 1023; PD-260): the Android twin of the web bell. It lists the reminders this device holds that are due (the replica's portable `dueReminders`: pending
 * ones whose time passed and snoozed ones whose snooze ended, quiet hours deferring them, trashed items left out) with Snooze (10 minutes, 1 hour, tomorrow morning), Dismiss and an Open link to the item. It is read when
 * the home opens, after every sync or local edit, when the app returns to the foreground and every 60 seconds while it is there (PD-096: nothing runs in the background). It renders nothing when none is due. In-app
 * only: a notification or an alarm is Milestone 1040, content-free, and is NOT built here. Lazy (the home loads it with `React.lazy`), so none of it is in the startup path.
 */
export function SaveSphereDueReminders() {
  const { theme } = useWorkbench();
  const router = useRouter();
  const { port, revision, ready } = useStructure();
  const tz = useMemo(deviceTimeZone, []);
  const [rows, setRows] = useState<readonly DueReminderRowModel[]>([]);
  const [total, setTotal] = useState(0);
  const [now, setNow] = useState(() => new Date().toISOString());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [snoozing, setSnoozing] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const action = useAction();
  const request = useRef(0);

  const refresh = useCallback(() => setTick(value => value + 1), []);

  useEffect(() => {
    if (!ready) return undefined;
    const mine = ++request.current;
    void (async () => {
      try {
        const due = await port.dueReminders();
        const titles = await port.titlesOf([...new Set(due.reminders.slice(0, 20).map(reminder => reminder.itemId))]).catch(() => new Map<string, string | null>());
        if (mine !== request.current) return;
        setRows(dueReminderRows(due.reminders, titles, due.now, tz)); setTotal(due.reminders.length); setNow(due.now); setLoadError(null);
      } catch (issue) { if (mine === request.current) setLoadError(errorText(issue)); }
    })();
    return undefined;
  }, [port, ready, tz, revision, tick]);

  // Foreground only: on return to the app and on a 60-second tick while it is active.
  useEffect(() => {
    if (!ready) return undefined;
    let active = AppState.currentState === 'active';
    const subscription = AppState.addEventListener('change', next => { active = next === 'active'; if (active) refresh(); });
    const timer = setInterval(() => { if (active) refresh(); }, DUE_REFRESH_MS);
    return () => { subscription.remove(); clearInterval(timer); };
  }, [ready, refresh]);

  if (!ready || (total === 0 && loadError === null)) return null;
  const choices = bellSnoozeChoices(now, tz);
  return <Section title={`Reminders due (${dueBadge(total)})`}>
    <Label muted accessibilityLiveRegion="polite" testID="due-reminders-summary">{dueSummary(total)}</Label>
    {rows.map(row => <View key={row.id} testID={`due-reminder-${row.id}`} style={{ gap: theme.metrics.spaceNormal }}>
      <Label accessibilityLabel={row.accessibilityLabel} numberOfLines={2}>{row.title}</Label>
      <Label muted style={{ fontSize: theme.metrics.textUiSm }}>Due {row.when}</Label>
      <Row>
        <Button title="Open" accessibilityLabel={`Open ${row.title}`} onPress={() => router.push(itemRoute(null, row.itemId))} />
        <Button title="Snooze" accessibilityLabel={`Snooze reminder for ${row.title}`} selected={snoozing === row.id} onPress={() => setSnoozing(snoozing === row.id ? null : row.id)} />
        <Button title="Dismiss" accessibilityLabel={`Dismiss reminder for ${row.title}`} disabled={action.busy} onPress={() => { void action.run(async () => { await port.updateReminder(row.id, 'dismissed'); setMessage('Reminder dismissed.'); refresh(); }); }} />
      </Row>
      {snoozing === row.id && <Row>
        {choices.map(choice => <Button key={choice.id} title={choice.label} accessibilityLabel={`Snooze ${choice.label}`} disabled={action.busy}
          onPress={() => { void action.run(async () => { await port.updateReminder(row.id, 'snoozed', choice.until); setSnoozing(null); setMessage(`Snoozed: ${choice.label.toLowerCase()}.`); refresh(); }); }} />)}
      </Row>}
    </View>)}
    {total > rows.length && <Label muted>{total - rows.length} more are due.</Label>}
    <StatusLine error={action.error ?? loadError} message={message} />
  </Section>;
}
