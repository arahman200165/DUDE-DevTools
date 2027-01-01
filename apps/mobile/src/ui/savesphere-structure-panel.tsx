import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import type { SaveSphereReminder } from '@dude-devtools/contracts/hub';
import { deviceTimeZone } from '../savesphere/structure-ui/agenda-model';
import { propertyRows, relationIds, safeHref, type PropertyRowModel } from '../savesphere/structure-ui/property-model';
import { reminderRows, snoozeChoices } from '../savesphere/structure-ui/reminder-model';
import type { ItemProperties } from '../savesphere/structure-ui/structure-port';
import { errorText } from '../savesphere/structure-ui/errors';
import { useStructure } from '../savesphere/structure-ui/use-structure';
import { useWorkbench } from '../state/workbench-provider';
import { PropertyEditor } from './savesphere-property-editor';
import { Button, Label, Section } from './primitives';
import { Row, StatusLine, useAction } from './structure-parts';

/**
 * The structure panel of the item screen (32-SS5, Milestone 1021): the item's properties with an editor per kind and the reminders it has with Snooze and Dismiss. It is lazy (the item screen loads it with
 * `React.lazy`, so none of it is in the startup path) and works offline: every read is this device's, every edit is written here first and queued. The due-reminders list is on the home (`savesphere-due-reminders.tsx`, Milestone 1023); the local alarms are Milestone 1040.
 */
export function SaveSphereStructurePanel({ itemId }: { readonly itemId: string }) {
  const { theme } = useWorkbench();
  const { port, revision } = useStructure();
  const [props, setProps] = useState<ItemProperties | null>(null);
  const [titles, setTitles] = useState<ReadonlyMap<string, string | null>>(new Map());
  const [reminders, setReminders] = useState<readonly SaveSphereReminder[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [snoozing, setSnoozing] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const action = useAction();
  const tz = deviceTimeZone();

  useEffect(() => {
    let active = true;
    void (async () => {
      const loaded = await port.itemProperties(itemId);
      const [lookup, rows] = await Promise.all([port.titlesOf(relationIds(loaded)), port.remindersOf(itemId)]);
      if (!active) return;
      setProps(loaded); setTitles(lookup); setReminders(rows); setLoadError(null);
    })().catch(issue => { if (active) setLoadError(errorText(issue)); });
    return () => { active = false; };
  }, [port, itemId, revision, tick]);

  const write = useCallback((propertyId: string) => async (value: PropertyRowModel['value']): Promise<void> => {
    await port.setProperty(itemId, propertyId, value);
    setMessage('Saved on this phone. It syncs with your Hub when you sync.');
    setTick(value => value + 1);
  }, [port, itemId]);

  if (loadError !== null) return <Section title="Properties"><StatusLine error={loadError} /></Section>;
  if (props === null) return <Section title="Properties"><Label muted accessibilityLiveRegion="polite">Loading…</Label></Section>;
  const rows = propertyRows(props, titles);
  const now = new Date().toISOString();
  const reminderModels = reminderRows(reminders, now, tz);

  return <>
    <Section title="Properties">
      {rows.length === 0 && <Label muted>This type has no properties.</Label>}
      {rows.map(row => {
        const href = row.kind === 'url' ? safeHref(row.value) : null;
        const open = editing === row.id && row.editor !== null;
        return <View key={row.id} style={{ gap: theme.metrics.spaceMicro }}>
          <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{row.name}</Label>
          {!open && <Label accessibilityLabel={row.accessibilityLabel} selectable>{row.text}{href === null && row.kind === 'url' && row.value !== null ? ' (not a web link)' : ''}</Label>}
          {row.readOnly !== null && <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{row.readOnly}</Label>}
          {open && row.editor !== null && <PropertyEditor def={{ id: row.id, name: row.name, kind: row.kind, config: props.defs.find(def => def.id === row.id)!.config }} editor={row.editor} value={row.value} draft={row.draft} itemId={itemId} onCommit={write(row.id)} onDone={() => setEditing(null)} />}
          {!open && row.editor !== null && <View><Button title="Edit" accessibilityLabel={`Edit ${row.name}`} onPress={() => { setEditing(row.id); setMessage(null); }} /></View>}
        </View>;
      })}
      <StatusLine message={message} />
    </Section>
    <Section title="Reminders">
      {reminderModels.length === 0 && <Label muted>No reminders for this item.</Label>}
      {reminderModels.map(reminder => <View key={reminder.id} style={{ gap: theme.metrics.spaceNormal }}>
        <Label accessibilityLabel={reminder.accessibilityLabel}>{reminder.when}</Label>
        <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{reminder.kind} · {reminder.state}</Label>
        {(reminder.canSnooze || reminder.canDismiss) && <Row>
          {reminder.canSnooze && <Button title="Snooze" accessibilityLabel={`Snooze reminder, ${reminder.when}`} selected={snoozing === reminder.id} onPress={() => setSnoozing(snoozing === reminder.id ? null : reminder.id)} />}
          {reminder.canDismiss && <Button title="Dismiss" accessibilityLabel={`Dismiss reminder, ${reminder.when}`} disabled={action.busy} onPress={() => { void action.run(async () => { await port.updateReminder(reminder.id, 'dismissed'); setMessage('Reminder dismissed.'); setTick(value => value + 1); }); }} />}
        </Row>}
        {snoozing === reminder.id && <Row>
          {snoozeChoices(now, tz).map(choice => <Button key={choice.id} title={choice.label} accessibilityLabel={`Snooze ${choice.label}`} disabled={action.busy}
            onPress={() => { void action.run(async () => { await port.updateReminder(reminder.id, 'snoozed', choice.until); setSnoozing(null); setMessage(`Snoozed: ${choice.label.toLowerCase()}.`); setTick(value => value + 1); }); }} />)}
        </Row>}
      </View>)}
      <StatusLine error={action.error} />
    </Section>
  </>;
}
