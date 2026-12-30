import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

/** PLACEHOLDER (32-SS6, Milestone 1064, second half): the canvas reader replaces this component. Its state is `GuestApi.document(itemId)`, kind `canvas`. */
@Component({
  selector: 'guest-canvas-page',
  imports: [RouterLink],
  template: `
    <nav aria-label="Back" class="text-xs"><a class="text-accent" [routerLink]="['/shared/items', itemId()]">← Back to the item</a></nav>
    <h1 class="mt-2 text-lg font-semibold">Canvas</h1>
    <p class="mt-2 text-sm text-text-muted">Canvases cannot be opened here yet.</p>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestCanvasPage {
  readonly itemId = input.required<string>();
}
