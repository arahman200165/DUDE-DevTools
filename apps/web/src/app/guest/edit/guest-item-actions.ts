import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import type { SaveSphereGuestItemDetail, SaveSphereGuestNotebook } from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';
import { GuestApi } from '../guest-api';
import { GuestWriteApi } from './guest-write-api';

/** A notebook of one share the item can move between. */
interface MoveShare {
  readonly shareId: string;
  readonly title: string;
  readonly notebooks: readonly SaveSphereGuestNotebook[];
}

/**
 * The changes to one shared item outside its body (32-SS6, Milestone 1071, PD-274): title, tags, task status and due, a file upload, move and trash. Each control shows only with its capability, and the
 * Hub's answer is what decides: its refusals and limits are shown as they are.
 */
@Component({
  selector: 'guest-item-actions',
  template: `
    <section aria-label="Changes" class="rounded-sm border border-border bg-panel p-3 text-sm">
      @if (can('edit')) {
        <form class="flex flex-wrap items-center gap-2" (submit)="rename($event, title.value)">
          <label class="flex min-w-0 flex-1 items-center gap-2 text-xs">
            Title
            <input #title class="dude-input min-w-0 flex-1" maxlength="300" [value]="item().title" />
          </label>
          <button type="submit" class="dude-chip dude-chip-off" [disabled]="busy()">Rename</button>
        </form>
      }

      @if (item().task; as task) {
        @if (can('tasks')) {
          <form class="mt-3 flex flex-wrap items-center gap-2 text-xs" aria-label="Task" (submit)="saveTask($event, status.value, due.value, priority.value)">
            <label class="flex items-center gap-1">
              Status
              <select #status class="dude-input">
                @for (option of statuses; track option.value) {
                  <option [value]="option.value" [selected]="task.status === option.value">{{ option.label }}</option>
                }
                @if (task.status === 'done') {
                  <option value="done" selected>Done</option>
                }
              </select>
            </label>
            <label class="flex items-center gap-1">
              Due
              <input #due type="date" class="dude-input" [value]="dueDay()" />
            </label>
            <label class="flex items-center gap-1">
              Priority
              <select #priority class="dude-input">
                <option value="" [selected]="task.priority === null">None</option>
                @for (option of priorities; track option.value) {
                  <option [value]="option.value" [selected]="task.priority === option.value">{{ option.label }}</option>
                }
              </select>
            </label>
            <button type="submit" class="dude-chip dude-chip-off" [disabled]="busy()">Save task</button>
            @if (task.status !== 'done') {
              <button type="button" class="dude-chip dude-chip-off" [disabled]="busy()" (click)="complete()">Complete</button>
            }
          </form>
        }
      }

      @if (can('organize')) {
        <div class="mt-3 text-xs">
          <ul class="flex flex-wrap gap-1" aria-label="Edit tags">
            @for (tag of item().tags; track tag) {
              <li>
                <button type="button" class="dude-chip dude-chip-off" [disabled]="busy()" [attr.aria-label]="'Remove tag ' + tag" (click)="removeTag(tag)">{{ tag }} ×</button>
              </li>
            }
          </ul>
          <form class="mt-2 flex flex-wrap items-center gap-2" (submit)="addTag($event, newTag)">
            <label class="flex items-center gap-2">
              New tag
              <input #newTag class="dude-input" maxlength="64" />
            </label>
            <button type="submit" class="dude-chip dude-chip-off" [disabled]="busy()">Add tag</button>
          </form>
        </div>
      }

      @if (can('add') && item().type !== 'file') {
        <label class="mt-3 flex flex-wrap items-center gap-2 text-xs">
          Attach a file (100 MB at most)
          <input type="file" [disabled]="busy()" (change)="upload($event)" />
        </label>
      }

      <div class="mt-3 flex flex-wrap gap-2">
        @if (can('move') && item().notebooks.length > 0) {
          <button type="button" class="dude-chip dude-chip-off" [attr.aria-expanded]="moving() !== null" (click)="toggleMove()">Move to another notebook</button>
        }
        @if (can('trash')) {
          <button #opener type="button" class="dude-chip dude-chip-off" [attr.aria-expanded]="confirming()" (click)="confirming.set(!confirming())">Move to trash…</button>
        }
      </div>

      @if (moving(); as shares) {
        @if (shares.length === 0) {
          <p class="mt-2 text-xs text-text-muted">There is no other notebook it can be moved to.</p>
        } @else {
          <form class="mt-2 flex flex-wrap items-center gap-2 text-xs" aria-label="Move" (submit)="move($event, from.value, to.value)">
            <label class="flex items-center gap-1">
              From
              <select #from class="dude-input" (change)="fromId.set(from.value)">
                @for (notebook of item().notebooks; track notebook.id) {
                  <option [value]="notebook.id" [selected]="fromId() === notebook.id">{{ notebook.name }}</option>
                }
              </select>
            </label>
            <label class="flex items-center gap-1">
              To
              <select #to class="dude-input">
                @for (notebook of targets(); track notebook.id) {
                  <option [value]="notebook.id">{{ notebook.name }}</option>
                }
              </select>
            </label>
            <button type="submit" class="dude-chip dude-chip-off" [disabled]="busy() || targets().length === 0">Move</button>
          </form>
        }
      }

      @if (confirming()) {
        <div role="group" aria-label="Confirm trash" class="mt-2 rounded-sm border border-warning p-2 text-xs">
          <p>Move “{{ item().title || 'Untitled' }}” to the trash? If it is also filed somewhere that is not shared with you, it is only taken out of the shared notebook.</p>
          <div class="mt-2 flex flex-wrap gap-2">
            <button #cancel type="button" class="dude-chip dude-chip-off" (click)="cancelTrash()">Cancel</button>
            <button type="button" class="dude-chip dude-chip-off" [disabled]="busy()" (click)="trash()">Move to trash</button>
          </div>
        </div>
      }

      <p role="status" class="mt-2 text-xs text-text-muted">{{ progress() }}</p>
      @if (error(); as message) {
        <p role="alert" class="text-xs text-error">{{ message }}</p>
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestItemActions {
  private readonly api = inject(GuestWriteApi);
  private readonly reads = inject(GuestApi);
  private readonly cancelButton = viewChild<ElementRef<HTMLElement>>('cancel');
  private readonly opener = viewChild<ElementRef<HTMLElement>>('opener');

  readonly item = input.required<SaveSphereGuestItemDetail>();
  /** Something changed: the page reads the item again. */
  readonly changed = output<void>();
  /** The item is in the trash or out of the shared notebooks. */
  readonly removed = output<void>();

  protected readonly statuses = [{ value: 'todo', label: 'To do' }, { value: 'doing', label: 'Doing' }, { value: 'cancelled', label: 'Cancelled' }] as const;
  protected readonly priorities = [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] as const;
  protected readonly busy = signal(false);
  protected readonly progress = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly confirming = signal(false);
  protected readonly moving = signal<readonly MoveShare[] | null>(null);
  protected readonly fromId = signal('');
  protected readonly dueDay = computed(() => this.item().task?.due?.slice(0, 10) ?? '');
  /** The other notebooks of every share that holds the chosen one. */
  protected readonly targets = computed(() => {
    const from = this.fromId();
    const found = (this.moving() ?? []).filter((share) => share.notebooks.some((n) => n.id === from)).flatMap((share) => share.notebooks);
    return [...new Map(found.filter((n) => n.id !== from).map((n) => [n.id, n])).values()];
  });

  constructor() {
    let shown = '';
    effect(() => {
      const id = this.item().id;
      untracked(() => {
        if (id === shown) return;
        shown = id;
        this.confirming.set(false);
        this.moving.set(null);
        this.error.set(null);
        this.progress.set('');
      });
    });
    // The safe choice takes focus.
    effect(() => this.cancelButton()?.nativeElement.focus());
  }

  protected can(capability: SaveSphereGuestItemDetail['capabilities'][number]): boolean {
    return this.item().capabilities.includes(capability);
  }

  protected rename(event: Event, title: string): void {
    event.preventDefault();
    if (title === this.item().title) return;
    void this.run(() => this.api.renameItem(this.item().id, title), 'Renamed.');
  }

  protected saveTask(event: Event, status: string, due: string, priority: string): void {
    event.preventDefault();
    const task = this.item().task;
    if (task === undefined) return;
    // Only what was changed is sent: a due time the date field cannot show is kept.
    const change = {
      ...(status === task.status ? {} : { status: status as 'todo' | 'doing' | 'cancelled' }),
      ...(due === this.dueDay() ? {} : { due: due || null }),
      ...(priority === (task.priority ?? '') ? {} : { priority: (priority || null) as 'low' | 'medium' | 'high' | null }),
    };
    if (Object.keys(change).length === 0) return;
    void this.run(() => this.api.updateTask(this.item().id, change), 'Task saved.');
  }

  protected complete(): void {
    void this.run(() => this.api.completeTask(this.item().id), 'Task completed.');
  }

  protected addTag(event: Event, field: HTMLInputElement): void {
    event.preventDefault();
    const name = field.value.trim();
    if (name === '') return;
    void this.run(async () => {
      await this.api.tag(this.item().id, name, true);
      field.value = '';
    }, 'Tag added.');
  }

  protected removeTag(name: string): void {
    void this.run(() => this.api.tag(this.item().id, name, false), 'Tag removed.');
  }

  protected upload(event: Event): void {
    const field = event.target as HTMLInputElement;
    const file = field.files?.[0];
    if (file === undefined) return;
    void this.run(async () => {
      this.progress.set(`Uploading ${file.name}…`);
      await this.api.attach(this.item().id, file, (done) => this.progress.set(`Uploading ${file.name}: ${done.totalBytes === 0 ? 100 : Math.round((done.receivedBytes / done.totalBytes) * 100)}%`));
    }, `${file.name} attached.`).finally(() => (field.value = ''));
  }

  protected toggleMove(): void {
    if (this.moving() !== null) return this.moving.set(null);
    void this.run(async () => {
      const { shares } = await this.reads.shares();
      const details = await Promise.all(shares.filter((s) => s.capabilities.includes('move')).map((s) => this.reads.share(s.shareId)));
      this.fromId.set(this.item().notebooks[0]?.id ?? '');
      this.moving.set(details.map((d) => ({ shareId: d.share.shareId, title: d.share.title, notebooks: d.notebooks })));
    }, '', false);
  }

  protected move(event: Event, from: string, to: string): void {
    event.preventDefault();
    if (to === '') return;
    void this.run(async () => {
      await this.api.move(this.item().id, from, to);
      this.moving.set(null);
    }, 'Moved.');
  }

  protected cancelTrash(): void {
    this.confirming.set(false);
    this.opener()?.nativeElement.focus();
  }

  protected trash(): void {
    void this.run(async () => {
      await this.api.trash(this.item().id);
      this.removed.emit();
    }, '', false);
  }

  /** One change at a time; the sentence after it is announced. */
  private async run(work: () => Promise<unknown>, done: string, changes = true): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.progress.set('');
    try {
      await work();
      this.progress.set(done);
      if (changes) this.changed.emit();
    } catch (error) {
      this.progress.set('');
      this.error.set(this.api.failed(error));
    } finally {
      this.busy.set(false);
    }
  }
}
