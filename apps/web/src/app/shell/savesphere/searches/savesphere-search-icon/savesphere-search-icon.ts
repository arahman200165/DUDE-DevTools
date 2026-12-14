import { Component, input } from '@angular/core';

/**
 * The icon of a saved search (a magnifier) or a smart collection (a magnifier inside a collection frame), drawn in `currentColor` and always `aria-hidden`: the label beside it ("Smart") is the accessible
 * name, so the kind is never carried by the icon or its colour alone.
 */
@Component({
  selector: 'app-savesphere-search-icon',
  host: { class: 'inline-flex shrink-0' },
  template: `
    <svg class="size-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" [attr.data-search-icon]="smart() ? 'smart' : 'saved'">
      @if (smart()) {
        <path d="M1.5 4.5v8.5h13V5.5h-6l-1.5-2h-5.5z" />
        <circle cx="7.5" cy="9" r="2" />
        <path d="M9 10.5l2 2" />
      } @else {
        <circle cx="6.5" cy="6.5" r="4.25" />
        <path d="M9.75 9.75l4.25 4.25" />
      }
    </svg>
  `,
})
export class SaveSphereSearchIcon {
  readonly smart = input(false);
}
