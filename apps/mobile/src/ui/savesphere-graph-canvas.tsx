import { useMemo, useRef } from 'react';
import { PanResponder, View, type GestureResponderEvent } from 'react-native';
import Svg, { G, Path, Text as SvgText } from 'react-native-svg';
import type { GraphReadResult } from '@dude-devtools/savesphere/graph/graph-read';
import { CLUSTER_RADIUS, LABEL_ALL_LIMIT, NODE_RADIUS, edgePath, hitNode, nodePath, nodeTitle, zoomAt, type GraphView } from '../savesphere/graph-ui/graph-view-model';
import { useWorkbench } from '../state/workbench-provider';

export interface GraphCanvasProps {
  readonly result: GraphReadResult;
  readonly positions: Float32Array;
  readonly view: GraphView;
  readonly width: number;
  readonly height: number;
  readonly selectedId: string | null;
  readonly onView: (view: GraphView) => void;
  readonly onSelect: (id: string | null) => void;
}

const TAP_SLOP = 8;

const spread = (event: GestureResponderEvent): { distance: number; x: number; y: number } | null => {
  const [a, b] = event.nativeEvent.touches;
  if (a === undefined || b === undefined) return null;
  // Both points in view coordinates, from the first touch's own offset.
  const dx = event.nativeEvent.locationX - event.nativeEvent.pageX;
  const dy = event.nativeEvent.locationY - event.nativeEvent.pageY;
  return { distance: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY), x: (a.pageX + b.pageX) / 2 + dx, y: (a.pageY + b.pageY) / 2 + dy };
};

/** The drawn graph (32-SS6, Milestone 1111): drag to move, pinch to zoom, tap a node. The list under it is the same graph for a screen reader. */
export function SaveSphereGraphCanvas(props: GraphCanvasProps) {
  const { result, positions, view, width, height, selectedId } = props;
  const { theme } = useWorkbench();
  const latest = useRef(props);
  latest.current = props;
  const drag = useRef<{ view: GraphView; dx: number; dy: number; pinch: number | null; moved: boolean }>({ view, dx: 0, dy: 0, pinch: null, moved: false });

  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { drag.current = { view: latest.current.view, dx: 0, dy: 0, pinch: null, moved: false }; },
    onPanResponderMove: (event, gesture) => {
      const state = drag.current;
      const pinch = spread(event);
      if (pinch !== null) {
        state.moved = true;
        const next = state.pinch === null || state.pinch === 0 ? latest.current.view : zoomAt(latest.current.view, pinch.distance / state.pinch, pinch.x, pinch.y);
        state.pinch = pinch.distance;
        latest.current.onView(next);
        return;
      }
      // Back to one finger: drag from where the pinch left the view.
      if (state.pinch !== null) { state.view = latest.current.view; state.dx = gesture.dx; state.dy = gesture.dy; state.pinch = null; }
      if (!state.moved && Math.hypot(gesture.dx, gesture.dy) < TAP_SLOP) return;
      state.moved = true;
      latest.current.onView({ ...state.view, x: state.view.x + gesture.dx - state.dx, y: state.view.y + gesture.dy - state.dy });
    },
    onPanResponderRelease: event => {
      if (drag.current.moved) return;
      const now = latest.current;
      const index = hitNode(now.positions, now.view, event.nativeEvent.locationX, event.nativeEvent.locationY);
      now.onSelect(now.result.nodes[index]?.id ?? null);
    },
  }), []);

  const solid = useMemo(() => edgePath(result.nodes, result.edges, positions, false), [result, positions]);
  const dashed = useMemo(() => edgePath(result.nodes, result.edges, positions, true), [result, positions]);
  const items = useMemo(() => nodePath(result.nodes, positions, view.scale, NODE_RADIUS, node => node.cluster === undefined), [result, positions, view.scale]);
  const clusters = useMemo(() => nodePath(result.nodes, positions, view.scale, CLUSTER_RADIUS, node => node.cluster !== undefined), [result, positions, view.scale]);
  const selected = useMemo(() => nodePath(result.nodes, positions, view.scale, CLUSTER_RADIUS + 3, node => node.id === selectedId), [result, positions, view.scale, selectedId]);
  const labelAll = result.nodes.length <= LABEL_ALL_LIMIT;

  return <View {...responder.panHandlers} testID="graph-canvas" accessible accessibilityLabel={`Graph of ${result.nodes.length} nodes and ${result.edges.length} links. The list below holds the same items.`}
    style={{ height, borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.metrics.radius, backgroundColor: theme.colors.panel, overflow: 'hidden' }}>
    <View pointerEvents="none">
      <Svg width={width} height={height}>
        <G transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          <Path d={solid} stroke={theme.colors.textMuted} strokeWidth={1 / view.scale} fill="none" />
          <Path d={dashed} stroke={theme.colors.textMuted} strokeWidth={1 / view.scale} strokeDasharray={[4 / view.scale, 4 / view.scale]} fill="none" />
          <Path d={items} fill={theme.colors.accent} />
          <Path d={clusters} fill={theme.colors.panelElevated} stroke={theme.colors.accent} strokeWidth={2 / view.scale} />
          <Path d={selected} fill="none" stroke={theme.colors.text} strokeWidth={2 / view.scale} />
        </G>
        {result.nodes.map((node, i) => (2 * i + 1 < positions.length && (labelAll || node.cluster !== undefined || node.id === selectedId)
          ? <SvgText key={node.id} x={(positions[2 * i] as number) * view.scale + view.x} y={(positions[2 * i + 1] as number) * view.scale + view.y - CLUSTER_RADIUS} fill={theme.colors.text} fontSize={theme.metrics.textUiXs} textAnchor="middle">{nodeTitle(node).slice(0, 24)}</SvgText>
          : null))}
      </Svg>
    </View>
  </View>;
}
