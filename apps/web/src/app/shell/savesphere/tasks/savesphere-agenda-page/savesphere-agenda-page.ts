import { Component, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type { AgendaBucket, TaskPriority } from '@dude-devtools/savesphere';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereQuickAdd } from '../savesphere-quick-add/savesphere-quick-add';
import { SaveSphereTaskRow } from '../savesphere-task-row/savesphere-task-row';
import { AGENDA_BUCKETS, UNDO_WINDOW_MS, isAgendaBucket, nextBucket, nextRowIndex, type TaskView } from '../tasks-model';
import { SaveSphereTasksStore } from '../tasks.store';

/**
 * `/savesphere/agenda` (32-SS5, Milestone 1015; PD-247): the Agenda, five buckets (Today, Upcoming, Overdue, No date, Done) each a query over task items, in a rail that the arrow keys move through. A task is
 * completed with its checkbox (Space), then Undo is offered for 10 seconds; the due date and priority are edited in place. Arrow keys, `j` and `k` move between the checkboxes of the list. Quick add opens
 * above the list (`?new=1`, from Ctrl+K "New task…"); `?bucket=` opens a bucket (Ctrl+K "Today's tasks"). The open bucket is read again when the page regains focus and on a 60-second tick only while the page
 * is visible. The route is lazy and exists only on Hub web.
 */
@Component({
  selector: 'app-savesphere-agenda-page',
  imports: [RouterLink, StatusGlyph, SaveSphereNotice, SaveSphereQuickAdd, SaveSphereTaskRow],
  templateUrl: './savesphere-agenda-page.html',
})
export class SaveSphereAgendaPage {
  protected readonly store = inject(SaveSphereTasksStore);
  private readonly route = inject(ActivatedRoute);

  protected readonly buckets = AGENDA_BUCKETS;
  protected readonly quickOpen = signal(false);
  protected readonly undoSeconds = UNDO_WINDOW_MS / 1000;
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly rail = viewChild<ElementRef<HTMLElement>>('rail');

  constructor() {
    const destroyRef = inject(DestroyRef);
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const bucket = params.get('bucket');
      if (params.get('new') === '1') this.quickOpen.set(true);
      void this.store.select(isAgendaBucket(bucket) ? bucket : this.store.bucket());
    });
    void this.store.loadSummary();
    const stop = this.store.watch();
    destroyRef.onDestroy(stop);
  }

  protected bucketInfo(): (typeof AGENDA_BUCKETS)[number] {
    return this.buckets.find((bucket) => bucket.id === this.store.bucket()) ?? this.buckets[0]!;
  }

  protected choose(bucket: AgendaBucket): void {
    void this.store.select(bucket);
  }

  /** Arrow keys, Home and End move through the rail; the focus follows the choice. */
  protected onRailKeydown(event: KeyboardEvent): void {
    const to = nextBucket(event.key, this.store.bucket());
    if (to === null) return;
    event.preventDefault();
    this.choose(to);
    queueMicrotask(() => this.rail()?.nativeElement.querySelector<HTMLElement>(`[data-bucket="${to}"]`)?.focus());
  }

  /** Arrow keys, `j`, `k`, Home and End move between the checkboxes of the list. */
  protected onListKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    const typing = (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'checkbox') || target.tagName === 'SELECT';
    if (event.ctrlKey || event.metaKey || event.altKey || typing) return;
    const checks = Array.from(this.list()?.nativeElement.querySelectorAll<HTMLElement>('[data-task-check]') ?? []);
    const at = checks.indexOf(target);
    if (at < 0) return;
    const to = nextRowIndex(event.key, at, checks.length);
    if (to === null) return;
    event.preventDefault();
    checks[to]?.focus();
  }

  protected complete(task: TaskView): void {
    void this.store.complete(task);
  }

  protected setDue(task: TaskView, due: string | null): void {
    void this.store.setDue(task, due);
  }

  protected skip(task: TaskView): void {
    void this.store.skip(task);
  }

  protected setRecurrence(task: TaskView, rule: string | null): void {
    void this.store.setRecurrence(task, rule);
  }

  protected setPriority(task: TaskView, priority: TaskPriority): void {
    void this.store.setPriority(task, priority);
  }

  protected closeQuickAdd(): void {
    this.quickOpen.set(false);
  }
}
