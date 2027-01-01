import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { itemRoute } from '../savesphere/item-route';
import { itemTitle, saveChip } from '../savesphere/item-model';
import type { ItemSaveRow } from '../savesphere/save-state';
import { pendingLines } from '../savesphere/sync-ui/pending-model';
import type { ReplicaItem } from '../savesphere/types';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Screen, Section } from '../ui/primitives';
import { SaveStateChip, toneColor } from '../ui/savesphere-parts';

const SHOWN_MAX = 100;

/** "Waiting to sync" (32-SS6, Milestone 1108): the items with changes the Hub has not confirmed, refused or in conflict. Reads the replica only; "Sync now" is the existing foreground sync. */
export function SaveSpherePendingScreen() {
  const router = useRouter();
  const { theme, actions } = useWorkbench();
  const { runtime, snapshot, revision } = useSaveSphere();
  const [rows, setRows] = useState<ReadonlyArray<{ readonly row: ItemSaveRow; readonly item: ReplicaItem | null }>>([]);

  useEffect(() => {
    if (runtime === null) return undefined;
    let active = true;
    void (async () => {
      const states = await runtime.replica.itemSaveStates();
      const found = await Promise.all(states.map(async (row, index) => ({ row, item: index < SHOWN_MAX ? await runtime.replica.getItem(row.itemId) : null })));
      if (active) setRows(found);
    })().catch(() => undefined);
    return () => { active = false; };
  }, [runtime, revision]);

  if (snapshot === null) return <Screen><Label muted>SaveSphere is not available on this device.</Label></Screen>;
  return <Screen>
    {pendingLines(snapshot.save, rows.map(entry => entry.row)).map(line => <Label key={line} accessibilityLiveRegion="polite">{line}</Label>)}
    <Button testID="pending-sync" title="Sync now" disabled={!snapshot.connected} onPress={() => { void actions.syncNow().catch(() => undefined); }} />
    {rows.length > 0 && <Section title="Items">
      {rows.slice(0, SHOWN_MAX).map(({ row, item }) => <View key={row.itemId} style={{ gap: theme.metrics.spaceMicro }}>
        <Label style={{ fontWeight: '600' }}>{item === null ? 'An item that is not on this phone' : itemTitle(item)}</Label>
        <SaveStateChip chip={saveChip(row)} />
        {row.conflict && <Label style={{ color: toneColor(theme, 'warn') }}>Conflict to review</Label>}
        {row.error !== null && <Label muted>{row.error}</Label>}
        {item !== null && <Button title="Open" accessibilityLabel={`Open ${itemTitle(item)}`} onPress={() => router.push(itemRoute(item.type, item.id))} />}
      </View>)}
      {rows.length > SHOWN_MAX && <Label muted>{rows.length - SHOWN_MAX} more items are not listed.</Label>}
    </Section>}
  </Screen>;
}
