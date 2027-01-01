import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { Editor } from '@tiptap/core';
import type { ChecklistLine } from '@dude-devtools/savesphere';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { CONVERT_REFUSALS, STATUS_LABELS, convertPlan, convertRefusal, type ConvertPlan } from '../tasks-model';
import { SaveSphereTasksStore, type NoteTaskChip } from '../tasks.store';
import { TASKS_ENVIRONMENT } from '../tasks.token';
import { CONVERT_SHORTCUT_ARIA, checklistLineAt, isConvertShortcut } from './checklist-line';

/**
 * Convert to task (32-SS5, Milestone 1015; PD-247): beside the editor toolbar. With the caret in a checklist line it offers "Convert to task": a preview of the task the line would become (the cleaned title, the
 * date and priority it understood), then Create, which makes a task item and links it back to the note block through the line's stable block ID (PD-128). The line stays as it is; the task shows next to it as a
 * chip in "Tasks from this note". Only a line the owner chooses is converted: no checklist is ever scanned. The chip list is read from the note's links, so the Yjs document is not edited (a task chip attribute
 * would be a document schema change, PD-223). Lazy (`@defer` in the editor); Hub web and (Milestone 1102) a desktop, where the task and its link are replica operations.
 */
@Component({
  selector: 'app-savesphere-convert-task',
  imports: [RouterLink, StatusGlyph],
  templateUrl: './savesphere-convert-task.html',
})
export class SaveSphereConvertTask {
  readonly editor = input.required<Editor | null>();
  readonly noteId = input.required<string>();
  readonly editable = input(false);

  protected readonly store = inject(SaveSphereTasksStore);
  private readonly env = inject(TASKS_ENVIRONMENT);

  protected readonly line = signal<ChecklistLine | null>(null);
  protected readonly chips = signal<readonly NoteTaskChip[]>([]);
  protected readonly plan = signal<ConvertPlan | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ readonly kind: 'info' | 'error'; readonly text: string } | null>(null);
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly shortcut = CONVERT_SHORTCUT_ARIA;
  private readonly injector = inject(Injector);
  private readonly createButton = viewChild<ElementRef<HTMLButtonElement>>('createButton');

  /** The chip of the line the caret is in, when it was already converted. */
  protected readonly lineChip = computed(() => {
    const blockId = this.line()?.blockId;
    return blockId === null || blockId === undefined ? null : this.chips().find((chip) => chip.blockId === blockId) ?? null;
  });
  protected readonly refusal = computed(() => {
    const refusal = convertRefusal(this.line(), this.lineChip() !== null);
    return refusal === null ? null : CONVERT_REFUSALS[refusal];
  });

  constructor() {
    effect((onCleanup) => {
      const editor = this.editor();
      if (editor === null || editor.isDestroyed) {
        this.line.set(null);
        return;
      }
      const read = (): void => {
        if (!editor.isDestroyed) this.line.set(checklistLineAt(editor.state.selection.$from));
      };
      // Capture phase: the editor's own Enter keys never see the shortcut.
      const dom = editor.view.dom;
      const onKey = (event: KeyboardEvent): void => {
        if (!this.editable() || !isConvertShortcut(event)) return;
        event.preventDefault();
        event.stopPropagation();
        this.review();
        if (this.plan() !== null) afterNextRender(() => this.createButton()?.nativeElement.focus(), { injector: this.injector });
      };
      dom.addEventListener('keydown', onKey, true);
      editor.on('selectionUpdate', read);
      editor.on('transaction', read);
      read();
      onCleanup(() => {
        dom.removeEventListener('keydown', onKey, true);
        editor.off('selectionUpdate', read);
        editor.off('transaction', read);
      });
    });
    effect(() => {
      const id = this.noteId();
      untracked(() => void this.refreshChips(id));
    });
  }

  private async refreshChips(noteId: string): Promise<void> {
    const chips = await this.store.noteTasks(noteId);
    if (noteId === this.noteId()) this.chips.set(chips);
  }

  /** Step one: shows what the line would become. Nothing is created. */
  protected review(): void {
    const line = this.line();
    this.message.set(null);
    if (line === null || this.busy() || this.refusal() !== null) return;
    const plan = convertPlan(line, this.noteId(), { now: this.env.now().toISOString(), tz: this.env.timeZone });
    this.plan.set(plan);
  }

  protected cancel(): void {
    this.plan.set(null);
  }

  /** Step two: creates the task and links it back. */
  protected async create(): Promise<void> {
    const plan = this.plan();
    if (plan === null || this.busy()) return;
    this.busy.set(true);
    try {
      const result = await this.store.convert(this.noteId(), plan);
      this.plan.set(null);
      if (result === null) {
        this.message.set({ kind: 'error', text: this.store.notice()?.text ?? 'The task could not be created. Nothing was changed.' });
        return;
      }
      await this.refreshChips(this.noteId());
      this.message.set(result.problems.length === 0 ? { kind: 'info', text: 'The line is now a task. It stays in the checklist and shows below.' } : { kind: 'error', text: `The task was created. ${result.problems.join(' ')}` });
    } finally {
      this.busy.set(false);
    }
  }
}
