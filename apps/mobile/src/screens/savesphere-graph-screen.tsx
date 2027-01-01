import { useEffect, useMemo, useRef, useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import { clusterNodeId } from '@dude-devtools/savesphere/graph/aggregate';
import { ITEM_BASE_KINDS } from '@dude-devtools/savesphere/item';
import { readGlobalGraph, type GraphReadResult, type GraphSource } from '@dude-devtools/savesphere/graph/graph-read';
import { positionsToCache } from '@dude-devtools/savesphere/graph/layout';
import { runLayout } from '../savesphere/graph-ui/graph-layout-run';
import { GRAPH_EMPTY_TEXT, GRAPH_LOAD_ERROR, LIST_STEP, countsLine, fitView, nodeDetail, nodeTitle, refusedLine, zoomAt, type GraphView } from '../savesphere/graph-ui/graph-view-model';
import { itemRoute } from '../savesphere/item-route';
import type { ReplicaItem } from '../savesphere/types';
import { useSaveSphere } from '../savesphere/use-savesphere';
import { useWorkbench } from '../state/workbench-provider';
import { Button, Field, Label, Screen, Section } from '../ui/primitives';
import { SaveSphereGraphCanvas } from '../ui/savesphere-graph-canvas';
import { Row, StatusLine } from '../ui/structure-parts';

interface Drawn { readonly result: GraphReadResult; readonly positions: Float32Array }

/** The global graph (32-SS6, Milestone 1111; PD-290): worked out on the phone from the replica, so it works offline. Read only; vault items are never in the replica. */
export function SaveSphereGraphScreen() {
  const router = useRouter();
  const { theme } = useWorkbench();
  const dimensions = useWindowDimensions();
  const { runtime, revision } = useSaveSphere();
  const width = dimensions.width - 2 * theme.metrics.spacePanel;
  const height = Math.round(dimensions.height * 0.5);
  const [source, setSource] = useState<GraphSource | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [types, setTypes] = useState<readonly string[]>([]);
  const [showOrphans, setShowOrphans] = useState(false);
  const [expand, setExpand] = useState<readonly string[]>([]);
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const [view, setView] = useState<GraphView | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [shown, setShown] = useState(LIST_STEP);
  const cache = useRef(new Map<string, [number, number]>());
  // Until the owner moves or zooms, the view follows the layout.
  const moved = useRef(false);

  useEffect(() => {
    if (runtime === null) return undefined;
    let active = true;
    runtime.replica.graphSource()
      .then(found => { if (active) { setSource(found); setLoadError(null); } })
      .catch(() => { if (active) setLoadError(GRAPH_LOAD_ERROR); });
    return () => { active = false; };
  }, [runtime, revision]);

  const result = useMemo(() => (source === null ? null : readGlobalGraph(source, { types, q, showOrphans, expand })), [source, types, q, showOrphans, expand]);

  // A change of what is shown (not of the replica alone) fits the view again.
  useEffect(() => { moved.current = false; setShown(LIST_STEP); }, [types, q, showOrphans, expand]);

  useEffect(() => {
    if (result === null) return undefined;
    return runLayout(result, cache.current, (positions, done) => {
      if (done) cache.current = positionsToCache(result.nodes, positions);
      setDrawn({ result, positions });
      if (!moved.current) setView(fitView(positions, width, height));
    });
  }, [result, width, height]);

  if (runtime === null) return <Screen><Label muted>SaveSphere is not available on this device.</Label></Screen>;

  const selected = drawn?.result.nodes.find(node => node.id === selectedId) ?? null;
  const change = (next: GraphView): void => { moved.current = true; setView(next); };
  const zoom = (factor: number): void => { if (view !== null) change(zoomAt(view, factor, width / 2, height / 2)); };
  const open = (id: string, type: string): void => router.push(itemRoute(type as ReplicaItem['type'], id));

  return <Screen>
    <StatusLine error={loadError} message={drawn === null ? undefined : [countsLine(drawn.result), refusedLine(drawn.result)].filter(line => line !== '').join('. ')} />
    {drawn === null && loadError === null && <Label muted accessibilityLiveRegion="polite">Loading…</Label>}
    <Field label="Filter by title" value={q} onChangeText={setQ} autoCorrect={false} autoCapitalize="none" />
    <Row>
      {ITEM_BASE_KINDS.map(type => <Button key={type} title={`${type.charAt(0).toUpperCase()}${type.slice(1)}`} accessibilityLabel={`Only type ${type}`} selected={types.includes(type)} onPress={() => setTypes(current => (current.includes(type) ? current.filter(value => value !== type) : [...current, type]))} />)}
      <Button title="Show orphans" selected={showOrphans} onPress={() => setShowOrphans(value => !value)} />
    </Row>
    {drawn !== null && drawn.result.nodes.length === 0 && <Label muted>{GRAPH_EMPTY_TEXT}</Label>}
    {drawn !== null && view !== null && drawn.result.nodes.length > 0 && <>
      <SaveSphereGraphCanvas result={drawn.result} positions={drawn.positions} view={view} width={width} height={height} selectedId={selectedId} onView={change} onSelect={setSelectedId} />
      <Row>
        <Button title="Zoom in" onPress={() => zoom(1.5)} />
        <Button title="Zoom out" onPress={() => zoom(1 / 1.5)} />
        <Button title="Fit" onPress={() => { moved.current = false; setView(fitView(drawn.positions, width, height)); }} />
        {expand.length > 0 && <Button title="Close collections" onPress={() => setExpand([])} />}
      </Row>
    </>}
    {selected !== null && <Section title={nodeTitle(selected)}>
      <Label muted>{nodeDetail(selected)}</Label>
      <Row>
        {selected.cluster === undefined
          ? <Button title="Open" accessibilityLabel={`Open ${nodeTitle(selected)}`} onPress={() => open(selected.id, selected.type)} />
          : <Button title="Show its items" onPress={() => { const key = drawn?.result.clusters.find(cluster => clusterNodeId(cluster.key) === selected.id)?.key; if (key !== undefined) setExpand(current => [...current, key]); setSelectedId(null); }} />}
      </Row>
    </Section>}
    {drawn !== null && drawn.result.nodes.length > 0 && <Section title="List">
      {drawn.result.nodes.slice(0, shown).map(node => <View key={node.id}>
        <Button title={nodeTitle(node)} accessibilityLabel={`${nodeTitle(node)}, ${nodeDetail(node)}`} selected={node.id === selectedId} onPress={() => setSelectedId(node.id)} />
      </View>)}
      {drawn.result.nodes.length > shown && <Button title="More" onPress={() => setShown(count => count + LIST_STEP)} />}
    </Section>}
  </Screen>;
}
