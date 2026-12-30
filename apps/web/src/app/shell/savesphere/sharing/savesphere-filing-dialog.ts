import { CdkTrapFocus } from '@angular/cdk/a11y';
import { Component, input, output } from '@angular/core';

/** The question asked before something becomes visible through a shared notebook or task list (PD-271). Cancel has the focus. */
@Component({
  selector: 'app-savesphere-filing-dialog',
  imports: [CdkTrapFocus],
  template: `
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-bg/70 p-2" (keydown.escape)="$event.stopPropagation(); answered.emit(false)">
      <section cdkTrapFocus cdkTrapFocusAutoCapture role="alertdialog" aria-modal="true" aria-labelledby="filing-title" aria-describedby="filing-body" data-testid="filing-warning"
        class="flex w-120 max-w-full flex-col gap-2 rounded-sm border border-warning bg-panel p-3 text-left text-text shadow-lg">
        <h2 id="filing-title" class="text-sm font-semibold">Others will see this</h2>
        <div id="filing-body" class="flex flex-col gap-1">
          @for (line of lines(); track $index) {
            <p class="break-words text-ui">{{ line }}</p>
          }
        </div>
        <div class="flex flex-wrap justify-end gap-1">
          <button type="button" cdkFocusInitial class="dude-chip dude-chip-off" data-testid="filing-cancel" (click)="answered.emit(false)">Cancel</button>
          <button type="button" class="dude-chip dude-chip-on" data-testid="filing-continue" (click)="answered.emit(true)">Continue</button>
        </div>
      </section>
    </div>
  `,
})
export class SaveSphereFilingDialog {
  readonly lines = input.required<readonly string[]>();
  readonly answered = output<boolean>();
}
