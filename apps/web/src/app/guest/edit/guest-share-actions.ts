import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import type { SaveSphereGuestItem, SaveSphereGuestShareResponse } from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';
import { GuestWriteApi } from './guest-write-api';

/**
 * The changes to a share's notebooks (32-SS6, Milestone 1071, PD-274): a new note or task and a nested notebook (`add`), renaming a nested notebook (`edit`), and restoring what is in the trash (`trash`).
 * A saved search or view takes none of them, and a task list takes tasks in its own notebook only.
 */
@Component({
  selector: 'guest-share-actions',
  template: `
    @if (canAdd()) {
      <form class="mt-3 flex flex-wrap items-center gap-2 text-xs" aria-label="New item" (submit)="createItem($event, title, itemNotebook.value)">
        <label class="flex items-center gap-1">
          New
          @if (!taskList()) {
            <select name="type" class="dude-input" aria-label="Kind of new item">
              <option value="note">Note</option>
              <option value="task">Task</option>
            </select>
          } @else {
            <span>task</span>
          }
        </label>
        <label class="flex items-center gap-1">
          Title
          <input #title class="dude-input" maxlength="300" />
        </label>
        <label class="flex items-center gap-1" [hidden]="addTargets().length < 2">
          In
          <select #itemNotebook class="dude-input">
            @for (notebook of addTargets(); track notebook.id) {
              <option [value]="notebook.id">{{ notebook.name }}</option>
            }
          </select>
        </label>
        <button type="submit" class="dude-chip dude-chip-off" [disabled]="busy()">Create</button>
      </form>
      @if (!taskList()) {
        <form class="mt-2 flex flex-wrap items-center gap-2 text-xs" aria-label="New notebook" (submit)="createNotebook($event, name, parent.value)">
          <label class="flex items-center gap-1">
            New notebook
            <input #name class="dude-input" maxlength="120" required />
          </label>
          <label class="flex items-center gap-1" [hidden]="addTargets().length < 2">
            Inside
            <select #parent class="dude-input">
              @for (notebook of addTargets(); track notebook.id) {
                <option [value]="notebook.id">{{ notebook.name }}</option>
              }
            </select>
          </label>
          <button type="submit" class="dude-chip dude-chip-off" [disabled]="busy()">Create notebook</button>
        </form>
      }
    }

    @if (renamable().length > 0) {
      <form class="mt-2 flex flex-wrap items-center gap-2 text-xs" aria-label="Rename notebook" (submit)="renameNotebook($event, which.value, newName)">
        <label class="flex items-center gap-1">
          Rename
          <select #which class="dude-input">
            @for (notebook of renamable(); track notebook.id) {
              <option [value]="notebook.id">{{ notebook.name }}</option>
            }
          </select>
        </label>
        <label class="flex items-center gap-1">
          to
          <input #newName class="dude-input" maxlength="120" required />
        </label>
        <button type="submit" class="dude-chip dude-chip-off" [disabled]="busy()">Rename notebook</button>
      </form>
    }

    @if (canRestore()) {
      <div class="mt-3">
        <button type="button" class="dude-chip dude-chip-off" [attr.aria-expanded]="trash() !== null" (click)="toggleTrash()">Trash</button>
        @if (trash(); as list) {
          @if (list.length === 0) {
            <p class="mt-2 text-xs text-text-muted">There is nothing to restore.</p>
          } @else {
            <ul class="mt-2 divide-y divide-border rounded-sm border border-border bg-panel" aria-label="In the trash">
              @for (item of list; track item.id) {
                <li class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span>{{ item.title || 'Untitled' }}</span>
                  <button type="button" class="dude-chip dude-chip-off" [disabled]="busy()" (click)="restore(item)">Restore<span class="sr-only"> {{ item.title || 'Untitled' }}</span></button>
                </li>
              }
            </ul>
            @if (trashCursor()) {
              <button type="button" class="mt-2 dude-chip dude-chip-off" (click)="moreTrash()">Show more</button>
            }
          }
        }
      </div>
    }

    <p role="status" class="mt-2 text-xs text-text-muted">{{ status() }}</p>
    @if (error(); as message) {
      <p role="alert" class="text-xs text-error">{{ message }}</p>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestShareActions {
  private readonly api = inject(GuestWriteApi);
  private readonly router = inject(Router);

  readonly shared = input.required<SaveSphereGuestShareResponse>();
  /** A notebook or an item changed: the page reads the share again. */
  readonly changed = output<void>();

  protected readonly busy = signal(false);
  protected readonly status = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly trash = signal<readonly SaveSphereGuestItem[] | null>(null);
  protected readonly trashCursor = signal<string | null>(null);

  private readonly share = computed(() => this.shared().share);
  protected readonly taskList = computed(() => this.share().kind === 'task-list');
  /** A task list files new tasks in its own notebook only. */
  protected readonly addTargets = computed(() => this.shared().notebooks.filter((n) => !this.taskList() || n.parentId === null));
  protected readonly canAdd = computed(() => this.share().capabilities.includes('add') && ['notebook', 'task-list'].includes(this.share().kind) && this.addTargets().length > 0);
  protected readonly renamable = computed(() => (this.share().capabilities.includes('edit') ? this.shared().notebooks.filter((n) => n.parentId !== null) : []));
  protected readonly canRestore = computed(() => this.share().capabilities.includes('trash') && ['notebook', 'item', 'task-list'].includes(this.share().kind));

  constructor() {
    let shown = '';
    effect(() => {
      const id = this.share().shareId;
      untracked(() => {
        if (id === shown) return;
        shown = id;
        this.trash.set(null);
        this.status.set('');
        this.error.set(null);
      });
    });
  }

  protected createItem(event: Event, title: HTMLInputElement, notebookId: string): void {
    event.preventDefault();
    // Absent in a task list, which takes tasks only.
    const type = (event.target as HTMLFormElement).querySelector<HTMLSelectElement>('[name="type"]')?.value;
    void this.run(async () => {
      const { item } = await this.api.createItem(notebookId, this.taskList() || type === 'task' ? 'task' : 'note', title.value.trim());
      await this.router.navigate(['/shared/items', item.id], { queryParams: { share: this.share().shareId } });
    }, '');
  }

  protected createNotebook(event: Event, name: HTMLInputElement, parentId: string): void {
    event.preventDefault();
    if (name.value.trim() === '') return;
    void this.run(async () => {
      await this.api.createNotebook(parentId, name.value.trim());
      name.value = '';
      this.changed.emit();
    }, 'Notebook created.');
  }

  protected renameNotebook(event: Event, notebookId: string, name: HTMLInputElement): void {
    event.preventDefault();
    if (name.value.trim() === '') return;
    void this.run(async () => {
      await this.api.renameNotebook(notebookId, name.value.trim());
      name.value = '';
      this.changed.emit();
    }, 'Notebook renamed.');
  }

  protected toggleTrash(): void {
    if (this.trash() !== null) return this.trash.set(null);
    void this.run(() => this.loadTrash(), '');
  }

  protected moreTrash(): void {
    void this.run(() => this.loadTrash(this.trashCursor() ?? undefined), '');
  }

  protected restore(item: SaveSphereGuestItem): void {
    void this.run(async () => {
      await this.api.restore(item.id);
      this.trash.update((list) => (list ?? []).filter((entry) => entry.id !== item.id));
      this.changed.emit();
    }, `${item.title || 'Untitled'} restored.`);
  }

  private async loadTrash(cursor?: string): Promise<void> {
    const page = await this.api.trashed(this.share().shareId, cursor);
    this.trash.update((list) => (cursor === undefined ? page.items : [...(list ?? []), ...page.items]));
    this.trashCursor.set(page.nextCursor);
  }

  private async run(work: () => Promise<unknown>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.status.set('');
    try {
      await work();
      this.status.set(done);
    } catch (error) {
      this.error.set(this.api.failed(error));
    } finally {
      this.busy.set(false);
    }
  }
}
