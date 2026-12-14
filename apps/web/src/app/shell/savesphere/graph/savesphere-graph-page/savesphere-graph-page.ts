import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ITEM_BASE_KINDS } from '@dude-devtools/savesphere';
import { SaveSphereStore } from '../../../../core/savesphere/savesphere.store';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import {
  GLOBAL_EMPTY, TRUNCATED_NOTICE, activeFilterCount, aggregationBanner, countsText, refusedExpansionNotice, tagFacets, toggled, typeLabel, type GraphEdgeDto, type GraphFilterState, type GraphNodeDto,
} from '../graph-model';
import { GRAPH_NEEDS_HUB } from '../graph.port';
import { SaveSphereGraphStore } from '../graph.store';
import { SaveSphereGraphTable } from '../savesphere-graph-table/savesphere-graph-table';
import { SaveSphereGraphView } from '../savesphere-graph-view/savesphere-graph-view';

/**
 * `/savesphere/graph` (32-SS5, Milestone 1020; PD-251): the global graph of every live item and the links between them. Filters narrow it by type, tag, collection, a date range and a title text, and "Show orphans"
 * adds the items with no link (hidden by default); the title filter applies to the loaded graph at once and the Hub is asked again after a pause. Over 5,000 items or 20,000 links the Hub aggregates it into one
 * cluster node per collection, a banner says so, and a collection opens (from the canvas or the "Collections" list) one at a time; one that would pass the cap is refused with a sentence. The canvas is the default;
 * "List view" is the accessible table of the same graph and the fallback where a canvas cannot be drawn. Lazy, read only, Hub web only.
 */
@Component({
  selector: 'app-savesphere-graph-page',
  imports: [RouterLink, StatusGlyph, SaveSphereNotice, SaveSphereGraphView, SaveSphereGraphTable],
  providers: [SaveSphereGraphStore],
  templateUrl: './savesphere-graph-page.html',
})
export class SaveSphereGraphPage {
  protected readonly store = inject(SaveSphereGraphStore);
  private readonly library = inject(SaveSphereStore);
  private readonly router = inject(Router);

  protected readonly needsHub = GRAPH_NEEDS_HUB;
  protected readonly emptyText = GLOBAL_EMPTY;
  protected readonly truncatedNotice = TRUNCATED_NOTICE;
  protected readonly types = ITEM_BASE_KINDS;
  protected readonly listView = signal(false);
  protected readonly canvasMissing = signal(false);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly tagDraft = signal('');
  protected readonly collectionDraft = signal('');
  protected readonly showList = computed(() => this.listView() || this.canvasMissing());

  protected readonly response = this.store.response;
  protected readonly filter = this.store.filter;
  protected readonly nodes = computed(() => this.store.graph().nodes as GraphNodeDto[]);
  protected readonly edges = computed(() => this.store.graph().edges as GraphEdgeDto[]);
  protected readonly filterCount = computed(() => activeFilterCount(this.filter()));
  protected readonly banner = computed(() => (this.response() === null ? null : aggregationBanner(this.response()!)));
  protected readonly refused = computed(() => refusedExpansionNotice(this.response()?.refusedExpansions.length ?? 0));
  protected readonly counts = computed(() => {
    const response = this.response();
    return response === null ? '' : countsText(this.nodes(), this.edges().length, response.counts.orphans, response.aggregated);
  });
  protected readonly tagOptions = computed(() => tagFacets(this.library.tags().map((tag) => ({ tags: [tag.name] })), this.filter().tags));
  protected readonly collectionOptions = computed(() => this.library.collections().filter((collection) => !this.filter().collectionIds.includes(collection.id)));
  protected readonly chosenCollections = computed(() => this.filter().collectionIds.map((id) => ({ id, name: this.library.collections().find((collection) => collection.id === id)?.path ?? id })));
  protected readonly selected = computed(() => this.nodes().find((node) => node.id === this.selectedId()) ?? null);
  protected readonly empty = computed(() => this.store.status() === 'ready' && this.nodes().length === 0);

  constructor() {
    effect(() => {
      if (!this.store.available) return;
      untracked(() => {
        void this.store.loadGlobal();
        if (this.library.facetsStatus() === 'idle') void this.library.loadFacets({ silent: true });
      });
    });
    inject(DestroyRef).onDestroy(() => this.selectedId.set(null));
  }

  protected typeLabel(type: string): string {
    return typeLabel(type);
  }

  protected patch(change: Partial<GraphFilterState>): void {
    this.store.setFilter({ ...this.filter(), ...change });
  }

  protected toggleType(type: string): void {
    this.patch({ types: toggled(this.filter().types, type) });
  }

  protected addTag(): void {
    const tag = this.tagDraft().trim();
    if (tag === '') return;
    this.tagDraft.set('');
    if (!this.filter().tags.some((t) => t.toLowerCase() === tag.toLowerCase())) this.patch({ tags: [...this.filter().tags, tag] });
  }

  protected removeTag(tag: string): void {
    this.patch({ tags: this.filter().tags.filter((t) => t !== tag) });
  }

  protected addCollection(id: string): void {
    this.collectionDraft.set('');
    if (id !== '' && !this.filter().collectionIds.includes(id)) this.patch({ collectionIds: [...this.filter().collectionIds, id] });
  }

  protected removeCollection(id: string): void {
    this.patch({ collectionIds: this.filter().collectionIds.filter((c) => c !== id) });
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected checked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected openItem(id: string): void {
    void this.router.navigate(['/savesphere', id]);
  }

  protected expand(key: string): void {
    void this.store.expand(key);
  }

  protected collapse(key: string): void {
    void this.store.collapse(key);
  }
}
