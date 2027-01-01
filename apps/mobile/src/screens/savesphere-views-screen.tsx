import { useCallback, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import type { ItemPropertyValue, PropertyDefRecord, SavedSearchRecord, ViewRecord } from '@dude-devtools/savesphere/structure';
import { errorText } from '../savesphere/structure-ui/errors';
import { itemRoute } from '../savesphere/item-route';
import { useStructure } from '../savesphere/structure-ui/use-structure';
import { dateInputValue } from '../savesphere/structure-ui/property-model';
import { columnsOf, emptyViewText, mergePages, relationTargets, viewChoices, viewModel } from '../savesphere/structure-ui/view-model';
import type { RowModel } from '../savesphere/structure-ui/view-model';
import type { ReplicaQueryResult } from '../savesphere/types';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Label, Screen, Section } from '../ui/primitives';
import { PropertyEditor } from '../ui/savesphere-property-editor';
import type { EditorKind } from '../savesphere/structure-ui/property-model';
import { ShareActions } from '../ui/savesphere-item-sharing';
import { Row, StatusLine } from '../ui/structure-parts';

/**
 * Saved views and searches on Android (32-SS5, Milestone 1021; PD-245, PD-246): the view or search evaluated ON THIS PHONE (the same portable query model and formula engine as the Hub), shown as rows of cells, with
 * paging and groups. A cell with an editor opens it in place; the edit is the same validated, queued property write as the item panel. Works offline; a hybrid or semantic search is refused (it needs the Hub).
 */
export function SaveSphereViewsScreen() {
  const { theme } = useWorkbench();
  const router = useRouter();
  const { port, revision, ready } = useStructure();
  const [views, setViews] = useState<{ views: readonly ViewRecord[]; searches: readonly SavedSearchRecord[] } | null>(null);
  const [chosen, setChosen] = useState<{ id: string; kind: 'view' | 'search' } | null>(null);
  const [result, setResult] = useState<ReplicaQueryResult | null>(null);
  const [defs, setDefs] = useState<ReadonlyMap<string, PropertyDefRecord>>(new Map());
  const [titles, setTitles] = useState<ReadonlyMap<string, string | null>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    port.views().then(value => { if (active) { setViews(value); setError(null); } }).catch(issue => { if (active) setError(errorText(issue)); });
    return () => { active = false; };
  }, [port, revision]);

  const evaluate = useCallback(async (target: { id: string; kind: 'view' | 'search' }, cursor: string | null): Promise<ReplicaQueryResult> =>
    target.kind === 'view' ? port.evaluateView(target.id, { cursor }) : port.evaluateSavedSearch(target.id, { cursor }), [port]);

  /** Loads the first page of the chosen view or search, with the definitions its columns need and the titles of related items. */
  useEffect(() => {
    if (chosen === null) { setResult(null); return undefined; }
    let active = true;
    setLoading(true); setEditing(null);
    void (async () => {
      const first = await evaluate(chosen, null);
      const typeIds = [...new Set(first.rows.map(row => row.item.typeId ?? `builtin:${row.item.type}`))];
      const all = await port.defsOf(typeIds);
      const map = new Map(all.map(def => [def.id, def]));
      const columns = columnsOf(viewOf(views, chosen)?.visibleProperties ?? [], map);
      const related = await port.titlesOf(relationTargets(first, columns));
      if (!active) return;
      setResult(first); setDefs(map); setTitles(related); setError(null);
    })().catch(issue => { if (active) { setError(errorText(issue)); setResult(null); } }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [chosen, evaluate, port, revision, tick, views]);

  const more = (): void => {
    if (chosen === null || result === null || result.nextCursor === null) return;
    setLoading(true);
    evaluate(chosen, result.nextCursor).then(async next => {
      const typeIds = [...new Set(next.rows.map(row => row.item.typeId ?? `builtin:${row.item.type}`))].filter(id => !new Set([...defs.values()].map(def => def.typeId)).has(id));
      const extra = typeIds.length === 0 ? [] : await port.defsOf(typeIds);
      setDefs(current => new Map([...current, ...extra.map((def): [string, PropertyDefRecord] => [def.id, def])]));
      setResult(current => (current === null ? next : mergePages(current, next)));
    }).catch(issue => setError(errorText(issue))).finally(() => setLoading(false));
  };

  const choices = useMemo(() => (views === null ? [] : viewChoices(views.views, views.searches)), [views]);
  const model = useMemo(() => {
    if (result === null || chosen === null) return null;
    return viewModel(result, columnsOf(viewOf(views, chosen)?.visibleProperties ?? [], defs), titles);
  }, [result, chosen, views, defs, titles]);

  if (!ready) return <Screen><Label muted>SaveSphere is not available on this device.</Label></Screen>;
  return <Screen>
    <Label accessibilityRole="header" style={{ fontSize: theme.metrics.textUi + theme.metrics.spaceNormal, fontWeight: '700' }}>Views</Label>
    <Label muted>Saved views and searches are read on this phone, so they work without a connection.</Label>
    <StatusLine error={error} message={loading ? 'Loading…' : message} />
    <Section title="Choose">
      {views !== null && choices.length === 0 && <Label muted>No saved views or searches on this phone yet. Make them on the desktop app or the Hub, then sync.</Label>}
      {choices.map(choice => <Button key={`${choice.kind}:${choice.id}`} testID={`view-choice-${choice.id}`} title={choice.name} accessibilityLabel={choice.accessibilityLabel} selected={chosen?.id === choice.id && chosen.kind === choice.kind} onPress={() => { setChosen({ id: choice.id, kind: choice.kind }); setMessage(null); }} />)}
      {chosen !== null && choices.filter(choice => choice.id === chosen.id && choice.kind === chosen.kind).map(choice => <ShareActions key={`${choice.kind}:${choice.id}`} kind={choice.kind === 'view' ? 'view' : 'saved-search'} markKind={choice.kind === 'view' ? 'view' : 'saved-search'} id={choice.id} name={choice.name} />)}
    </Section>
    {model !== null && <Section title={`Results (${model.total}${model.hasMore ? '+' : ''})`}>
      {model.notes.map(note => <Label key={note} muted>{note}</Label>)}
      {model.total === 0 && <Label muted>{emptyViewText}</Label>}
      {model.groups.map(group => <View key={group.key ?? '(none)'} style={{ gap: theme.metrics.spaceNormal }}>
        {group.label !== '' && <Label accessibilityRole="header" style={{ fontWeight: '700' }}>{group.label}</Label>}
        {group.rows.map(row => <ResultRow key={row.itemId} row={row} editing={editing} setEditing={setEditing} onOpen={() => router.push(itemRoute(row.item.type, row.itemId))}
          onWrite={(propertyId, value) => port.setProperty(row.itemId, propertyId, value).then(() => { setMessage('Saved on this phone. It syncs with your Hub when you sync.'); setTick(count => count + 1); })} />)}
      </View>)}
      {model.hasMore && <Button title="Load more" disabled={loading} onPress={more} />}
    </Section>}
  </Screen>;
}

const viewOf = (views: { views: readonly ViewRecord[] } | null, chosen: { id: string; kind: string }): ViewRecord | undefined =>
  chosen.kind === 'view' ? views?.views.find(view => view.id === chosen.id) : undefined;

function ResultRow({ row, editing, setEditing, onOpen, onWrite }: {
  readonly row: RowModel; readonly editing: string | null; readonly setEditing: (key: string | null) => void; readonly onOpen: () => void;
  readonly onWrite: (propertyId: string, value: ItemPropertyValue | null) => Promise<void>;
}) {
  const { theme } = useWorkbench();
  return <View style={{ gap: theme.metrics.spaceNormal, padding: theme.metrics.spaceNormal, borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.metrics.radius }}>
    <Label accessibilityLabel={row.accessibilityLabel} style={{ fontWeight: '600' }} numberOfLines={2}>{row.title}</Label>
    {row.cells.map(cell => {
      const key = `${row.itemId}:${cell.propertyId}`;
      const open = editing === key && cell.def !== null;
      const value = (row.values[cell.propertyId] ?? null) as ItemPropertyValue | null;
      return <View key={cell.propertyId} style={{ gap: theme.metrics.spaceMicro }}>
        <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{cell.name}</Label>
        {!open && <Label accessibilityLabel={`${cell.name}: ${cell.text}`}>{cell.text}</Label>}
        {open && cell.def !== null && <CellEditor itemId={row.itemId} cell={cell} value={value} onWrite={onWrite} onDone={() => setEditing(null)} />}
        {!open && cell.editable && <View><Button title="Edit" accessibilityLabel={`Edit ${cell.name} of ${row.title}`} onPress={() => setEditing(key)} /></View>}
      </View>;
    })}
    <Row><Button title="Open" accessibilityLabel={`Open ${row.title}`} onPress={onOpen} /></Row>
  </View>;
}

function CellEditor({ itemId, cell, value, onWrite, onDone }: { readonly itemId: string; readonly cell: RowModel['cells'][number]; readonly value: ItemPropertyValue | null; readonly onWrite: (propertyId: string, value: ItemPropertyValue | null) => Promise<void>; readonly onDone: () => void }) {
  const def = cell.def as PropertyDefRecord;
  const editor = def.kind as EditorKind;
  const draft = value === null ? '' : def.kind === 'date' ? dateInputValue(def, value) : typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return <PropertyEditor def={def} editor={editor} value={value} draft={draft} itemId={itemId} onCommit={next => onWrite(def.id, next)} onDone={onDone} />;
}
