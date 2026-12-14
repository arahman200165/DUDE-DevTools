import { Component, ElementRef, afterNextRender, computed, inject, output, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { QUICK_ADD_MAX_LENGTH } from '@dude-devtools/savesphere';
import { highlightSegments, quickAddPreview } from '../tasks-model';
import { SaveSphereTasksStore } from '../tasks.store';
import { TASKS_ENVIRONMENT } from '../tasks.token';

let nextId = 0;

/**
 * Quick add (32-SS5, Milestone 1015; PD-247): one line of natural English ("buy milk tomorrow 5pm !high"), read by the deterministic parser, with the result shown BEFORE anything is saved: the cleaned title, the
 * due date and time, the priority and a repeat phrase as chips, and the understood words marked in an echo of the line. Enter adds the task, Escape closes. A repeat phrase ("every monday", "every 2 weeks") is shown as a chip and saved as the task's recurrence rule (Milestone 1016). Reached
 * from the capture box area of the library, from the Agenda and from Ctrl+K "New task…". Lazy (`@defer`); Hub web only.
 */
@Component({
  selector: 'app-savesphere-quick-add',
  imports: [RouterLink, StatusGlyph],
  templateUrl: './savesphere-quick-add.html',
})
export class SaveSphereQuickAdd {
  readonly closed = output<void>();

  protected readonly store = inject(SaveSphereTasksStore);
  private readonly env = inject(TASKS_ENVIRONMENT);
  protected readonly id = `savesphere-quick-add-${nextId++}`;
  protected readonly text = signal('');
  protected readonly saving = signal(false);
  protected readonly added = signal<{ readonly id: string; readonly title: string } | null>(null);
  protected readonly max = QUICK_ADD_MAX_LENGTH;
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  protected readonly preview = computed(() => quickAddPreview(this.text(), { now: this.env.now().toISOString(), tz: this.env.timeZone }));
  protected readonly segments = computed(() => highlightSegments(this.text(), this.preview().tokens));

  constructor() {
    afterNextRender(() => this.field().nativeElement.focus());
  }

  protected onInput(event: Event): void {
    this.text.set((event.target as HTMLInputElement).value);
    if (this.added() !== null) this.added.set(null);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closed.emit();
    }
  }

  protected async submit(): Promise<void> {
    const preview = this.preview();
    if (!preview.canSave || this.saving()) return;
    this.saving.set(true);
    try {
      const item = await this.store.createFromPreview(preview);
      if (item === null) return;
      this.added.set({ id: item.id, title: item.title === '' ? preview.title : item.title });
      this.text.set('');
      this.field().nativeElement.value = '';
      this.field().nativeElement.focus();
    } finally {
      this.saving.set(false);
    }
  }
}
