import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { AppearanceService } from '../../../../core/appearance/appearance.service';
import { GraphCanvas, TYPE_TOKENS } from '../graph-canvas';
import {
  GRAPH_HELP, GRAPH_TYPES, CLUSTER_TYPE, arrowDirection, buildRenderGraph, clusterKey, graphSummary, initialFocus, nearestInDirection, nodeAnnouncement, typeIndex, typeLabel,
  type GraphEdgeDto, type GraphNodeDto, type RenderGraph,
} from '../graph-model';
import { GRAPH_ENVIRONMENT, GRAPH_LAYOUT_CACHE } from '../graph.token';
import { GraphLayoutController, type LayoutStatus } from '../layout/graph-layout-controller';

let nextId = 0;

/** True when focus arrived by keyboard (a click on the canvas focuses it too, but must not put a ring on a node the pointer did not choose). Where `:focus-visible` is unknown, focus counts as the keyboard's. */
function keyboardFocused(event: FocusEvent): boolean {
  try {
    return (event.target as Element).matches(':focus-visible');
  } catch {
    return true;
  }
}

/**
 * The graph canvas as a component (32-SS5, Milestone 1020; PD-251): hosts the `GraphCanvas` renderer and the layout controller, and is the keyboard and screen-reader face of the canvas. The canvas is `role="img"` with an
 * `aria-label` that summarizes the graph and points to the list view (the real accessible alternative); it takes the keyboard focus, the arrow keys move a visible focus ring to the nearest node in that direction, Enter
 * opens a node (or a collection cluster), plus and minus zoom and 0 fits, and an `aria-live` region says where the focus landed. Layout runs off the main thread (`GraphLayoutController`: Worker with a main-thread
 * fallback, cached by `layoutCacheKey`, incremental updates reheat at a low alpha) and under reduced motion the graph jumps to its settled positions. Colors are theme tokens, re-read when the appearance revision changes.
 * Lazy with its screens: it is in no eager chunk. If the browser gives no 2D context it emits `canvasUnavailable` and the host shows the list instead.
 */
@Component({
  selector: 'app-savesphere-graph-view',
  templateUrl: './savesphere-graph-view.html',
  host: { class: 'flex min-h-0 flex-col' },
})
export class SaveSphereGraphView {
  private readonly appearance = inject(AppearanceService);
  private readonly environment = inject(GRAPH_ENVIRONMENT);
  private readonly cache = inject(GRAPH_LAYOUT_CACHE);
  private readonly injector = inject(Injector);
  private readonly canvasRef = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly frame = viewChild.required<ElementRef<HTMLElement>>('frame');

  readonly nodes = input.required<readonly GraphNodeDto[]>();
  readonly edges = input.required<readonly GraphEdgeDto[]>();
  /** The `layoutCacheKey` of the Hub's answer. */
  readonly layoutKey = input.required<string>();
  /** `global` or `local:<itemId>`: where the latest settled layout of this view is kept. */
  readonly scope = input.required<string>();
  readonly aggregated = input(false);
  /** The node the graph is about (the local graph): it gets the keyboard focus first and a ring. */
  readonly rootId = input<string | null>(null);
  readonly selectedId = input<string | null>(null);

  /** An item node was opened (double click or Enter). */
  readonly openNode = output<string>();
  /** A node was clicked: its id, or null for a click on empty canvas. */
  readonly selectNode = output<string | null>();
  /** A collection cluster node was clicked or opened: its `expand` key. */
  readonly expandCluster = output<string>();
  /** The browser could not give a 2D context. */
  readonly canvasUnavailable = output<void>();

  protected readonly id = `savesphere-graph-${nextId++}`;
  protected readonly help = GRAPH_HELP;
  protected readonly status = signal<LayoutStatus>('idle');
  protected readonly focusIndex = signal(-1);
  protected readonly hoverIndex = signal(-1);
  protected readonly announcement = signal('');
  protected readonly summary = computed(() => graphSummary(this.nodes(), this.edges().length, this.aggregated()));
  private readonly ready = signal(false);

  /** What the details line shows: the hovered node, else the focused one. */
  protected readonly details = computed(() => {
    const index = this.hoverIndex() >= 0 ? this.hoverIndex() : this.focusIndex();
    const node = index >= 0 ? this.nodes()[index] : undefined;
    return node === undefined ? '' : nodeAnnouncement(node, this.renderGraph?.degree[index] ?? 0).replace(/ Press Enter to open it\.$/, '');
  });
  /** The node types present, with the theme token each is drawn in, for the legend. */
  protected readonly legend = computed(() => {
    const present = new Set(this.nodes().map((node) => typeIndex(node.type)));
    return [...present].sort((a, b) => a - b).map((slot) => ({ label: slot === GRAPH_TYPES.length ? typeLabel(CLUSTER_TYPE) : typeLabel(GRAPH_TYPES[slot] as string), color: `var(${TYPE_TOKENS[slot]})` }));
  });
  protected readonly statusText = computed(() => {
    switch (this.status()) {
      case 'laying-out': return 'Arranging…';
      case 'error': return 'The layout could not run, so items are not arranged.';
      default: return '';
    }
  });

  private renderGraph: RenderGraph | null = null;
  private renderer: GraphCanvas | null = null;
  private layout: GraphLayoutController | null = null;
  private fitted = false;

  constructor() {
    afterNextRender(() => this.start(), { injector: this.injector });
    // A new graph: rebuild the arrays and lay it out (an exact cache hit does not lay anything out).
    effect(() => {
      const nodes = this.nodes();
      const edges = this.edges();
      const key = this.layoutKey();
      const scope = this.scope();
      if (!this.ready()) return;
      untracked(() => this.load(nodes, edges, key, scope));
    });
    effect(() => {
      this.appearance.revision();
      untracked(() => this.renderer?.refreshColors());
    });
    effect(() => {
      const selected = this.selectedId();
      if (!this.ready()) return;
      untracked(() => this.renderer?.setSelected(selected === null ? -1 : (this.renderGraph?.ids.indexOf(selected) ?? -1)));
    });
    inject(DestroyRef).onDestroy(() => {
      this.layout?.dispose();
      this.renderer?.dispose();
      this.observer?.disconnect();
    });
  }

  private observer: ResizeObserver | null = null;

  private start(): void {
    const canvas = this.canvasRef().nativeElement;
    const renderer = new GraphCanvas(canvas, {
      onHover: (index) => this.hoverIndex.set(index),
      onSelect: (index) => this.clicked(index),
      onOpen: (index) => this.openIndex(index),
    });
    if (!renderer.available) {
      this.canvasUnavailable.emit();
      return;
    }
    this.renderer = renderer;
    this.layout = new GraphLayoutController({ cache: this.cache, createTransport: this.environment.createTransport, reducedMotion: () => this.environment.prefersReducedMotion() });
    renderer.attach();
    const frame = this.frame().nativeElement;
    const size = (): void => renderer.resize(frame.clientWidth, frame.clientHeight, this.environment.devicePixelRatio());
    size();
    if (typeof ResizeObserver === 'function') {
      this.observer = new ResizeObserver(size);
      this.observer.observe(frame);
    }
    this.ready.set(true);
  }

  private load(nodes: readonly GraphNodeDto[], edges: readonly GraphEdgeDto[], key: string, scope: string): void {
    const renderer = this.renderer;
    const layout = this.layout;
    if (renderer === null || layout === null) return;
    const graph = buildRenderGraph(nodes, edges);
    this.renderGraph = graph;
    this.fitted = false;
    this.focusIndex.set(-1);
    this.hoverIndex.set(-1);
    renderer.setGraph(graph);
    const selected = this.selectedId();
    if (selected !== null) renderer.setSelected(graph.ids.indexOf(selected));
    layout.start(
      { nodes: nodes.map((node) => ({ id: node.id })), edges: edges.map((edge) => ({ source: edge.source, target: edge.target })), key, scope },
      {
        onPositions: (positions, settled) => {
          renderer.setPositions(positions);
          if (!this.fitted || (settled && !renderer.userMoved)) {
            renderer.fit();
            this.fitted = true;
          }
        },
        onStatus: (status) => this.status.set(status),
      },
    );
  }

  private clicked(index: number): void {
    const graph = this.renderGraph;
    if (graph === null) return;
    if (index < 0) {
      this.selectNode.emit(null);
      return;
    }
    this.focusIndex.set(index);
    this.renderer?.setFocus(-1);
    const node = this.nodes()[index];
    if (node === undefined) return;
    if (node.type === CLUSTER_TYPE) this.expandIndex(index);
    else this.selectNode.emit(node.id);
  }

  private expandIndex(index: number): void {
    const key = clusterKey(this.nodes()[index] as GraphNodeDto);
    if (key !== null) this.expandCluster.emit(key);
  }

  private openIndex(index: number): void {
    const node = this.nodes()[index];
    if (node === undefined) return;
    if (node.type === CLUSTER_TYPE) this.expandIndex(index);
    else this.openNode.emit(node.id);
  }

  // ---- The keyboard --------------------------------------------------------------------------------------------------------------------------------

  protected onFocus(event: FocusEvent): void {
    const graph = this.renderGraph;
    if (graph === null || this.focusIndex() >= 0 || !keyboardFocused(event)) return;
    this.moveFocus(initialFocus(graph.degree, graph.n, this.rootId() === null ? -1 : graph.ids.indexOf(this.rootId() as string)));
  }

  protected onBlur(): void {
    this.renderer?.setFocus(-1);
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const graph = this.renderGraph;
    const renderer = this.renderer;
    if (graph === null || renderer === null) return;
    const direction = arrowDirection(event.key);
    if (direction !== null) {
      event.preventDefault();
      const from = this.focusIndex();
      if (from < 0) this.moveFocus(initialFocus(graph.degree, graph.n, -1));
      else {
        const next = nearestInDirection(renderer.positionsView, graph.n, from, direction);
        if (next >= 0) this.moveFocus(next);
      }
      return;
    }
    switch (event.key) {
      case 'Enter':
        if (this.focusIndex() >= 0) { event.preventDefault(); this.openIndex(this.focusIndex()); }
        return;
      case '+': case '=': event.preventDefault(); renderer.zoomBy(1.25); return;
      case '-': case '_': event.preventDefault(); renderer.zoomBy(0.8); return;
      case '0': event.preventDefault(); renderer.fit(); return;
      case 'Escape':
        if (this.focusIndex() >= 0) { event.preventDefault(); event.stopPropagation(); this.focusIndex.set(-1); renderer.setFocus(-1); this.announcement.set(''); }
        return;
    }
  }

  private moveFocus(index: number): void {
    const renderer = this.renderer;
    const node = this.nodes()[index];
    if (renderer === null || node === undefined || this.renderGraph === null) return;
    this.focusIndex.set(index);
    renderer.setFocus(index);
    renderer.reveal(index);
    this.announcement.set(nodeAnnouncement(node, this.renderGraph.degree[index] as number));
  }

  protected zoomIn(): void { this.renderer?.zoomBy(1.25); }
  protected zoomOut(): void { this.renderer?.zoomBy(0.8); }
  protected fit(): void { this.renderer?.fit(); }
}
