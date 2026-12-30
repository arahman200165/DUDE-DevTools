import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

/**
 * PLACEHOLDER (32-SS6, Milestone 1064, second half): the PDF reader replaces this component. The bytes are `guestUrls.view(itemId, attachmentId)`; the annotation layer is
 * `GuestApi.document(itemId, annotationDocId)`, with `annotationDocId` from `GuestApi.attachments(itemId)` (null: none).
 */
@Component({
  selector: 'guest-pdf-page',
  imports: [RouterLink],
  template: `
    <nav aria-label="Back" class="text-xs"><a class="text-accent" [routerLink]="['/shared/items', itemId()]">← Back to the item</a></nav>
    <h1 class="mt-2 text-lg font-semibold">PDF</h1>
    <p class="mt-2 text-sm text-text-muted">PDF files cannot be opened here yet.</p>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestPdfPage {
  readonly itemId = input.required<string>();
  readonly attachmentId = input.required<string>();
}
