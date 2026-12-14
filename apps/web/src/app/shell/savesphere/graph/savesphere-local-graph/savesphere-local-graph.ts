import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { GRAPH_LIMITS } from '@dude-devtools/savesphere';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { LOCAL_EMPTY, LOCAL_TRUNCATED_NOTICE, countsText, type GraphEdgeDto, type GraphNodeDto } from '../graph-model';
import { GRAPH_NEEDS_HUB } from '../graph.port';
import { SaveSphereGraphStore } from '../graph.store';
import { SaveSphereGraphTable } from '../savesphere-graph-table/savesphere-graph-table';
import { SaveSphereGraphView } from '../savesphere-graph-view/savesphere-graph-view';

let nextId = 0;

/**
 * The local graph of an item's detail screen (32-SS5, Milestone 1020; PD-251): the open item and the items linked to it to depth 1, 2 or 3 (a depth control), as a small graph or, one toggle away, as the list view.
 * Clicking (or pressing Enter on) a node opens that item. It reads nothing until the owner opens the section (or Ctrl+K "Show local graph" puts a token in the address), so an item screen costs no graph request.
 * Rendered inside an `@defer` of the detail screen: none of it, nor the layout Worker, is in the initial bundle. Read only; Hub web only. With no links yet it says so instead of drawing one lonely node.
 */
@Component({
  selector: 'app-savesphere-local-graph',
  imports: [RouterLink, StatusGlyph, SaveSphereNotice, SaveSphereGraphView, SaveSphereGraphTable],
  providers: [SaveSphereGraphStore],
  templateUrl: './savesphere-local-graph.html',
})
export class SaveSphereLocalGraph {
  protected readonly store = inject(SaveSphereGraphStore);
  private readonly router = inject(Router);

  readonly itemId = input.required<string>();
  /** A token that opens the section when it is set or changes (Ctrl+K "Show local graph" puts one in the address). */
  readonly openToken = input<string | null>(null);

  protected readonly id = `savesphere-local-graph-${nextId++}`;
  protected readonly needsHub = GRAPH_NEEDS_HUB;
  protected readonly open = signal(false);
  protected readonly depth = signal<number>(GRAPH_LIMITS.depthDefault);
  protected readonly listView = signal(false);
  protected readonly canvasMissing = signal(false);
  protected readonly depths = [1, 2, 3] as const;
  protected readonly truncatedNotice = LOCAL_TRUNCATED_NOTICE;
  protected readonly emptyText = LOCAL_EMPTY;

  protected readonly graph = this.store.graph;
  protected readonly response = this.store.response;
  protected readonly nodes = computed(() => this.graph().nodes as GraphNodeDto[]);
  protected readonly edges = computed(() => this.graph().edges as GraphEdgeDto[]);
  /** An item with no link to a live item: the local graph is the item alone. */
  protected readonly empty = computed(() => this.store.status() === 'ready' && this.nodes().length <= 1);
  protected readonly counts = computed(() => countsText(this.nodes(), this.edges().length, 0, false));
  protected readonly showList = computed(() => this.listView() || this.canvasMissing());

  constructor() {
    effect(() => {
      const token = this.openToken();
      if (token !== null) untracked(() => this.open.set(true));
    });
    effect(() => {
      const id = this.itemId();
      const depth = this.depth();
      if (!this.open() || !this.store.available) return;
      untracked(() => void this.store.loadLocal(id, depth));
    });
  }

  protected toggle(): void {
    this.open.update((value) => !value);
  }

  protected setDepth(depth: number): void {
    this.depth.set(depth);
  }

  protected retry(): void {
    void this.store.loadLocal(this.itemId(), this.depth());
  }

  /** A click or Enter on a node opens that item (the item being looked at is already open). */
  protected openItem(id: string): void {
    if (id !== this.itemId()) void this.router.navigate(['/savesphere', id]);
  }
}
