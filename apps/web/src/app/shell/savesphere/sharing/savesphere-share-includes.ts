import { Component, input, output } from '@angular/core';
import type { SaveSphereShareCandidatesResponse } from '@dude-devtools/contracts/hub';
import { VIA_LABELS, type Candidate } from './share-model';

/** The linked items one step away that the owner ticks to include (PD-273), and the typed links that name no item. */
@Component({
  selector: 'app-savesphere-share-includes',
  template: `
    <fieldset class="flex flex-col gap-1">
      <legend class="text-ui-sm font-semibold text-text">Linked items to include</legend>
      <p class="text-ui-xs text-text-muted">Anything linked that you do not tick shows as “Private item”, with no title or preview. Links added later do the same until included.</p>
      @if (rows().length > 0) {
        <ul class="max-h-40 overflow-y-auto rounded-sm border border-border p-1">
          @for (row of rows(); track row.itemId) {
            <li>
              <label class="flex items-start gap-2 text-ui-sm text-text">
                <input type="checkbox" class="mt-0.5" data-testid="share-include" [checked]="included().includes(row.itemId)" (change)="toggled.emit({ itemId: row.itemId, on: $any($event.target).checked })" />
                <span class="min-w-0 break-words">{{ row.title || 'Untitled' }} @if (row.via.length > 0) { <span class="text-ui-xs text-text-muted">({{ via(row) }})</span> }</span>
              </label>
            </li>
          }
        </ul>
      } @else if (list()) {
        <p class="text-ui-xs text-text-muted">Nothing else is linked from here.</p>
      }
      @if (list(); as result) {
        @if (result.truncated) {
          <p class="text-ui-xs text-text-muted">The list is cut short: not every linked item is shown.</p>
        }
        @if (result.unresolved.length > 0) {
          <details class="text-ui-xs text-text-muted" data-testid="share-unresolved">
            <summary>{{ result.unresolved.length }} typed {{ result.unresolved.length === 1 ? 'link names' : 'links name' }} no item and stay as typed</summary>
            <ul class="mt-1 list-disc pl-4">
              @for (link of result.unresolved; track $index) {
                <li class="break-words">“{{ link.text }}” in {{ link.fromTitle || 'Untitled' }}</li>
              }
            </ul>
          </details>
        }
      }
    </fieldset>
  `,
})
export class SaveSphereShareIncludes {
  readonly rows = input.required<readonly Candidate[]>();
  readonly list = input.required<SaveSphereShareCandidatesResponse | null>();
  readonly included = input.required<readonly string[]>();
  readonly toggled = output<{ itemId: string; on: boolean }>();

  protected via(row: Candidate): string {
    return row.via.map((v) => VIA_LABELS[v]).join(', ');
  }
}
