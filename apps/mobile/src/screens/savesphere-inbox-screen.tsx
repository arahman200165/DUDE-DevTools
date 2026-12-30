import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Linking, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { handOff } from '../savesphere/ask-ui/ask-model';
import type { InboxCounts, InboxTab } from '@dude-devtools/savesphere/inbox';
import { INBOX_PAGE_DEFAULT } from '@dude-devtools/savesphere/inbox';
import type { InboxEntryRow } from '../savesphere/inbox-reads';
import { INBOX_TAB_INFO, EMPTY_COUNTS, UNDO_TRASH_MS, describeOutcome, parseSnoozePick, parseTagList, pruneSelection, queueBanner, selectAll, selectionLabel, settledIds, snapshotOf, snoozeFilterFor, snoozePresets, tabAccessibilityLabel, tabTitle, toInboxRow, toggleSelected, trashMessage, wakeDelay, NO_NOTEBOOKS, SUGGESTIONS_OPEN_LABEL, suggestionsSlotView } from '../savesphere/inbox-ui/inbox-model';
import type { InboxRowModel, TrashedSnapshot } from '../savesphere/inbox-ui/inbox-model';
import type { InboxPort, NotebookOption } from '../savesphere/inbox-ui/inbox-port';
import type { InboxTriageRequest } from '../savesphere/inbox-triage';
import { useInbox } from '../savesphere/inbox-ui/use-inbox';
import { itemRoute } from '../savesphere/item-route';
import { deviceTimeZone } from '../savesphere/structure-ui/agenda-model';
import { errorText } from '../savesphere/structure-ui/errors';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label } from '../ui/primitives';
import { Row, StatusLine, useAction } from '../ui/structure-parts';
import { useItemMarks } from '../ui/savesphere-item-sharing';
import { UNCHECKED_WARNING, filingLines, type FilingRequest, type MarkChip } from '../savesphere/sharing-ui/marks-model';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useBoxStyle } from '../ui/savesphere-sharing-parts';

type Panel = { readonly kind: 'file' | 'snooze' | 'tag'; readonly ids: readonly string[] };
interface UndoOffer { readonly snapshots: readonly TrashedSnapshot[] }

/**
 * The Inbox on Android (32-SS5, Milestone 1022; PD-261): what you captured and have not triaged, read from this phone's replica (snooze is evaluated when the list is read, so a snoozed item comes back by itself and
 * a vault item is never here). Each row has Done and Archive, and More for File, Snooze, Tag, To task and Trash (Trash is the soft delete with a ten second Undo; nothing here purges). A long press selects, and a
 * selection can be filed, tagged or archived in one go. Every action is written to this phone and queued; pulling down runs the ONE foreground sync (PD-096: no background sync). Lazy: reached only through its route.
 */
export function SaveSphereInboxScreen() {
  const { theme, actions, snapshot } = useWorkbench();
  const router = useRouter();
  const { port, revision, ready, connected, waiting, failed } = useInbox();
  const tz = useMemo(deviceTimeZone, []);
  const [tab, setTab] = useState<InboxTab>('all');
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [entries, setEntries] = useState<readonly InboxEntryRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [counts, setCounts] = useState<InboxCounts>(EMPTY_COUNTS);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [undo, setUndo] = useState<UndoOffer | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);
  const [paging, setPaging] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const action = useAction();
  const { runtime } = useSaveSphere();
  const box = useBoxStyle();
  const marks = useItemMarks(entries.map(entry => entry.item.id));
  /** A change that would make something visible to someone else waits here for an answer (PD-271). */
  const [warning, setWarning] = useState<{ readonly lines: readonly string[]; readonly go: () => void } | null>(null);
  const slot = useMemo(() => suggestionsSlotView(snapshot.connection), [snapshot.connection]);
  const [slotMessage, setSlotMessage] = useState<string | null>(null);
  const openSlot = async (url: string) => { setSlotMessage((await handOff(slot.plan, url, target => Linking.openURL(target))).message); };

  useEffect(() => {
    if (!ready) return undefined;
    let active = true;
    Promise.all([port.list({ tab, snoozed: snoozeFilterFor(showSnoozed), limit: INBOX_PAGE_DEFAULT }), port.count()]).then(([page, count]) => {
      if (!active) return;
      setEntries(page.entries); setNextCursor(page.nextCursor); setCounts(count); setLoaded(true); setLoadError(null);
      setSelected(current => pruneSelection(current, page.entries.map(entry => entry.item.id)));
    }).catch(issue => { if (active) { setLoadError(errorText(issue)); setLoaded(true); } });
    return () => { active = false; };
  }, [port, ready, tab, showSnoozed, revision, tick]);
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);

  // A snoozed item comes back at its time: nothing clears a snooze, so the screen reads the list again when the earliest one ends (while it is open; no alarm is set and nothing runs in the background).
  useEffect(() => {
    const delay = wakeDelay(counts.nextWakeAt, Date.now());
    if (delay === null) return undefined;
    const wake = setTimeout(() => setTick(value => value + 1), delay);
    return () => clearTimeout(wake);
  }, [counts.nextWakeAt]);

  const offer = useCallback((next: UndoOffer | null) => {
    if (timer.current !== null) clearTimeout(timer.current);
    setUndo(next);
    if (next !== null) timer.current = setTimeout(() => setUndo(null), UNDO_TRASH_MS);
  }, []);

  const now = Date.now();
  const rows = useMemo(() => entries.map(entry => ({ entry, row: toInboxRow(entry, now) })), [entries, now]);
  const byId = useMemo(() => new Map(entries.map(entry => [entry.item.id, entry])), [entries]);
  const info = INBOX_TAB_INFO.find(candidate => candidate.id === tab) ?? INBOX_TAB_INFO[0];
  const selecting = selected.size > 0;

  const moreRows = (): void => {
    if (nextCursor === null || paging) return;
    setPaging(true);
    port.list({ tab, snoozed: snoozeFilterFor(showSnoozed), limit: INBOX_PAGE_DEFAULT, cursor: nextCursor })
      .then(page => { setEntries(current => [...current, ...page.entries.filter(entry => !current.some(have => have.item.id === entry.item.id))]); setNextCursor(page.nextCursor); })
      .catch(issue => setLoadError(errorText(issue))).finally(() => setPaging(false));
  };

  const refresh = (): void => {
    setRefreshing(true);
    // The existing foreground sync trigger only (PD-096); it is a no-op while not connected, and the list is read from this phone either way.
    void actions.syncNow().catch(() => undefined).finally(() => { setTick(value => value + 1); setRefreshing(false); });
  };

  /** The sentences to ask about before filing into a shared notebook, or turning an item of a task-list-shared notebook into a task. */
  const filingWarnings = async (ids: readonly string[], request: InboxTriageRequest): Promise<readonly string[]> => {
    if (runtime === null || (request.action !== 'file' && request.action !== 'convert-to-task')) return [];
    const chosen = ids.map(id => byId.get(id)).filter((entry): entry is InboxEntryRow => entry !== undefined);
    const one = chosen.length === 1;
    const filing: FilingRequest = request.action === 'file'
      ? { notebookIds: request.collectionId === undefined ? [] : [request.collectionId], itemTypes: chosen.map(entry => entry.item.type), what: one ? 'this item' : 'these items' }
      : { notebookIds: chosen.flatMap(entry => entry.item.collectionIds), itemTypes: ['task'], taskListsOnly: true, what: one ? 'this task' : 'these tasks' };
    if (filing.notebookIds.length === 0) return [];
    try {
      const [found, collections] = await Promise.all([runtime.replica.listMarks('collection', filing.notebookIds), runtime.replica.listCollections()]);
      return filingLines(found, new Map(collections.map(entry => [entry.id, entry.name])), filing);
    } catch { return [UNCHECKED_WARNING]; }
  };

  const triage = (ids: readonly string[], request: InboxTriageRequest, confirmed = false): void => { void action.run(async () => {
    if (!confirmed) {
      const lines = await filingWarnings(ids, request);
      if (lines.length > 0) { setWarning({ lines, go: () => triage(ids, request, true) }); return; }
    }
    setWarning(null);
    const titles = ids.map(id => byId.get(id)).filter((entry): entry is InboxEntryRow => entry !== undefined);
    const outcome = await port.triage(ids, request);
    if (request.action === 'trash' && outcome.failed === 0) setMessage(trashMessage(titles.map(entry => snapshotOf(entry).title), outcome.applied)); else setMessage(describeOutcome(outcome));
    if (request.action === 'trash' && outcome.applied > 0) {
      const settled = settledIds(outcome);
      offer({ snapshots: titles.filter(entry => settled.has(entry.item.id)).map(snapshotOf) });
    } else offer(null);
    setSelected(new Set()); setPanel(null); setExpanded(null); setTick(value => value + 1);
  }); };

  const undoTrash = (): void => {
    const target = undo;
    if (target === null) return;
    void action.run(async () => { await port.undoTrash(target.snapshots); setMessage(target.snapshots.length === 1 ? `Put “${target.snapshots[0].title}” back in the inbox.` : `Put ${target.snapshots.length} items back in the inbox.`); offer(null); setTick(value => value + 1); });
  };

  const banner = queueBanner({ connected, waiting, failed });
  const bulk = [...selected];

  const header = <View style={{ gap: theme.metrics.spaceNormal, padding: theme.metrics.spacePanel }}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.metrics.spaceNormal }}>
      {INBOX_TAB_INFO.map(candidate => <Button key={candidate.id} testID={`inbox-tab-${candidate.id}`} title={tabTitle(candidate, counts)} accessibilityLabel={tabAccessibilityLabel(candidate, counts)} selected={tab === candidate.id} onPress={() => { setTab(candidate.id); setSelected(new Set()); }} />)}
      <Button testID="inbox-snoozed-toggle" title={showSnoozed ? 'Back to the inbox' : `Snoozed ${counts.snoozed}`} accessibilityLabel={showSnoozed ? 'Show the inbox again' : `Show snoozed items, ${counts.snoozed}`} selected={showSnoozed} onPress={() => { setShowSnoozed(value => !value); setSelected(new Set()); }} />
    </ScrollView>
    {banner !== null && <Label testID="inbox-banner" muted accessibilityLiveRegion="polite">{banner}</Label>}
    <View testID="inbox-suggestions" accessible={false} style={{ gap: theme.metrics.spaceMicro, padding: theme.metrics.spaceNormal, borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.metrics.radius }}>
      <Label accessibilityRole="header" style={{ fontWeight: '600' }}>{slot.title}</Label>
      <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{slot.text}</Label>
      <Label muted testID="inbox-suggestions-note" style={{ fontSize: theme.metrics.textUiSm }}>{slot.note}</Label>
      {slot.url !== null && <Button testID="inbox-suggestions-open" title={SUGGESTIONS_OPEN_LABEL} hint={`Opens ${slot.domain ?? 'your Hub'} in your browser`} onPress={() => { void openSlot(slot.url!); }} />}
      {slotMessage !== null && <Label accessibilityRole="alert" testID="inbox-suggestions-open-failed">{slotMessage}</Label>}
    </View>
    {selecting && <View style={{ gap: theme.metrics.spaceNormal }}>
      <Label accessibilityLiveRegion="polite" style={{ fontWeight: '600' }}>{selectionLabel(selected.size)}</Label>
      <Row>
        <Button testID="inbox-bulk-file" title="File" accessibilityLabel={`File ${selectionLabel(selected.size)}`} disabled={action.busy} onPress={() => setPanel({ kind: 'file', ids: bulk })} />
        <Button testID="inbox-bulk-tag" title="Tag" accessibilityLabel={`Tag ${selectionLabel(selected.size)}`} disabled={action.busy} onPress={() => setPanel({ kind: 'tag', ids: bulk })} />
        <Button testID="inbox-bulk-archive" title="Archive" accessibilityLabel={`Archive ${selectionLabel(selected.size)}`} disabled={action.busy} onPress={() => triage(bulk, { action: 'archive' })} />
        <Button title="Select all" disabled={action.busy} onPress={() => setSelected(selectAll(rows.map(entry => entry.row.id)))} />
        <Button title="Clear" accessibilityLabel="Clear the selection" onPress={() => { setSelected(new Set()); setPanel(null); }} />
      </Row>
    </View>}
    {panel !== null && <PanelView port={port} panel={panel} tz={tz} busy={action.busy} onCancel={() => setPanel(null)} onFile={(id) => triage(panel.ids, { action: 'file', collectionId: id })} onTag={(tags) => triage(panel.ids, { action: 'tag', tags })} onSnooze={(until) => triage(panel.ids, { action: 'snooze', until })} />}
    {warning !== null && <View testID="inbox-filing-warning" accessibilityLiveRegion="assertive" style={box}>
      <Label accessibilityRole="header" style={{ fontWeight: '700' }}>This will be visible to others</Label>
      {warning.lines.map(line => <Label key={line} accessibilityRole="alert">{line}</Label>)}
      <Row>
        <Button testID="inbox-filing-cancel" title="Cancel" onPress={() => setWarning(null)} />
        <Button testID="inbox-filing-continue" title="Continue" disabled={action.busy} onPress={warning.go} />
      </Row>
    </View>}
    <StatusLine error={action.error ?? loadError} message={message} />
    {undo !== null && <Row><Button testID="inbox-undo" title="Undo" accessibilityLabel={undo.snapshots.length === 1 ? `Undo moving ${undo.snapshots[0].title} to the trash` : `Undo moving ${undo.snapshots.length} items to the trash`} disabled={action.busy} onPress={undoTrash} /></Row>}
  </View>;

  if (!ready) return <View style={{ padding: theme.metrics.spacePanel }}><Label muted>SaveSphere is not available on this device.</Label></View>;
  return <FlatList data={rows} keyExtractor={entry => entry.row.id} ListHeaderComponent={header} keyboardShouldPersistTaps="handled" style={{ backgroundColor: theme.colors.bg }} extraData={`${selected.size}|${expanded}|${action.busy}|${marks.size}`}
    refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} colors={[theme.colors.accent]} progressBackgroundColor={theme.colors.panel} />}
    renderItem={({ item }) => <InboxRow row={item.row} marks={marks.get(item.row.id)} selected={selected.has(item.row.id)} selecting={selecting} expanded={expanded === item.row.id} busy={action.busy} snoozedView={showSnoozed}
      onOpen={() => router.push(itemRoute(item.row.type, item.row.id))} onToggle={() => setSelected(current => toggleSelected(current, item.row.id))} onMore={() => setExpanded(current => (current === item.row.id ? null : item.row.id))}
      onAct={(request) => triage([item.row.id], request)} onPanel={(kind) => setPanel({ kind, ids: [item.row.id] })} />}
    onEndReached={moreRows} onEndReachedThreshold={0.5}
    ListFooterComponent={paging ? <ActivityIndicator accessibilityLabel="Loading" color={theme.colors.accent} style={{ padding: theme.metrics.spacePanel }} /> : null}
    ListEmptyComponent={!loaded ? <ActivityIndicator accessibilityLabel="Loading" color={theme.colors.accent} style={{ padding: theme.metrics.spacePanel }} /> : <View style={{ padding: theme.metrics.spacePanel }}><Label muted>{showSnoozed ? 'No item is snoozed.' : info.empty}</Label></View>} />;
}

function InboxRow({ row, marks, selected, selecting, expanded, busy, snoozedView, onOpen, onToggle, onMore, onAct, onPanel }: {
  readonly row: InboxRowModel; readonly marks?: readonly MarkChip[]; readonly selected: boolean; readonly selecting: boolean; readonly expanded: boolean; readonly busy: boolean; readonly snoozedView: boolean;
  readonly onOpen: () => void; readonly onToggle: () => void; readonly onMore: () => void; readonly onAct: (request: InboxTriageRequest) => void; readonly onPanel: (kind: 'file' | 'snooze' | 'tag') => void;
}) {
  const { theme } = useWorkbench();
  const [focused, setFocused] = useState(false);
  const shared = (marks ?? []).map(mark => mark.label).join(' · ');
  return <View style={{ borderBottomWidth: 1, borderBottomColor: theme.colors.border, backgroundColor: selected ? theme.colors.panelElevated : theme.colors.bg }}>
    <Pressable testID={`inbox-row-${row.id}`} accessibilityRole="button" accessibilityLabel={[row.accessibilityLabel, shared, selecting ? (selected ? 'Selected' : 'Not selected') : ''].filter(Boolean).join('. ')}
      accessibilityHint={selecting ? 'Double tap to select or deselect' : 'Double tap to open. Long press to select'} accessibilityState={{ selected }} onPress={selecting ? onToggle : onOpen} onLongPress={onToggle}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={{ minHeight: theme.metrics.touchMin, gap: theme.metrics.spaceMicro, padding: theme.metrics.spaceNormal, borderWidth: focused ? theme.metrics.focusWidth : 0, borderColor: theme.colors.accent }}>
      <Label style={{ fontWeight: '600' }} numberOfLines={2}>{selected ? '[Selected] ' : ''}{row.title}</Label>
      <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{[row.typeLabel, row.reason, `captured ${row.captured}`, ...(row.host === null ? [] : [row.host])].join(' · ')}</Label>
      {row.snoozed !== null && <Label style={{ fontSize: theme.metrics.textUiSm }}>{row.snoozed}</Label>}
      {row.tags.length > 0 && <Label muted style={{ fontSize: theme.metrics.textUiSm }} numberOfLines={1}>{row.tags.map(tag => `#${tag}`).join(' ')}</Label>}
      {row.flags.length > 0 && <Label muted style={{ fontSize: theme.metrics.textUiSm }}>{row.flags.join(' · ')}</Label>}
      {shared !== '' && <Label style={{ fontSize: theme.metrics.textUiSm }}>{shared}</Label>}
    </Pressable>
    {!selecting && <View style={{ paddingHorizontal: theme.metrics.spaceNormal, paddingBottom: theme.metrics.spaceNormal, gap: theme.metrics.spaceNormal }}>
      <Row>
        {snoozedView
          ? <Button title="Bring back" accessibilityLabel={`Bring back ${row.title} now`} disabled={busy} onPress={() => onAct({ action: 'unsnooze' })} />
          : <Button title="Done" accessibilityLabel={`Mark ${row.title} done`} disabled={busy || !row.canFinishHere} hint={row.canFinishHere ? undefined : 'Needs the Hub'} onPress={() => onAct({ action: 'done' })} />}
        <Button title="Archive" accessibilityLabel={`Archive ${row.title}`} disabled={busy} onPress={() => onAct({ action: 'archive' })} />
        <Button title={expanded ? 'Less' : 'More'} accessibilityLabel={`${expanded ? 'Hide' : 'Show'} more actions for ${row.title}`} selected={expanded} onPress={onMore} />
      </Row>
      {expanded && <Row>
        <Button title="File" accessibilityLabel={`File ${row.title} into a notebook`} disabled={busy} onPress={() => onPanel('file')} />
        <Button title="Snooze" accessibilityLabel={`Snooze ${row.title}`} disabled={busy || !row.canFinishHere} hint={row.canFinishHere ? undefined : 'Needs the Hub'} onPress={() => onPanel('snooze')} />
        <Button title="Tag" accessibilityLabel={`Tag ${row.title}`} disabled={busy} onPress={() => onPanel('tag')} />
        <Button title="To task" accessibilityLabel={`Turn ${row.title} into a task`} disabled={busy || !row.canConvert} hint="Creates a task linked to this item" onPress={() => onAct({ action: 'convert-to-task' })} />
        <Button title="Trash" accessibilityLabel={`Move ${row.title} to the trash`} disabled={busy || !row.canFinishHere} hint={row.canFinishHere ? 'You can undo for a few seconds' : 'Needs the Hub'} onPress={() => onAct({ action: 'trash' })} />
      </Row>}
    </View>}
  </View>;
}

function PanelView({ port, panel, tz, busy, onCancel, onFile, onTag, onSnooze }: {
  readonly port: InboxPort; readonly panel: Panel; readonly tz: string; readonly busy: boolean; readonly onCancel: () => void; readonly onFile: (collectionId: string) => void; readonly onTag: (tags: readonly string[]) => void; readonly onSnooze: (until: string) => void;
}) {
  const { theme } = useWorkbench();
  const [notebooks, setNotebooks] = useState<readonly NotebookOption[] | null>(null);
  const [known, setKnown] = useState<readonly string[]>([]);
  const [text, setText] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const subject = panel.ids.length === 1 ? 'this item' : `${panel.ids.length} items`;

  useEffect(() => {
    let active = true;
    if (panel.kind === 'file') port.notebooks().then(list => { if (active) setNotebooks(list); }).catch(issue => { if (active) setError(errorText(issue)); });
    if (panel.kind === 'tag') port.tags().then(list => { if (active) setKnown(list.slice(0, 12)); }).catch(() => undefined);
    return () => { active = false; };
  }, [port, panel.kind]);

  const box = { gap: theme.metrics.spaceNormal, padding: theme.metrics.spaceNormal, borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.metrics.radius } as const;
  if (panel.kind === 'file') return <View style={box}>
    <Label accessibilityRole="header" style={{ fontWeight: '700' }}>{`File ${subject} into`}</Label>
    {error !== null && <Label accessibilityRole="alert" style={{ color: theme.status.error }}>! {error}</Label>}
    {notebooks === null ? <ActivityIndicator accessibilityLabel="Loading" color={theme.colors.accent} /> : notebooks.length === 0 ? <Label muted>{NO_NOTEBOOKS}</Label>
      : <Row>{notebooks.map(book => <Button key={book.id} title={book.depth > 0 ? `${book.name} (sub)` : book.name} accessibilityLabel={`File into ${book.name}`} disabled={busy} onPress={() => onFile(book.id)} />)}</Row>}
    <Row><Button title="Cancel" accessibilityLabel="Cancel filing" onPress={onCancel} /></Row>
  </View>;
  if (panel.kind === 'tag') {
    const names = parseTagList(text);
    return <View style={box}>
      <Label accessibilityRole="header" style={{ fontWeight: '700' }}>{`Tag ${subject}`}</Label>
      <Field label="Tags, separated by commas" value={text} onChangeText={setText} autoCorrect={false} autoCapitalize="none" placeholder="work, read-later" returnKeyType="done" maxLength={400} />
      {known.length > 0 && <Row>{known.map(name => <Button key={name} title={`#${name}`} accessibilityLabel={`Add the tag ${name}`} onPress={() => setText(current => (current.trim() === '' ? name : `${current.replace(/[,\s]+$/, '')}, ${name}`))} />)}</Row>}
      <Row>
        <Button testID="inbox-tag-apply" title="Add tags" disabled={busy || names.length === 0} onPress={() => onTag(names)} />
        <Button title="Cancel" accessibilityLabel="Cancel tagging" onPress={onCancel} />
      </Row>
    </View>;
  }
  const presets = snoozePresets(new Date().toISOString(), tz);
  return <View style={box}>
    <Label accessibilityRole="header" style={{ fontWeight: '700' }}>{`Snooze ${subject} until`}</Label>
    <Row>{presets.map(preset => <Button key={preset.id} testID={`inbox-snooze-${preset.id}`} title={preset.label} accessibilityLabel={`Snooze until ${preset.label.toLowerCase()}`} disabled={busy} onPress={() => onSnooze(preset.until)} />)}</Row>
    <Label muted>Or pick a day and time in your time zone.</Label>
    <Field label="Day (YYYY-MM-DD)" value={date} onChangeText={value => { setDate(value); setProblem(null); }} autoCorrect={false} autoCapitalize="none" keyboardType="numbers-and-punctuation" placeholder="2026-12-24" maxLength={10} />
    <Field label="Time (HH:MM, default 08:00)" value={time} onChangeText={value => { setTime(value); setProblem(null); }} autoCorrect={false} autoCapitalize="none" keyboardType="numbers-and-punctuation" placeholder="08:00" maxLength={5} />
    {problem !== null && <Label accessibilityRole="alert" style={{ color: theme.status.error }}>! {problem}</Label>}
    <Row>
      <Button testID="inbox-snooze-pick" title="Snooze until then" disabled={busy || date.trim() === ''} onPress={() => { const picked = parseSnoozePick(date, time, new Date().toISOString(), tz); if (picked.ok) onSnooze(picked.until); else setProblem(picked.problem); }} />
      <Button title="Cancel" accessibilityLabel="Cancel snoozing" onPress={onCancel} />
    </Row>
  </View>;
}
