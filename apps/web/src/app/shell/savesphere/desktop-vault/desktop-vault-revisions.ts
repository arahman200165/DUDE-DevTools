import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { DesktopVaultStore } from '../../../core/savesphere/desktop-vault/desktop-vault.store';
import { draftFields, draftOf } from '../../../core/savesphere/savesphere-vault';

/**
 * The earlier revisions of the open vault item on the desktop page (32-SS6, Milestone 1105, PD-289), as on Hub web: list, and restore one as the new current version (the
 * version it replaces becomes a revision). The old values pass through this method only and are never kept.
 */
@Component({
  selector: 'app-desktop-vault-revisions',
  template: `
    <section aria-labelledby="dvault-revisions-title" data-testid="dvault-revisions">
      <h3 id="dvault-revisions-title" class="text-ui font-semibold text-text">Revisions</h3>
      @if (revisions().length === 0) {
        <p class="text-ui-xs text-text-muted">No earlier revisions. The last ten versions are kept, encrypted.</p>
      } @else {
        <ul class="mt-1 flex flex-col gap-1">
          @for (entry of revisions(); track entry.revision) {
            <li class="flex flex-wrap items-center gap-2 text-ui">
              <span class="text-text">Revision {{ entry.revision }}</span>
              <span class="text-ui-xs text-text-muted">{{ formatTime(entry.createdAt) }}</span>
              @if (!readOnly()) {
                <button type="button" class="dude-chip dude-chip-off" [attr.data-testid]="'dvault-restore-revision-' + entry.revision" [disabled]="vault.busy() !== null" (click)="restore(entry.revision)">Restore this revision</button>
              }
            </li>
          }
        </ul>
        <p class="mt-1 text-ui-xs text-text-muted">Restoring makes that version current; the version it replaces becomes a revision, so nothing is lost.</p>
      }
    </section>
  `,
})
export class DesktopVaultRevisions {
  protected readonly vault = inject(DesktopVaultStore);
  readonly itemId = input.required<string>();
  /** The open item's current revision: a save reloads the list. */
  readonly revision = input.required<number>();
  readonly readOnly = input(false);
  protected readonly revisions = signal<readonly { readonly revision: number; readonly createdAt: string }[]>([]);
  private request = 0;

  constructor() {
    effect(() => {
      const id = this.itemId();
      this.revision();
      untracked(() => void this.load(id));
    });
    inject(DestroyRef).onDestroy(() => { this.request++; });
  }

  private async load(id: string): Promise<void> {
    const request = ++this.request;
    this.revisions.set([]);
    const answer = await this.vault.run('revisions', (b) => b.listRevisions({ id }));
    if (answer !== null && request === this.request) this.revisions.set([...answer.revisions].sort((a, b) => b.revision - a.revision));
  }

  protected async restore(revision: number): Promise<void> {
    const item = this.vault.selected();
    if (item === null || item.trashedAt !== null) return;
    const old = await this.vault.run('revision', (b) => b.getRevision({ id: item.id, revision }));
    // A lock, or another item opened meanwhile: nothing is written.
    if (old === null || this.vault.selected() !== item) return;
    const draft = draftOf({ type: item.type, title: old.title, fields: { ...old.fields } });
    const result = await this.vault.run('revision', (b) => b.update({ id: item.id, title: draft.title, fields: draftFields(item.type, draft), basedOnRevision: item.revision }));
    if (result === null || this.vault.selected() !== item) return;
    this.vault.selected.set(result.item);
    this.vault.revealed.set(null);
    this.vault.notice.set(`Revision ${revision} was restored as the current version.`);
    await this.vault.loadList();
  }

  protected formatTime(iso: string): string {
    const at = Date.parse(iso);
    return Number.isNaN(at) ? iso : new Date(at).toLocaleString();
  }
}
