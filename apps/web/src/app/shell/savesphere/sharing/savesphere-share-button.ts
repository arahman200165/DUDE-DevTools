import { Component, inject, input, signal } from '@angular/core';
import { SaveSphereShareDialog } from './savesphere-share-dialog';
import type { ShareSubject } from './share-model';
import { SAVESPHERE_SHARING } from './sharing.token';

/** The "Share" action (PD-279). Draws nothing where sharing cannot be managed; the caller must not offer it for a type that is never shareable. The dialog is its own lazy chunk. */
@Component({
  selector: 'app-savesphere-share-button',
  imports: [SaveSphereShareDialog],
  template: `
    @if (available) {
      <button type="button" class="dude-chip dude-chip-off" aria-haspopup="dialog" data-testid="share-open" (click)="open.set(true)">Share</button>
      @defer (when open()) {
        @if (open()) {
          <app-savesphere-share-dialog [subject]="subject()" (closed)="open.set(false)" />
        }
      }
    }
  `,
})
export class SaveSphereShareButton {
  readonly subject = input.required<ShareSubject>();
  protected readonly available = inject(SAVESPHERE_SHARING) !== null;
  protected readonly open = signal(false);
}
