import { Component, computed, inject, input } from '@angular/core';
import type { SaveSphereShareTarget } from '@dude-devtools/contracts/hub';
import { SaveSphereMarkChips } from './savesphere-mark-chips';
import { notebookChips, targetChips } from './share-marks-model';
import { SharingMarksStore } from './sharing-marks.store';

/** The share marks of a notebook (inherited ones included), or of a view or saved search given as `targets`. */
@Component({
  selector: 'app-savesphere-notebook-marks',
  imports: [SaveSphereMarkChips],
  host: { class: 'contents' },
  template: `<app-savesphere-mark-chips [chips]="chips()" />`,
})
export class SaveSphereNotebookMarks {
  readonly notebookId = input<string | null>(null);
  readonly targets = input<readonly SaveSphereShareTarget[]>([]);
  private readonly store = inject(SharingMarksStore);
  protected readonly chips = computed(() => {
    const overview = this.store.overview();
    const notebookId = this.notebookId();
    return notebookId === null ? targetChips(overview, this.targets()) : notebookChips(overview, notebookId);
  });

  constructor() {
    this.store.requestOverview();
  }
}
