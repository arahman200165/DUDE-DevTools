import { Component, computed, input, output, signal } from '@angular/core';
import type { Graph } from '@dude-devtools/savesphere';
import {
  CLUSTER_TYPE, DEFAULT_TABLE_SORT, EDGE_KIND_LABELS, TABLE_PAGE, ariaSortOf, clusterKey, nextTableSort, tableRowsOf, typeLabel, type GraphNodeDto, type TableSort, type TableSortKey,
} from '../graph-model';

/**
 * The list view of the graph (32-SS5, Milestone 1020; PD-251): the accessible alternative to the canvas and its fallback where a canvas or a Worker is unavailable. A real table of every node, sortable by
 * title, type and number of links (the sort buttons set `aria-sort`), with the linked items of each row in a `<details>` (each a button that opens that item, with the kinds of link between them). It needs no
 * layout. A row opens its item; a collection row of an aggregated graph opens the collection instead. At most 200 rows are drawn before "Show more" (the whole graph is reachable, not dropped).
 */
@Component({
  selector: 'app-savesphere-graph-table',
  templateUrl: './savesphere-graph-table.html',
})
export class SaveSphereGraphTable {
  readonly graph = input.required<Graph>();
  readonly selectedId = input<string | null>(null);

  readonly openNode = output<string>();
  readonly expandCluster = output<string>();

  protected readonly sort = signal<TableSort>(DEFAULT_TABLE_SORT);
  protected readonly shown = signal(TABLE_PAGE);
  protected readonly rows = computed(() => tableRowsOf(this.graph(), this.sort()));
  protected readonly visible = computed(() => this.rows().slice(0, this.shown()));
  protected readonly nodes = computed(() => new Map<string, GraphNodeDto>((this.graph().nodes as GraphNodeDto[]).map((node) => [node.id, node])));
  protected readonly columns: readonly { key: TableSortKey; label: string }[] = [
    { key: 'title', label: 'Title' },
    { key: 'type', label: 'Type' },
    { key: 'degree', label: 'Links' },
  ];

  protected ariaSort(key: TableSortKey): 'ascending' | 'descending' | 'none' {
    return ariaSortOf(this.sort(), key);
  }

  protected sortBy(key: TableSortKey): void {
    this.sort.update((current) => nextTableSort(current, key));
    this.shown.set(TABLE_PAGE);
  }

  protected showMore(): void {
    this.shown.update((count) => count + TABLE_PAGE);
  }

  protected isCluster(id: string): boolean {
    return this.nodes().get(id)?.type === CLUSTER_TYPE;
  }

  protected openRow(id: string): void {
    const node = this.nodes().get(id);
    const key = node?.type === CLUSTER_TYPE ? clusterKey(node) : null;
    if (key !== null) this.expandCluster.emit(key);
    else this.openNode.emit(id);
  }

  protected label(type: string): string {
    return typeLabel(type);
  }

  protected kinds(kinds: readonly (keyof typeof EDGE_KIND_LABELS)[]): string {
    return kinds.map((kind) => EDGE_KIND_LABELS[kind]).join(', ');
  }
}
