import { Component, computed, input } from '@angular/core';
import { typeIconOf } from '../type-model';

/**
 * The icon of an item type, drawn in `currentColor` (a theme token through the parent's text color) and always `aria-hidden`: the type's name beside it is the accessible name. The first four are the
 * icons the item row already draws (note, file, bookmark, canvas); the five built-in kinds add task, journal, flashcard, person and event. An unknown name draws as a note.
 */
@Component({
  selector: 'app-savesphere-type-icon',
  host: { class: 'inline-flex shrink-0' },
  template: `
    <svg class="size-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" [attr.data-type-icon]="name()">
      @switch (name()) {
        @case ('canvas') {
          <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
          <path d="M4 10.5l2.5-3 2 2 1.5-1.5 2 2.5" />
        }
        @case ('file') {
          <path d="M3.5 1.5h6l3 3v10h-9z" />
          <path d="M9.5 1.5v3h3" />
        }
        @case ('bookmark') {
          <path d="M4 1.5h8v13l-4-3-4 3z" />
        }
        @case ('task') {
          <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
          <path d="M5.5 8.25l1.75 1.75 3.25-3.5" />
        }
        @case ('journal') {
          <path d="M3.5 1.5h9v13h-9z" />
          <path d="M6 1.5v13M8.5 5h2.5M8.5 8h2.5" />
        }
        @case ('flashcard') {
          <rect x="1.5" y="4.5" width="10" height="8" rx="1.5" />
          <path d="M4.5 2.5h9a1 1 0 011 1v7" />
        }
        @case ('person') {
          <circle cx="8" cy="5.5" r="2.5" />
          <path d="M3 14c.5-3 2.5-4.5 5-4.5s4.5 1.5 5 4.5" />
        }
        @case ('event') {
          <rect x="2" y="3" width="12" height="11" rx="1.5" />
          <path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" />
        }
        @default {
          <path d="M3.5 1.5h9v13h-9z" />
          <path d="M5.5 5h5M5.5 8h5M5.5 11h3" />
        }
      }
    </svg>
  `,
})
export class SaveSphereTypeIcon {
  readonly icon = input.required<string>();
  protected readonly name = computed(() => typeIconOf(this.icon()));
}
