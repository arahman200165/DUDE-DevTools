import { Component, Injector, afterNextRender, computed, effect, inject, signal, untracked } from '@angular/core';
import {
  canNestUnder, findNode, moveTargets, trashPreview, treeRows, type MoveTarget, type TreeRow,
} from '../../../core/savesphere/savesphere-collections';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { Disclosure } from '../../../shared/components/disclosure/disclosure';
import { SaveSphereSearchIcon } from '../searches/savesphere-search-icon/savesphere-search-icon';
import { SaveSphereSearchesStore } from '../searches/searches.store';
import { searchOfCollection } from '../searches/searches-model';
import { SaveSphereShareButton } from '../sharing/savesphere-share-button';
import type { ShareSubject } from '../sharing/share-model';
import { SaveSphereNotebookMarks } from '../sharing/savesphere-notebook-marks';
import { SaveSphereFilingGuard } from '../sharing/savesphere-filing-guard';

/** What the open inline form is doing: create under a parent (null: a new notebook), or rename, move or trash one collection. */
type PanelMode = { readonly kind: 'create'; readonly parentId: string | null } | { readonly kind: 'rename' | 'move' | 'trash'; readonly id: string };

const ROOT = '@root';

/**
 * Notebooks and collections (Milestone 872, shell exception #15): a dense tree to browse by (select one to filter the list, with or without what is inside it)
 * and to organize. A root is a notebook and a nested one a collection. Each row has a Manage button that opens its actions: new collection inside, rename, move
 * to (a picker of places that fit, so a cycle or a too-deep move is never offered), up and down, and trash (preview first, then confirm; the notes stay).
 * Trashed collections are restorable from their own disclosure. Reads and writes only through `SaveSphereStore`; every refusal is a fixed sentence next to the form.
 */
@Component({
  selector: 'app-savesphere-collections-panel',
  imports: [SaveSphereNotebookMarks, SaveSphereShareButton, Disclosure, SaveSphereSearchIcon],
  templateUrl: './savesphere-collections-panel.html',
})
export class SaveSphereCollectionsPanel {
  protected readonly store = inject(SaveSphereStore);
  /** A smart collection (32-SS5, Milestone 1013) is a collection a saved search points at: it carries the word "Smart" and opens its members, read-only, instead of filtering by stored membership. */
  protected readonly searches = inject(SaveSphereSearchesStore);
  private readonly injector = inject(Injector);
  private readonly filing = inject(SaveSphereFilingGuard);

  protected readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly rows = computed<readonly TreeRow[]>(() => treeRows(this.store.collectionTree(), this.expanded()));
  protected readonly managing = signal<string | null>(null);
  protected readonly mode = signal<PanelMode | null>(null);
  protected readonly draft = signal('');
  protected readonly moveChoice = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly trashOpen = signal(false);
  protected readonly root = ROOT;

  protected readonly selectedId = computed(() => {
    const target = this.searches.target();
    return target?.kind === 'smart' ? target.collectionId : this.store.filters().collectionId;
  });
  protected readonly selectedNode = computed(() => {
    const id = this.selectedId();
    return id === null ? null : findNode(this.store.collectionTree(), id);
  });
  protected readonly targets = computed<readonly MoveTarget[]>(() => {
    const mode = this.mode();
    return mode?.kind === 'move' ? moveTargets(this.store.collectionTree(), mode.id) : [];
  });
  protected readonly modeNode = computed(() => {
    const mode = this.mode();
    return mode !== null && mode.kind !== 'create' ? findNode(this.store.collectionTree(), mode.id) : null;
  });
  protected readonly trashText = computed(() => {
    const node = this.modeNode();
    return this.mode()?.kind === 'trash' && node !== null ? trashPreview(node) : '';
  });
  protected readonly createParentName = computed(() => {
    const mode = this.mode();
    return mode?.kind === 'create' && mode.parentId !== null ? findNode(this.store.collectionTree(), mode.parentId)?.name ?? null : null;
  });

  constructor() {
    this.searches.ensureLoaded();
    effect(() => {
      if (this.trashOpen()) untracked(() => void this.store.loadTrashedCollections());
    });
  }

  protected isBusy(id: string): boolean {
    return this.store.busyIds().has(`collection:${id}`);
  }

  protected creating(): boolean {
    return this.store.busyIds().has('collection:new');
  }

  protected toggle(row: TreeRow): void {
    this.expanded.update((set) => {
      const next = new Set(set);
      if (next.has(row.node.id)) next.delete(row.node.id);
      else next.add(row.node.id);
      return next;
    });
  }

  protected select(id: string | null): void {
    if (id !== null && this.isSmart(id)) {
      if (id === this.selectedId()) this.searches.close();
      else this.searches.open({ kind: 'smart', collectionId: id });
      return;
    }
    this.searches.close();
    this.store.selectCollection(id === this.selectedId() ? null : id);
  }

  /** A smart collection is shared through its saved search; any other one as a notebook or as its task list (PD-271). */
  protected shareSubject(id: string, name: string): ShareSubject | null {
    if (this.isSmart(id)) {
      const search = searchOfCollection(this.searches.searches(), id);
      return search === undefined ? null : { name, options: [{ label: 'This smart collection', target: { kind: 'saved-search', id: search.id } }] };
    }
    return { name, options: [
      { label: 'The notebook and everything in it', target: { kind: 'notebook', id } },
      { label: 'Only its tasks (task list)', target: { kind: 'task-list', source: 'notebook', id } },
    ] };
  }

  protected isSmart(id: string): boolean {
    return this.searches.smartIds().has(id);
  }

  protected onIncludeDescendants(event: Event): void {
    this.store.setIncludeDescendants((event.target as HTMLInputElement).checked);
  }

  protected manage(id: string): void {
    this.managing.set(this.managing() === id ? null : id);
    this.close();
  }

  protected canNest(id: string): boolean {
    return canNestUnder(this.store.collectionTree(), id);
  }

  // ---- Forms -------------------------------------------------------------------------------------------------------------------------------------------

  protected open(mode: PanelMode): void {
    this.error.set(null);
    this.mode.set(mode);
    this.moveChoice.set('');
    if (mode.kind === 'rename') this.draft.set(this.modeNodeOf(mode.id)?.name ?? '');
    else this.draft.set('');
    if (mode.kind === 'create' && mode.parentId !== null) this.expanded.update((set) => new Set(set).add(mode.parentId!));
    if (mode.kind === 'create' || mode.kind === 'rename') afterNextRender(() => document.getElementById('savesphere-collection-name')?.focus(), { injector: this.injector });
  }

  protected close(): void {
    this.mode.set(null);
    this.error.set(null);
  }

  private modeNodeOf(id: string) {
    return findNode(this.store.collectionTree(), id);
  }

  protected onDraft(event: Event): void {
    this.draft.set((event.target as HTMLInputElement).value);
  }

  protected onMoveChoice(event: Event): void {
    this.moveChoice.set((event.target as HTMLSelectElement).value);
  }

  protected async submit(): Promise<void> {
    const mode = this.mode();
    if (mode === null) return;
    let answer: string | null;
    switch (mode.kind) {
      case 'create':
        // A name written inside a shared notebook is told to whoever can see that notebook.
        if (mode.parentId !== null && !(await this.filing.confirm({ notebookIds: [mode.parentId], what: 'the new notebook' }))) return;
        answer = await this.store.createCollection(this.draft(), mode.parentId);
        break;
      case 'rename':
        answer = await this.store.renameCollection(mode.id, this.draft());
        break;
      case 'move': {
        const choice = this.moveChoice();
        if (choice === '') return void this.error.set('Pick where to move it.');
        if (choice !== ROOT && !(await this.filing.confirm({ notebookIds: [choice], what: 'this notebook and everything in it' }))) return;
        answer = await this.store.moveCollection(mode.id, choice === ROOT ? null : choice);
        break;
      }
      case 'trash':
        answer = await this.store.trashCollection(mode.id);
        break;
    }
    if (answer !== null) return void this.error.set(answer);
    const focusId = mode.kind === 'create' ? null : mode.id;
    this.close();
    if (mode.kind === 'trash') this.managing.set(null);
    this.refocus(mode.kind === 'trash' ? null : focusId);
  }

  protected async reorder(id: string, direction: 'up' | 'down'): Promise<void> {
    const answer = await this.store.reorderCollection(id, direction);
    if (answer !== null) this.error.set(answer);
    this.refocus(id);
  }

  protected async restore(id: string): Promise<void> {
    const answer = await this.store.restoreCollection(id);
    if (answer !== null) this.error.set(answer);
    this.refocus(null);
  }

  /** The control that held focus may have left the page with its form or row: put focus on the row's Manage button, or on the heading. */
  private refocus(id: string | null): void {
    afterNextRender(() => {
      const target = (id === null ? null : document.getElementById(`savesphere-collection-manage-${id}`)) ?? document.getElementById('savesphere-collections-heading');
      target?.focus();
    }, { injector: this.injector });
  }

  protected rowLabel(row: TreeRow): string {
    return `${row.node.name}, ${this.isSmart(row.node.id) ? 'smart collection' : row.node.kind}`;
  }
}
