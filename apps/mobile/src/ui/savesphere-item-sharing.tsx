import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import type { SaveSphereReplicaMarkKind } from '@dude-devtools/contracts/hub';
import { usePhoneOwner } from '../savesphere/owner/use-phone-owner';
import { chipsById, chipsOf, type MarkChip } from '../savesphere/sharing-ui/marks-model';
import { canShareItem, shareRoute, treatAsMineRoute, type ShareKind } from '../savesphere/sharing-ui/share-model';
import { describeSharingError, needsStepUp } from '../savesphere/sharing-ui/sharing-errors';
import { createSharingPort } from '../savesphere/sharing-ui/sharing-port';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label } from './primitives';
import { Confirm, MarkChips } from './savesphere-sharing-parts';
import { Row } from './structure-parts';

/** The share marks of one thing, from this phone's replica (32-SS6, Milestone 1083): they work offline and are as fresh as the last sync. */
export function useShareMark(kind: SaveSphereReplicaMarkKind, id: string | null) {
  const { runtime, revision } = useSaveSphere();
  const [found, setFound] = useState<{ readonly chips: readonly MarkChip[]; readonly guestWritten: boolean }>({ chips: [], guestWritten: false });
  useEffect(() => {
    if (runtime === null || id === null) { setFound({ chips: [], guestWritten: false }); return undefined; }
    let active = true;
    runtime.replica.listMarks(kind, [id]).then(([mark]) => { if (active) setFound({ chips: chipsOf(mark), guestWritten: mark?.guestWritten ?? false }); }).catch(() => undefined);
    return () => { active = false; };
  }, [runtime, kind, id, revision]);
  return found;
}

/** The chips of many items at once (list, search and inbox rows). */
export function useItemMarks(ids: readonly string[]): ReadonlyMap<string, readonly MarkChip[]> {
  const { runtime, revision } = useSaveSphere();
  const [marks, setMarks] = useState<ReadonlyMap<string, readonly MarkChip[]>>(new Map());
  const key = ids.join(' ');
  useEffect(() => {
    if (runtime === null || key === '') { setMarks(new Map()); return undefined; }
    let active = true;
    runtime.replica.listMarks('item', key.split(' ')).then(found => { if (active) setMarks(chipsById(found)); }).catch(() => undefined);
    return () => { active = false; };
  }, [runtime, key, revision]);
  return marks;
}

/** The marks and the "Share" action of a notebook, view or saved search. */
export function ShareActions({ kind, markKind, id, name }: { readonly kind: ShareKind; readonly markKind: SaveSphereReplicaMarkKind; readonly id: string; readonly name: string }) {
  const router = useRouter();
  const mark = useShareMark(markKind, id);
  return <Row>
    <Button testID={`share-${kind}`} title="Share" accessibilityLabel={`Share ${name}`} hint="Invite people or make a public link" onPress={() => router.push(shareRoute(kind, id))} />
    <MarkChips chips={mark.chips} />
  </Row>;
}

/** An item's share marks, its "Share" action and, for guest writing, the audited "Treat as mine" (PD-280; needs the Hub and the owner sign-in). */
export function SaveSphereItemSharing({ item }: { readonly item: { readonly id: string; readonly type: string; readonly trashedAt: string | null } }) {
  const router = useRouter();
  const { theme } = useWorkbench();
  const { runtime } = useSaveSphere();
  const { owner } = usePhoneOwner();
  const mark = useShareMark('item', item.id);
  const port = useMemo(() => (runtime === null || owner === null ? null : createSharingPort(owner, runtime.replica)), [runtime, owner]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const treat = async () => {
    if (port === null || busy) return;
    setBusy(true); setMessage('');
    try {
      await port.treatAsMine({ kind: 'item', itemId: item.id });
      setMessage('Treated as yours. The mark goes after the next sync.');
    } catch (error) {
      // This screen holds no password field: the screenshot-protected Sharing screen asks and finishes it.
      if (needsStepUp(error)) router.push(treatAsMineRoute(item.id));
      else setMessage(describeSharingError(error).message);
    }
    finally { setBusy(false); }
  };
  const shareable = canShareItem(item);
  if (!shareable && mark.chips.length === 0) return null;
  return <View style={{ gap: theme.metrics.spaceNormal }}>
    <MarkChips chips={mark.chips} />
    <Row>
      {shareable && <Button testID="share-item" title="Share" hint="Invite people or make a public link" onPress={() => router.push(shareRoute('item', item.id))} />}
      {mark.guestWritten && port !== null && <Confirm testID="treat-as-mine" label="Treat as mine" question="Treat everything a guest wrote in this item as yours? AI features then read it as your own." disabled={busy} onConfirm={() => { void treat(); }} />}
    </Row>
    <Label muted accessibilityLiveRegion="polite">{message}</Label>
  </View>;
}
