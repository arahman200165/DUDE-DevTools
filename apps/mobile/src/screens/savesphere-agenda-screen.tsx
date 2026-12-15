import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { AgendaBucket } from '@dude-devtools/savesphere/task';
import type { Agenda } from '../savesphere/structure-reads';
import { UNDO_WINDOW_MS, bucketModels, bucketTabLabel, completionMessage, deviceTimeZone, firstBucket, quickAddPreview, skipMessage } from '../savesphere/structure-ui/agenda-model';
import type { TaskRowModel } from '../savesphere/structure-ui/agenda-model';
import { errorText } from '../savesphere/structure-ui/errors';
import { itemRoute } from '../savesphere/item-route';
import { useStructure } from '../savesphere/structure-ui/use-structure';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label } from '../ui/primitives';
import { RowCard } from '../ui/savesphere-parts';
import { Row, StatusLine, useAction } from '../ui/structure-parts';

interface UndoOffer { readonly kind: 'complete' | 'skip'; readonly taskId: string; readonly completionId: string | null; readonly title: string }

/**
 * The Agenda on Android (32-SS5, Milestone 1021; PD-247, PD-262): the tasks of this device in five buckets, complete and skip with a ten second Undo, and a quick add that shows what it understood before saving. Everything
 * is answered by and written to the local replica, so it works with no network (a sync later carries the edits). Lazy: reached only through its route.
 */
export function SaveSphereAgendaScreen() {
  const { theme } = useWorkbench();
  const router = useRouter();
  const { port, revision, ready } = useStructure();
  const tz = useMemo(deviceTimeZone, []);
  const [agenda, setAgenda] = useState<Agenda | null>(null);
  const [bucket, setBucket] = useState<AgendaBucket | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [undo, setUndo] = useState<UndoOffer | null>(null);
  const [tick, setTick] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const action = useAction();

  useEffect(() => {
    let active = true;
    port.agenda(tz).then(value => { if (!active) return; setAgenda(value); setBucket(current => current ?? firstBucket(value)); setLoadError(null); }).catch(issue => { if (active) setLoadError(errorText(issue)); });
    return () => { active = false; };
  }, [port, tz, revision, tick]);
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);

  const offer = useCallback((next: UndoOffer | null) => {
    if (timer.current !== null) clearTimeout(timer.current);
    setUndo(next);
    if (next !== null) timer.current = setTimeout(() => setUndo(null), UNDO_WINDOW_MS);
  }, []);

  const preview = useMemo(() => quickAddPreview(text, { now: new Date().toISOString(), tz }), [text, tz]);
  const models = useMemo(() => (agenda === null ? [] : bucketModels(agenda)), [agenda]);
  const shown = models.find(model => model.info.id === bucket) ?? null;

  const complete = (row: TaskRowModel): void => { void action.run(async () => {
    const done = await port.completeTask(row.itemId, tz);
    setMessage(completionMessage(row.title, done.advanced)); offer({ kind: 'complete', taskId: row.itemId, completionId: done.completionId, title: row.title }); setTick(value => value + 1);
  }); };
  const skip = (row: TaskRowModel): void => { void action.run(async () => {
    await port.skipTask(row.itemId, tz);
    setMessage(skipMessage(row.title)); offer({ kind: 'skip', taskId: row.itemId, completionId: null, title: row.title }); setTick(value => value + 1);
  }); };
  const undoLast = (): void => {
    const target = undo;
    if (target === null) return;
    void action.run(async () => {
      if (target.kind === 'complete' && target.completionId !== null) await port.undoComplete(target.taskId, target.completionId); else await port.undoSkip(target.taskId);
      setMessage(`Undid “${target.title}”.`); offer(null); setTick(value => value + 1);
    });
  };
  const add = (): void => { if (!preview.canSave) return; void action.run(async () => {
    await port.createTask(preview.title, preview.writes);
    setText(''); setMessage(`Added “${preview.title}”. It syncs with your Hub when you sync.`); setTick(value => value + 1);
  }); };

  const header = <View style={{ gap: theme.metrics.spaceNormal, padding: theme.metrics.spacePanel }}>
    <Field label="Add a task" value={text} onChangeText={setText} autoCorrect={false} placeholder="buy milk tomorrow 5pm !high" returnKeyType="done" onSubmitEditing={add} maxLength={500} />
    {preview.chips.length > 0 && <Label muted accessibilityLiveRegion="polite" accessibilityLabel={`Understood: ${preview.chips.join(', ')}`}>{preview.chips.join(' · ')}</Label>}
    {preview.problem !== null && <Label muted>{preview.problem}</Label>}
    <Row><Button testID="agenda-add" title="Add task" disabled={!preview.canSave || action.busy} hint="Saves the task on this phone" onPress={add} /></Row>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.metrics.spaceNormal }}>
      {models.map(model => <Button key={model.info.id} testID={`agenda-bucket-${model.info.id}`} title={`${model.info.label} ${model.count}`} accessibilityLabel={bucketTabLabel(model)} selected={bucket === model.info.id} onPress={() => setBucket(model.info.id)} />)}
    </ScrollView>
    <StatusLine error={action.error ?? loadError} message={message} />
    {undo !== null && <Row><Button testID="agenda-undo" title="Undo" accessibilityLabel={`Undo ${undo.kind === 'complete' ? 'completing' : 'skipping'} ${undo.title}`} disabled={action.busy} onPress={undoLast} /></Row>}
  </View>;

  if (!ready) return <View style={{ padding: theme.metrics.spacePanel }}><Label muted>SaveSphere is not available on this device.</Label></View>;
  return <FlatList data={shown?.rows ?? []} keyExtractor={row => row.itemId} ListHeaderComponent={header} keyboardShouldPersistTaps="handled" style={{ backgroundColor: theme.colors.bg }}
    renderItem={({ item }) => <TaskRow row={item} busy={action.busy} onOpen={() => router.push(itemRoute('task', item.itemId))} onComplete={() => complete(item)} onSkip={() => skip(item)} />}
    ListEmptyComponent={agenda === null && loadError === null ? <ActivityIndicator accessibilityLabel="Loading" color={theme.colors.accent} style={{ padding: theme.metrics.spacePanel }} /> : <View style={{ padding: theme.metrics.spacePanel }}><Label muted>{shown?.info.empty ?? ''}</Label></View>} />;
}

function TaskRow({ row, busy, onOpen, onComplete, onSkip }: { readonly row: TaskRowModel; readonly busy: boolean; readonly onOpen: () => void; readonly onComplete: () => void; readonly onSkip: () => void }) {
  const { theme } = useWorkbench();
  return <View style={{ borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
    <RowCard accessibilityLabel={row.accessibilityLabel} onPress={onOpen}>
      <Label style={{ fontWeight: '600', textDecorationLine: row.done ? 'line-through' : 'none' }} numberOfLines={2}>{row.title}</Label>
      {row.meta !== '' && <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{row.meta}</Label>}
    </RowCard>
    {(row.canComplete || row.canSkip) && <View style={{ paddingHorizontal: theme.metrics.spaceNormal, paddingBottom: theme.metrics.spaceNormal }}><Row>
      {row.canComplete && <Button title="Complete" accessibilityLabel={`Complete ${row.title}`} disabled={busy} onPress={onComplete} />}
      {row.canSkip && <Button title="Skip" accessibilityLabel={`Skip this occurrence of ${row.title}`} disabled={busy} onPress={onSkip} />}
    </Row></View>}
  </View>;
}
