import { Component, inject } from '@angular/core';
import { AiSettingsStore } from './ai-settings.store';
import { AiTaskRow } from './ai-task-row';
import { TASK_ORDER } from './ai-settings-view';

/**
 * The overview of the AI settings (32-SS5, Milestone 1033, PD-252, PD-264): the plain promise that nothing is sent by default, the global Pause and Resume, the Hub's warnings (for example a cloud task enabled while the
 * monthly cap is 0) and the table of every task with its status, provider, model and switch.
 */
@Component({
  selector: 'app-ai-overview-panel',
  imports: [AiTaskRow],
  template: `
    <section class="flex flex-col gap-2 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" aria-labelledby="ai-overview-h" data-testid="ai-overview">
      <h2 id="ai-overview-h" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Tasks</h2>
      <p class="text-text" data-testid="ai-banner">SaveSphere works with no provider. Nothing is sent anywhere by default.</p>
      @if (store.settings(); as s) {
        <div class="flex flex-wrap items-center gap-3">
          <button type="button" class="rounded-sm border border-border px-3 py-1 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
            data-testid="ai-pause" [disabled]="store.busy()" (click)="store.setPaused(!s.paused)">{{ s.paused ? 'Resume AI' : 'Pause AI' }}</button>
          <span class="text-text" data-testid="ai-pause-state">{{ s.paused ? 'Paused: no task runs and no provider is called.' : 'Running.' }}</span>
        </div>
        @if (s.warnings.length > 0) {
          <ul class="flex flex-col gap-0.5 rounded-sm border border-warning px-2 py-1 text-ui-xs text-text" aria-label="Warnings" data-testid="ai-warnings">
            @for (w of s.warnings; track w) { <li>Warning: {{ w }}</li> }
          </ul>
        }
        <table class="w-full text-left text-ui" data-testid="ai-task-table">
          <caption class="sr-only">AI tasks, their status, provider, model and switch</caption>
          <thead>
            <tr class="border-b border-border text-ui-xs text-text-muted">
              <th scope="col" class="py-1 pr-2 font-semibold">Task</th><th scope="col" class="py-1 pr-2 font-semibold">Status</th><th scope="col" class="py-1 pr-2 font-semibold">Provider</th>
              <th scope="col" class="py-1 pr-2 font-semibold">Model</th><th scope="col" class="py-1 font-semibold">Switch</th>
            </tr>
          </thead>
          @for (task of order; track task) { <tbody app-ai-task-row [task]="task"></tbody> }
        </table>
      } @else if (!store.error()) {
        <p class="text-text-muted" role="status">Loading…</p>
      }
    </section>
  `,
})
export class AiOverviewPanel {
  protected readonly store = inject(AiSettingsStore);
  protected readonly order = TASK_ORDER;
}
