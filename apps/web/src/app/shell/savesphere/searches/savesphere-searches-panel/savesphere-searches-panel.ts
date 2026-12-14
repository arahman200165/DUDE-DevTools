import { Component, Injector, afterNextRender, inject, signal } from '@angular/core';
import { SaveSphereStore } from '../../../../core/savesphere/savesphere.store';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereSearchIcon } from '../savesphere-search-icon/savesphere-search-icon';
import { SEARCH_NAME_MAX, type SearchEntry } from '../searches-model';
import { SaveSphereSearchesStore } from '../searches.store';

/** What the open inline form is doing for one entry: rename it, or make a smart collection of it. */
type PanelMode = { readonly kind: 'rename' | 'smart'; readonly id: string };

/**
 * The "Saved searches" section of the Notebooks and tags rail (32-SS5, Milestone 1013; PD-246): every saved search and smart collection of the owner, in the owner's order. Opening one re-runs the search in
 * the main column (a smart collection shows its members, read-only). A smart collection carries the word "Smart" and its own icon, never a colour alone. Each entry has a Manage button with its actions: rename,
 * edit the query, make a smart collection (a plain search), freeze (a smart collection), move up or down and delete (a plain search; two steps: ask, then confirm within 60 seconds, nothing is deleted by the first
 * click). A search that backs a smart collection cannot be deleted (it is freed by the freeze). Reads and writes only through `SaveSphereSearchesStore`; every refusal is a fixed sentence beside the entry.
 */
@Component({
  selector: 'app-savesphere-searches-panel',
  imports: [SaveSphereNotice, SaveSphereSearchIcon],
  templateUrl: './savesphere-searches-panel.html',
})
export class SaveSphereSearchesPanel {
  protected readonly store = inject(SaveSphereSearchesStore);
  private readonly library = inject(SaveSphereStore);
  private readonly injector = inject(Injector);

  protected readonly managing = signal<string | null>(null);
  protected readonly mode = signal<PanelMode | null>(null);
  protected readonly draft = signal('');
  protected readonly message = signal<string | null>(null);
  protected readonly nameMax = SEARCH_NAME_MAX;

  constructor() {
    this.store.ensureLoaded();
  }

  protected readonly offline = this.library.offline;

  protected isBusy(entry: SearchEntry): boolean {
    return this.store.isBusy(`search:${entry.search.id}`) || this.offline();
  }

  protected isOpen(entry: SearchEntry): boolean {
    const target = this.store.target();
    if (target === null) return false;
    return target.kind === 'saved' ? target.id === entry.search.id : target.collectionId === entry.search.smartCollectionOf;
  }

  protected deleting(entry: SearchEntry): boolean {
    const flow = this.store.deleteFlow();
    return flow.request?.id === entry.search.id && flow.phase !== 'idle' && flow.phase !== 'done';
  }

  protected open(entry: SearchEntry): void {
    this.store.open(entry.smart ? { kind: 'smart', collectionId: entry.search.smartCollectionOf as string } : { kind: 'saved', id: entry.search.id });
  }

  protected manage(id: string): void {
    this.managing.set(this.managing() === id ? null : id);
    this.store.cancelDelete();
    this.closeForm();
  }

  protected openForm(mode: PanelMode, entry: SearchEntry): void {
    this.message.set(null);
    this.store.cancelDelete();
    this.mode.set(mode);
    this.draft.set(mode.kind === 'rename' ? entry.label : entry.search.name);
    afterNextRender(() => document.getElementById('savesphere-searches-name')?.focus(), { injector: this.injector });
  }

  protected closeForm(): void {
    this.mode.set(null);
    this.message.set(null);
  }

  protected onDraft(event: Event): void {
    this.draft.set((event.target as HTMLInputElement).value);
  }

  protected async submit(entry: SearchEntry): Promise<void> {
    const mode = this.mode();
    if (mode === null) return;
    const answer = mode.kind === 'rename'
      ? await (entry.smart ? this.store.renameSmart(entry.search.smartCollectionOf as string, this.draft()) : this.store.rename(entry.search.id, this.draft()))
      : await this.store.makeSmart(entry.search.id, this.draft());
    if (answer !== null) return void this.message.set(answer);
    this.closeForm();
    this.refocus(entry.search.id);
  }

  protected edit(entry: SearchEntry): void {
    this.store.open(entry.smart ? { kind: 'smart', collectionId: entry.search.smartCollectionOf as string } : { kind: 'saved', id: entry.search.id }, 'edit');
  }

  protected freeze(entry: SearchEntry): void {
    this.store.open({ kind: 'smart', collectionId: entry.search.smartCollectionOf as string }, 'freeze');
  }

  protected async move(entry: SearchEntry, direction: 'up' | 'down'): Promise<void> {
    this.message.set(await this.store.move(entry.search.id, direction));
    this.refocus(entry.search.id);
  }

  protected ask(entry: SearchEntry): void {
    this.closeForm();
    this.store.askDelete(entry.search.id);
  }

  protected async confirmDelete(): Promise<void> {
    await this.store.confirmDelete();
    this.managing.set(null);
    this.refocus(null);
  }

  /** The control that held focus may have left the page with its form or row: put focus on the entry's Manage button, or on the heading. */
  private refocus(id: string | null): void {
    afterNextRender(() => {
      const target = (id === null ? null : document.getElementById(`savesphere-search-manage-${id}`)) ?? document.getElementById('savesphere-searches-heading');
      target?.focus();
    }, { injector: this.injector });
  }
}
