import { NgComponentOutlet } from '@angular/common';
import { Component, DestroyRef, computed, inject, output, signal } from '@angular/core';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereQueryBuilder } from '../savesphere-query-builder/savesphere-query-builder';
import { SaveSphereViewList } from '../savesphere-view-list/savesphere-view-list';
import { describeIssue } from '../query-builder-model';
import { KIND_FALLBACK_TEXT, selectableKinds, type ViewKind } from '../view-kinds';
import { rendererFor } from '../view-renderers';
import { VIEWS_NEED_HUB } from '../views.port';
import { SaveSphereViewsStore } from '../views.store';
import { SaveSphereShareButton } from '../../sharing/savesphere-share-button';
import type { ShareSubject } from '../../sharing/share-model';
import { SaveSphereNotebookMarks } from '../../sharing/savesphere-notebook-marks';

/**
 * Views (32-SS5, Milestone 1011; PD-246), a lazy workspace of the SaveSphere destination opened from the list's "Views" button: choose a saved view or work in the unsaved scratch query, edit the query with the
 * builder, search the text, and see the result as a table or a list (kinds are registered in `view-kinds.ts` and drawn by `view-renderers.ts`, so Milestone 1012 adds kinds without touching this page). A changed
 * query shows "Unsaved changes" with Save, Save as and Revert. Quiet notes say when a page was evaluated by scan or depends on the clock; an unreachable Hub is a visible "Hub unavailable" state with Retry; a stale
 * reference (a property that no longer exists) is named and can be removed. Reads and writes only through `SaveSphereViewsStore`.
 */
@Component({
  selector: 'app-savesphere-views-page',
  imports: [SaveSphereNotebookMarks, SaveSphereShareButton, NgComponentOutlet, SaveSphereViewList, SaveSphereQueryBuilder, SaveSphereNotice, StatusGlyph],
  templateUrl: './savesphere-views-page.html',
})
export class SaveSphereViewsPage {
  protected readonly store = inject(SaveSphereViewsStore);
  readonly closed = output<void>();

  protected shareTargets(id: string, name: string) {
    return this.shareSubject(id, name).options.map((option) => option.target);
  }

  protected shareSubject(id: string, name: string): ShareSubject {
    return { name, options: [
      { label: 'This view', target: { kind: 'view', id } },
      { label: 'Only its tasks (task list)', target: { kind: 'task-list', source: 'view', id } },
    ] };
  }

  protected readonly builderOpen = signal(true);
  protected readonly saveAsOpen = signal(false);
  protected readonly message = signal<string | null>(null);
  protected readonly needsHub = VIEWS_NEED_HUB;
  protected readonly kinds = selectableKinds();
  protected readonly fallbackText = KIND_FALLBACK_TEXT;

  protected readonly renderer = computed(() => rendererFor(this.store.drawnKind().kind));
  protected readonly title = computed(() => this.store.activeView()?.name ?? 'Unsaved query');
  protected readonly described = computed(() => this.store.issues().map(describeIssue));
  protected readonly refused = computed(() => this.store.refusedIssues().map(describeIssue));
  protected readonly hasStale = computed(() => this.store.staleIssues().length > 0 || this.store.refusedIssues().some((issue) => ['unknown-property', 'invalid-property-id', 'computed-unresolved', 'ungroupable-property', 'unsortable-property', 'invalid-operator'].includes(issue.code)));
  protected readonly kindKnown = computed(() => this.kinds.some((kind) => kind.kind === this.store.kind()));

  constructor() {
    void this.store.open();
    inject(DestroyRef).onDestroy(() => this.store.close());
  }

  protected onText(event: Event): void {
    this.store.patchDraft({ text: (event.target as HTMLInputElement).value });
  }

  protected onKind(event: Event): void {
    this.store.setKind((event.target as HTMLSelectElement).value as ViewKind);
  }

  protected async save(): Promise<void> {
    this.message.set(await this.store.save());
  }

  protected async saveAs(nameBox: HTMLInputElement, kindBox: HTMLSelectElement): Promise<void> {
    const refusal = await this.store.saveAs(nameBox.value, kindBox.value as ViewKind);
    this.message.set(refusal);
    if (refusal === null) {
      this.saveAsOpen.set(false);
      nameBox.value = '';
    }
  }

  protected revert(): void {
    this.message.set(null);
    this.store.revert();
  }
}
