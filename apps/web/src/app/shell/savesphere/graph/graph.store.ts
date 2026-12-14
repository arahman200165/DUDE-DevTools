import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereGraphResponse } from '@dude-devtools/contracts/hub';
import { layoutCacheKey } from '@dude-devtools/savesphere';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { mapTasksError } from '../tasks/tasks-errors';
import { emptyFilterState, filterRequest, sameServerFilters, visibleGraph, type GraphFilterState } from './graph-model';
import { SAVESPHERE_GRAPH_PORT } from './graph.token';

export type GraphStatus = 'idle' | 'loading' | 'ready' | 'error';

/** How long typing in the title filter waits before the Hub is asked again (the loaded graph is filtered client-side at once). */
export const FILTER_DEBOUNCE_MS = 350;

/**
 * The graph screens' state (32-SS5, Milestone 1020; PD-251): one answer from the Hub (the local graph of an item, or the filtered global graph), the filter and the opened clusters of the global view, a status and an
 * error sentence. Provided by each screen (not in root), so the page and the item panel never share an answer. Reads only; a request that is no longer the latest is dropped when it answers. Every failure is a
 * `SaveSphereError` with a fixed sentence.
 */
@Injectable()
export class SaveSphereGraphStore {
  private readonly port = inject(SAVESPHERE_GRAPH_PORT);
  private readonly destroyRef = inject(DestroyRef);

  readonly available = this.port.available;

  private readonly responseState = signal<SaveSphereGraphResponse | null>(null);
  private readonly statusState = signal<GraphStatus>('idle');
  private readonly errorState = signal<SaveSphereError | null>(null);
  private readonly filterState = signal<GraphFilterState>(emptyFilterState());
  private readonly expandedState = signal<readonly string[]>([]);
  readonly response = this.responseState.asReadonly();
  readonly status = this.statusState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly filter = this.filterState.asReadonly();
  readonly expanded = this.expandedState.asReadonly();

  /** The graph on screen: the Hub's answer with the title filter applied at once. */
  readonly graph = computed(() => {
    const response = this.responseState();
    return response === null ? { nodes: [], edges: [] } : visibleGraph(response, this.filterState());
  });

  /**
   * The layout cache key of the graph on screen: the Hub's own when the screen shows its answer as it came, else (a title filter applied client-side) the portable hash of the filtered graph, so a filtered view
   * never overwrites the cached layout of the whole.
   */
  readonly layoutKey = computed(() => {
    const response = this.responseState();
    if (response === null) return '';
    const graph = this.graph();
    return graph.nodes.length === response.nodes.length ? response.layoutCacheKey : layoutCacheKey(graph);
  });

  private requests = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.requests++;
      if (this.timer !== null) clearTimeout(this.timer);
    });
  }

  private async fetch(call: () => Promise<SaveSphereGraphResponse>): Promise<void> {
    const request = ++this.requests;
    this.statusState.set('loading');
    try {
      const response = await call();
      if (request !== this.requests) return;
      this.responseState.set(response);
      this.errorState.set(null);
      this.statusState.set('ready');
    } catch (error) {
      if (request !== this.requests) return;
      this.errorState.set(error instanceof SaveSphereError ? error : mapTasksError(error));
      this.statusState.set('error');
    }
  }

  loadLocal(itemId: string, depth: number): Promise<void> {
    return this.fetch(() => this.port.local(itemId, depth));
  }

  loadGlobal(): Promise<void> {
    return this.fetch(() => this.port.global(filterRequest(this.filterState(), this.expandedState())));
  }

  /** Changes the filters. A change the Hub must answer (anything but a title edit) reloads at once and forgets the opened clusters (they belong to the previous answer); a title edit reloads after a pause. */
  setFilter(next: GraphFilterState): void {
    const previous = this.filterState();
    this.filterState.set(next);
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    if (!sameServerFilters(previous, next)) {
      this.expandedState.set([]);
      void this.loadGlobal();
    } else if (previous.q.trim() !== next.q.trim()) {
      this.timer = setTimeout(() => { this.timer = null; void this.loadGlobal(); }, FILTER_DEBOUNCE_MS);
    }
  }

  resetFilter(): void {
    this.setFilter(emptyFilterState());
  }

  /** Opens one collection cluster (or `unfiled`, `other`); the Hub may refuse it when the graph would pass the cap. */
  expand(key: string): Promise<void> {
    if (this.expandedState().includes(key)) return Promise.resolve();
    this.expandedState.update((list) => [...list, key]);
    return this.loadGlobal();
  }

  collapse(key: string): Promise<void> {
    this.expandedState.update((list) => list.filter((entry) => entry !== key));
    return this.loadGlobal();
  }
}
