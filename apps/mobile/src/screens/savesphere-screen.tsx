import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { toItemRow, reviewReason, type ItemRowModel } from '../savesphere/item-model';
import { itemRoute } from '../savesphere/item-route';
import { EMPTY_PAGE, LIST_PAGE_SIZE, LIST_VIEWS, appendPage, emptyMessage, itemFilterFor, notebookChoices, tagChoices, toggleFilter, type ListFilter, type ListPage, type NotebookChoice, type TagChoice } from '../savesphere/list-model';
import { describeReplica } from '../savesphere/replica-settings';
import { EMPTY_SEARCH, SEARCH_DEBOUNCE_MS, SEARCH_PAGE_SIZE, appendSearch, normalizeQuery, searchOptionsFor, searchStatus, type SearchState } from '../savesphere/search-model';
import type { ItemSaveRow } from '../savesphere/save-state';
import { entryTitle, badgeLabel } from '../savesphere/inbox-ui/inbox-model';
import { createInboxPort } from '../savesphere/inbox-ui/inbox-port';
import { ASK_ENTRY } from '../savesphere/ask-ui/routes';
import { INBOX_ENTRY } from '../savesphere/inbox-ui/routes';
import { STRUCTURE_ENTRIES } from '../savesphere/structure-ui/routes';
import { GRAPH_ENTRY } from '../savesphere/graph-ui/graph-view-model';
import { PENDING_ROUTE, RESURFACED_ENTRY } from '../savesphere/resurface-ui/routes';
import { pendingCount } from '../savesphere/sync-ui/pending-model';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { unavailableText } from '../savesphere/vault/model';
import { useVault } from '../savesphere/vault/use-vault';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label } from '../ui/primitives';
import { ItemRow, SearchRow, toneColor } from '../ui/savesphere-parts';
import { ShareActions, useItemMarks } from '../ui/savesphere-item-sharing';
import { SHARING_ENTRY } from '../savesphere/sharing-ui/share-model';

/** The due-reminders list (Milestone 1023) is its own lazy module: nothing of it is in the startup path or this screen's first render, and it renders nothing while no reminder is due. */
const DueReminders = lazy(() => import('../ui/savesphere-due-reminders').then(module => ({ default: module.SaveSphereDueReminders })));

/** The SaveSphere destination on Android (Milestone 880): list (recent, pinned, needs review), notebook and tag filters, and offline search. Read-only: the editor is Milestone 881. */
export function SaveSphereScreen() {
  const { theme } = useWorkbench();
  const router = useRouter();
  const { runtime, snapshot, revision } = useSaveSphere();
  const { view: vaultView } = useVault();
  const [filter, setFilter] = useState<ListFilter>({ view: 'recent' });
  const [page, setPage] = useState<ListPage>(EMPTY_PAGE);
  const [saves, setSaves] = useState<ReadonlyMap<string, ItemSaveRow>>(new Map());
  const [notebooks, setNotebooks] = useState<readonly NotebookChoice[]>([]);
  const [tags, setTags] = useState<readonly TagChoice[]>([]);
  const [total, setTotal] = useState(0);
  const [inboxCount, setInboxCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [text, setText] = useState('');
  const [search, setSearch] = useState<SearchState>(EMPTY_SEARCH);
  const ticket = useRef(0);
  const query = normalizeQuery(text);

  const loadPage = useCallback(async (from: ListPage, reset: boolean) => {
    if (runtime === null) return;
    const mine = ++ticket.current;
    setLoading(true);
    try {
      const next = await runtime.replica.listItems(itemFilterFor(filter, reset ? 0 : from.offset));
      const states = await runtime.replica.itemSaveStates(next.map(item => item.id));
      if (mine !== ticket.current) return;
      setPage(reset ? appendPage(EMPTY_PAGE, next) : appendPage(from, next));
      setSaves(current => new Map([...(reset ? [] : current), ...states.map((row): [string, ItemSaveRow] => [row.itemId, row])]));
      setError(undefined);
    } catch { if (mine === ticket.current) setError('The list could not be read from this device. Pull to try again by changing the filter.'); }
    finally { if (mine === ticket.current) setLoading(false); }
  }, [runtime, filter]);

  // Reload page one whenever the filter changes or the replica changed underneath (a sync landed).
  useEffect(() => { void loadPage(EMPTY_PAGE, true); }, [loadPage, revision]);
  useEffect(() => {
    if (runtime === null) return;
    let active = true;
    void Promise.all([runtime.replica.listCollections(), runtime.replica.listTags(), runtime.replica.counts()]).then(([collections, tagRows, counts]) => {
      if (!active) return;
      setNotebooks(notebookChoices(collections)); setTags(tagChoices(tagRows)); setTotal(counts.items);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [runtime, revision]);

  // The inbox badge: the untriaged items shown now (snoozed ones come back at their time, which a read of this phone's rows evaluates).
  useEffect(() => {
    if (runtime === null) return;
    let active = true;
    void createInboxPort(runtime.replica).count().then(count => { if (active) setInboxCount(count.total); }).catch(() => undefined);
    return () => { active = false; };
  }, [runtime, revision]);

  // Search: debounced, offline (FTS5 on this device), superseded answers dropped.
  useEffect(() => {
    if (runtime === null || query === null) { setSearch(EMPTY_SEARCH); return undefined; }
    let active = true;
    const timer = setTimeout(() => {
      void runtime.replica.search(query, searchOptionsFor(0)).then(result => { if (active) setSearch(appendSearch(EMPTY_SEARCH, result)); }).catch(() => { if (active) setSearch(EMPTY_SEARCH); });
    }, SEARCH_DEBOUNCE_MS);
    return () => { active = false; clearTimeout(timer); };
  }, [runtime, query, revision]);
  const moreSearch = async () => {
    if (runtime === null || query === null || search.nextOffset === null) return;
    const result = await runtime.replica.search(query, searchOptionsFor(search.nextOffset, SEARCH_PAGE_SIZE));
    setSearch(current => appendSearch(current, result));
  };

  // Share marks of the rows shown (Milestone 1083), from this phone's copy.
  const marks = useItemMarks(query !== null ? search.rows.map(row => row.id) : page.items.map(item => item.id));
  const open = (type: ItemRowModel['type'], id: string, blockId?: string | null) => router.push(itemRoute(type, id, blockId));
  // Written to this phone and queued, so it works offline; the Hub makes the canvas when it syncs.
  const newCanvas = () => {
    if (runtime === null) return;
    void runtime.replica.createItem({ type: 'canvas' }).then(item => open('canvas', item.id), () => setError('The canvas could not be created on this device.'));
  };
  const now = Date.now();
  const rows: readonly { readonly row: ItemRowModel; readonly reason?: string }[] = page.items.map(item => ({
    row: toItemRow(item, saves.get(item.id), now), reason: filter.view === 'needs-review' ? reviewReason(item).text : undefined,
  }));
  const headline = snapshot === null ? null : describeReplica({ ...snapshot, hasLocalCopy: true });
  const searching = query !== null;
  const vaultUnavailable = vaultView?.state === 'unavailable';
  const header = <View style={{ gap: theme.metrics.spaceNormal, padding: theme.metrics.spacePanel }}>
    <Button testID="capture-entry" title="Capture" hint="Save a note, link, photo or file to SaveSphere" onPress={() => router.push('/savesphere/capture')} />
    {runtime !== null && <Button testID="new-canvas" title="New canvas" hint="Creates an empty canvas and opens it" onPress={newCanvas} />}
    {error !== undefined && rows.length > 0 && <Label accessibilityRole="alert">{error}</Label>}
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.metrics.spaceNormal }}>
      <Button testID={INBOX_ENTRY.testID} title={entryTitle(inboxCount)} accessibilityLabel={inboxCount > 0 ? `Inbox, ${badgeLabel(inboxCount)}` : 'Inbox'} hint={INBOX_ENTRY.hint} onPress={() => router.push(INBOX_ENTRY.route)} />
      <Button testID={RESURFACED_ENTRY.testID} title={RESURFACED_ENTRY.title} hint={RESURFACED_ENTRY.hint} onPress={() => router.push(RESURFACED_ENTRY.route)} />
      <Button testID={GRAPH_ENTRY.testID} title={GRAPH_ENTRY.title} hint={GRAPH_ENTRY.hint} onPress={() => router.push(GRAPH_ENTRY.route)} />
      <Button testID={ASK_ENTRY.testID} title={ASK_ENTRY.title} hint={ASK_ENTRY.hint} onPress={() => router.push(ASK_ENTRY.route)} />
      <Button testID={SHARING_ENTRY.testID} title={SHARING_ENTRY.title} hint={SHARING_ENTRY.hint} onPress={() => router.push(SHARING_ENTRY.route)} />
      {STRUCTURE_ENTRIES.map(entry => <Button key={entry.route} testID={entry.testID} title={entry.title} hint={entry.hint} onPress={() => router.push(entry.route)} />)}
    </ScrollView>
    {snapshot !== null && pendingCount(snapshot.save) > 0 && <Button testID="pending-entry" title={`Waiting to sync (${pendingCount(snapshot.save)})`} hint="Changes your Hub has not confirmed" onPress={() => router.push(PENDING_ROUTE)} />}
    {runtime !== null && <Suspense fallback={null}><DueReminders /></Suspense>}
    {vaultView !== null && <>
      <Button testID="vault-entry" title="Vault" hint={vaultUnavailable ? 'Unavailable right now' : 'Secure notes, credentials and ID records, kept on your Hub'} disabled={vaultUnavailable} onPress={() => router.push('/vault')} />
      {vaultUnavailable && vaultView.reason !== null && <Label muted>{unavailableText(vaultView.reason)}</Label>}
    </>}
    <Field label="Search notes" value={text} onChangeText={setText} autoCorrect={false} autoCapitalize="none" placeholder="Titles and text on this device" returnKeyType="search" />
    <Label muted accessibilityLiveRegion="polite">{searching ? searchStatus(query, search) : headline === null ? '' : `${headline.label}. ${headline.detail}`}</Label>
    {headline !== null && !searching && headline.tone !== 'ok' && <Label style={{ color: toneColor(theme, headline.tone) }}>{headline.label}</Label>}
    {!searching && <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.metrics.spaceNormal }}>
        {LIST_VIEWS.map(view => <Button key={view.id} title={view.label} selected={filter.view === view.id} onPress={() => setFilter(current => ({ ...current, view: view.id }))} />)}
      </ScrollView>
      {notebooks.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.metrics.spaceNormal }}>
        {notebooks.map(notebook => <Button key={notebook.id} title={notebook.depth > 0 ? `${notebook.name} (sub)` : notebook.name} accessibilityLabel={`Notebook ${notebook.name}`} hint="Filter by notebook" selected={filter.collectionId === notebook.id} onPress={() => setFilter(current => toggleFilter(current, { collectionId: notebook.id }))} />)}
      </ScrollView>}
      {notebooks.filter(notebook => notebook.id === filter.collectionId).map(notebook => <ShareActions key={notebook.id} kind="notebook" markKind="collection" id={notebook.id} name={notebook.name} />)}
      {tags.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.metrics.spaceNormal }}>
        {tags.map(tag => <Button key={tag.name} title={`#${tag.label}`} accessibilityLabel={`Tag ${tag.name}`} hint="Filter by tag" selected={filter.tag === tag.name} onPress={() => setFilter(current => toggleFilter(current, { tag: tag.name }))} />)}
      </ScrollView>}
    </>}
  </View>;
  if (searching) return <FlatList data={search.rows} keyExtractor={row => row.id} ListHeaderComponent={header} keyboardShouldPersistTaps="handled" style={{ backgroundColor: theme.colors.bg }}
    extraData={marks} renderItem={({ item }) => <SearchRow row={item} marks={marks.get(item.id)} onPress={() => open(item.type, item.id, item.blockId)} />} onEndReached={() => { void moreSearch(); }} onEndReachedThreshold={0.5} />;
  return <FlatList data={rows} keyExtractor={entry => entry.row.id} ListHeaderComponent={header} keyboardShouldPersistTaps="handled" style={{ backgroundColor: theme.colors.bg }}
    extraData={marks}
    renderItem={({ item }) => <ItemRow row={item.row} reason={item.reason} marks={marks.get(item.row.id)} onPress={() => open(item.row.type, item.row.id)} />}
    onEndReached={() => { if (!loading && !page.done && page.items.length >= LIST_PAGE_SIZE) void loadPage(page, false); }} onEndReachedThreshold={0.5}
    ListFooterComponent={loading ? <ActivityIndicator accessibilityLabel="Loading" color={theme.colors.accent} style={{ padding: theme.metrics.spacePanel }} /> : null}
    ListEmptyComponent={loading ? null : <View style={{ padding: theme.metrics.spacePanel }}><Label muted accessibilityRole={error ? 'alert' : undefined}>{error ?? emptyMessage(filter, total > 0)}</Label></View>} />;
}
