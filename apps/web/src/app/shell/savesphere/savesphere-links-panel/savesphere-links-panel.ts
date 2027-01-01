import { Component, Injector, afterNextRender, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereLink } from '@dude-devtools/contracts/hub';
import { groupBacklinks, toOutgoingLinkRow, type PickerCandidate } from '../../../core/savesphere/savesphere-view-model';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SaveSphereItemPicker } from '../savesphere-item-picker/savesphere-item-picker';

/**
 * The links of the open item (Milestone 872, shell exception #15): outgoing links with their kind, an "Add a link" form (pick an item by title, choose Related or
 * Source, optional label), relabel and remove for the links the owner made by hand, and read-only rows for the links the body or the system made (their origin
 * is said). Backlinks are grouped by the item they come from, with the kind and the block that holds the link; the Hub's backlink rows carry no passage text, so
 * no snippet is shown. Reads and writes only through `SaveSphereStore`.
 */
@Component({
  selector: 'app-savesphere-links-panel',
  imports: [RouterLink, SaveSphereItemPicker],
  templateUrl: './savesphere-links-panel.html',
})
export class SaveSphereLinksPanel {
  protected readonly store = inject(SaveSphereStore);
  private readonly injector = inject(Injector);

  protected readonly outgoing = computed(() => this.store.links().data.map((link) => ({ link, row: toOutgoingLinkRow(link, this.store.linkTitles()) })));
  protected readonly groups = computed(() => groupBacklinks(this.store.backlinks().data));
  protected readonly editable = this.store.detailEditable;

  protected readonly adding = signal(false);
  protected readonly target = signal<PickerCandidate | null>(null);
  protected readonly kind = signal<'related' | 'source'>('related');
  protected readonly labelDraft = signal('');
  protected readonly editing = signal<string | null>(null);
  /** The link whose removal waits for its confirmation (Destructive-Action Contract). */
  protected readonly removing = signal<string | null>(null);
  protected readonly editDraft = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly editError = signal<string | null>(null);

  protected isBusy(key: string): boolean {
    return this.store.busyIds().has(`link:${key}`);
  }

  protected titleOf(link: SaveSphereLink): string | null {
    return link.toItemId === null ? null : this.store.linkTitles().get(link.toItemId) ?? null;
  }

  // ---- Add ---------------------------------------------------------------------------------------------------------------------------------------------

  protected startAdd(): void {
    this.adding.set(true);
    this.target.set(null);
    this.kind.set('related');
    this.labelDraft.set('');
    this.error.set(null);
  }

  protected cancelAdd(): void {
    this.adding.set(false);
    this.target.set(null);
    this.error.set(null);
    afterNextRender(() => document.getElementById('savesphere-link-add')?.focus(), { injector: this.injector });
  }

  protected onPicked(candidate: PickerCandidate): void {
    this.target.set(candidate);
    this.error.set(null);
    afterNextRender(() => document.getElementById('savesphere-link-label')?.focus(), { injector: this.injector });
  }

  protected onKind(event: Event): void {
    this.kind.set((event.target as HTMLSelectElement).value === 'source' ? 'source' : 'related');
  }

  protected onLabel(event: Event): void {
    this.labelDraft.set((event.target as HTMLInputElement).value);
  }

  protected async submitAdd(): Promise<void> {
    const target = this.target();
    if (target === null) return void this.error.set('Pick the item to link to.');
    const answer = await this.store.addLink(target, this.kind(), this.labelDraft());
    if (answer !== null) return void this.error.set(answer);
    this.cancelAdd();
  }

  // ---- Edit and remove ---------------------------------------------------------------------------------------------------------------------------------

  protected startEdit(link: SaveSphereLink): void {
    this.editing.set(link.id);
    this.editDraft.set(link.label ?? '');
    this.editError.set(null);
    afterNextRender(() => document.getElementById('savesphere-link-edit')?.focus(), { injector: this.injector });
  }

  protected cancelEdit(linkId: string): void {
    this.editing.set(null);
    this.editError.set(null);
    afterNextRender(() => document.getElementById(`savesphere-link-edit-button-${linkId}`)?.focus(), { injector: this.injector });
  }

  protected onEditDraft(event: Event): void {
    this.editDraft.set((event.target as HTMLInputElement).value);
  }

  protected async saveEdit(link: SaveSphereLink): Promise<void> {
    const answer = await this.store.relabelLink(link, this.editDraft());
    if (answer !== null) return void this.editError.set(answer);
    this.cancelEdit(link.id);
  }

  protected async remove(link: SaveSphereLink): Promise<void> {
    this.removing.set(null);
    const answer = await this.store.removeLink(link);
    if (answer !== null) this.editError.set(answer);
    afterNextRender(() => document.getElementById('savesphere-link-add')?.focus(), { injector: this.injector });
  }
}
