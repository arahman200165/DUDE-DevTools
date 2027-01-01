import { pinRows } from '../savesphere/sync-ui/pins-model';
import type { ReplicaItem } from '../savesphere/types';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { Button, Label, Section } from './primitives';
import { StatusLine, useAction } from './structure-parts';

/** The item's pinned fields, each removable (32-SS6, Milestone 1108). Nothing is rendered while there is none. */
export function SaveSphereItemPins({ item }: { readonly item: ReplicaItem }) {
  const { runtime } = useSaveSphere();
  const action = useAction();
  const rows = pinRows(item.pins);
  if (rows.length === 0 || runtime === null) return null;
  return <Section title="Pinned from AI changes">
    <Label muted>AI does not change these fields.</Label>
    {rows.map(row => <Button key={row.field} title={`Remove ${row.label.toLowerCase()} pin`} disabled={action.busy}
      onPress={() => { void action.run(async () => { await runtime.replica.ownerEdits.unsetPins(item.id, [row.field]); }); }} />)}
    <StatusLine error={action.error} />
  </Section>;
}
