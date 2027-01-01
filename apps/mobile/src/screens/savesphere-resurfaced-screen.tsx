import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { itemRoute } from '../savesphere/item-route';
import { ACTION_NOTICE, EMPTY_TEXT, PHONE_RULES_NOTE, SNOOZE_CHOICES, cutText, groupRows, snoozeUntil, type ResurfaceList, type ResurfaceRow } from '../savesphere/resurface-ui/resurface-model';
import { createResurfacePort } from '../savesphere/resurface-ui/resurface-port';
import { deviceTimeZone } from '../savesphere/structure-ui/agenda-model';
import type { ReplicaItem } from '../savesphere/types';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Screen, Section } from '../ui/primitives';
import { Row, StatusLine, useAction } from '../ui/structure-parts';

/** Resurfaced (32-SS6, Milestone 1108; PD-259, PD-290): worked out from the replica, so it works offline. Dismiss, snooze and never are queued like any edit, and the last one can be undone. */
export function SaveSphereResurfacedScreen() {
  const router = useRouter();
  const { theme } = useWorkbench();
  const { runtime, revision } = useSaveSphere();
  const port = useMemo(() => (runtime === null ? null : createResurfacePort(runtime.replica)), [runtime]);
  const [mode, setMode] = useState<'home' | 'review'>('home');
  const [list, setList] = useState<ResurfaceList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [done, setDone] = useState<{ readonly itemId: string; readonly notice: string } | null>(null);
  const action = useAction();
  const tz = useMemo(deviceTimeZone, []);

  useEffect(() => {
    if (port === null) return undefined;
    let active = true;
    port.list({ mode, now: new Date().toISOString(), tz })
      .then(found => { if (active) { setList(found); setLoadError(null); } })
      .catch(() => { if (active) setLoadError('The list could not be read from this device.'); });
    return () => { active = false; };
  }, [port, mode, tz, revision]);

  if (port === null) return <Screen><Label muted>SaveSphere is not available on this device.</Label></Screen>;

  const choose = (row: ResurfaceRow, kind: 'dismiss' | 'snooze' | 'never', until?: string): void => {
    void action.run(async () => { await port.act(row.itemId, kind, until); setDone({ itemId: row.itemId, notice: ACTION_NOTICE[kind] }); });
  };
  const name = (row: ResurfaceRow): string => (row.title.trim() === '' ? 'Untitled' : row.title);

  return <Screen>
    <Label muted>{PHONE_RULES_NOTE}</Label>
    <Row>
      <Button title="Today" selected={mode === 'home'} onPress={() => setMode('home')} />
      <Button title="Everything" accessibilityLabel="Everything, without the daily limits" selected={mode === 'review'} onPress={() => setMode('review')} />
    </Row>
    <StatusLine error={loadError ?? action.error} message={done?.notice} />
    {done !== null && <View><Button title="Undo" disabled={action.busy} onPress={() => { void action.run(async () => { await port.undo(done.itemId); setDone(null); }); }} /></View>}
    {list === null && loadError === null && <Label muted accessibilityLiveRegion="polite">Loading…</Label>}
    {list !== null && list.rows.length === 0 && <Label muted>{EMPTY_TEXT[list.empty ?? 'nothing-due']}</Label>}
    {list !== null && groupRows(list.rows).map(group => <Section key={group.rule} title={group.title}>
      {group.rows.map(row => <View key={row.itemId} style={{ gap: theme.metrics.spaceNormal }}>
        <Label style={{ fontWeight: '600' }}>{name(row)}</Label>
        <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{row.reason}</Label>
        <Row>
          <Button title="Open" accessibilityLabel={`Open ${name(row)}`} onPress={() => router.push(itemRoute(row.type as ReplicaItem['type'], row.itemId))} />
          {SNOOZE_CHOICES.map(choice => <Button key={choice.id} title={choice.label} accessibilityLabel={`${choice.label}: ${name(row)}`} disabled={action.busy} onPress={() => choose(row, 'snooze', snoozeUntil(choice.days, new Date()))} />)}
          <Button title="Dismiss" accessibilityLabel={`Dismiss ${name(row)}`} disabled={action.busy} onPress={() => choose(row, 'dismiss')} />
          <Button title="Never" accessibilityLabel={`Never resurface ${name(row)}`} disabled={action.busy} onPress={() => choose(row, 'never')} />
        </Row>
      </View>)}
    </Section>)}
    {list !== null && cutText(list.cut) !== '' && <Label muted>{cutText(list.cut)}</Label>}
  </Screen>;
}
