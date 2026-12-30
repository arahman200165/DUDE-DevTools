import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { SaveSphereMarkChips } from './savesphere-mark-chips';
import { SaveSphereShareConfirm } from './savesphere-share-confirm';
import { itemChips } from './share-marks-model';
import { SharingMarksStore } from './sharing-marks.store';
import { SAVESPHERE_SHARING } from './sharing.token';

/** An item's share marks, and with `treatable` the audited "Treat as mine" for its guest writing (PD-280). Draws nothing where sharing cannot be managed. */
@Component({
  selector: 'app-savesphere-share-marks',
  imports: [SaveSphereMarkChips, SaveSphereShareConfirm],
  host: { class: 'contents' },
  template: `
    <app-savesphere-mark-chips [chips]="chips()" />
    @if (treatable() && mark()?.guestWritten) {
      <app-savesphere-share-confirm label="Treat as mine" question="Treat everything a guest wrote in this item as yours? AI features then read it as your own." [disabled]="busy()" (confirmed)="treatAsMine()" />
    }
    @if (error(); as message) {
      <span class="text-ui-xs text-error" role="alert">{{ message }}</span>
    }
  `,
})
export class SaveSphereShareMarks {
  readonly itemId = input.required<string>();
  /** Changes when the item does, so its marks are read again. */
  readonly version = input<string | number>('');
  readonly treatable = input(false);

  private readonly store = inject(SharingMarksStore);
  private readonly gateway = inject(SAVESPHERE_SHARING);
  protected readonly mark = computed(() => this.store.items().get(this.itemId()));
  protected readonly chips = computed(() => itemChips(this.mark()));
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    let seen: string | null = null;
    effect(() => {
      const id = this.itemId();
      const key = `${id}:${this.version()}`;
      untracked(() => {
        this.store.request(id, seen !== null && seen !== key);
        seen = key;
      });
    });
  }

  protected async treatAsMine(): Promise<void> {
    if (this.gateway === null || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.gateway.treatAsMine({ kind: 'item', itemId: this.itemId() });
      this.store.refresh();
    } catch (error) {
      this.error.set(error instanceof SaveSphereError ? error.message : 'That did not work. Try again.');
    } finally {
      this.busy.set(false);
    }
  }
}
