import { Component, input, output, signal } from '@angular/core';

/** A two-step button for taking access away: the first press only asks. Nothing it guards deletes content. */
@Component({
  selector: 'app-savesphere-share-confirm',
  template: `
    @if (!armed()) {
      <button type="button" class="dude-chip dude-chip-off" [disabled]="disabled()" [attr.aria-label]="describe() || null" data-testid="share-confirm-arm" (click)="armed.set(true)">{{ label() }}</button>
    } @else {
      <span class="flex flex-wrap items-center gap-1" role="group" [attr.aria-label]="question()">
        <span class="text-ui-xs text-text">{{ question() }}</span>
        <button type="button" class="dude-chip dude-chip-on" [disabled]="disabled()" data-testid="share-confirm-yes" (click)="armed.set(false); confirmed.emit()">{{ label() }}</button>
        <button type="button" class="dude-chip dude-chip-off" data-testid="share-confirm-no" (click)="armed.set(false)">Cancel</button>
      </span>
    }
  `,
})
export class SaveSphereShareConfirm {
  readonly label = input.required<string>();
  readonly question = input.required<string>();
  readonly describe = input('');
  readonly disabled = input(false);
  readonly confirmed = output<void>();
  protected readonly armed = signal(false);
}
