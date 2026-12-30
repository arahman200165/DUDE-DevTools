import { Component, input } from '@angular/core';
import type { MarkChip } from './share-marks-model';

/** The share marks of one thing, as text chips (never colour alone). Draws nothing when there are none. */
@Component({
  selector: 'app-savesphere-mark-chips',
  host: { class: 'contents' },
  template: `
    @for (chip of chips(); track chip.id) {
      <span class="shrink-0 rounded-sm border border-border px-1 text-ui-xs font-normal text-text" [attr.title]="chip.hint" [attr.data-mark]="chip.id">{{ chip.label }}<span class="sr-only">. {{ chip.hint }}</span></span>
    }
  `,
})
export class SaveSphereMarkChips {
  readonly chips = input.required<readonly MarkChip[]>();
}
