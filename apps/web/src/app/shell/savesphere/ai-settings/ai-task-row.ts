import { Component, computed, inject, input } from '@angular/core';
import type { SaveSphereAiTask } from '@dude-devtools/contracts/hub';
import { AiSettingsStore } from './ai-settings.store';
import { STATUS_LABELS, TASK_LABELS, canEnableTask, disclosureTextFor, eligibleProviders, hasProcessor, taskStatus } from './ai-settings-view';

/**
 * One task of the AI table (32-SS5, Milestone 1033): its status, the provider and model it uses (a provider that cannot serve the task is listed but disabled, with the reason), the enable switch and, for a cloud
 * provider, what is sent and where with the acknowledgement that must be ticked BEFORE the enabling call is made. The disclosure stays visible afterwards. A task with no processor yet is shown as "Coming in a later
 * release" and has no controls. State is never conveyed by colour alone: the status is always a word.
 */
@Component({
  selector: 'tbody[app-ai-task-row]',
  template: `
    @if (s(); as settings) {
      <tr class="align-top border-b border-border" [attr.data-testid]="'ai-task-' + task()" [attr.data-status]="status()">
        <th scope="row" class="py-1.5 pr-2 text-left font-semibold text-text">{{ label() }}</th>
        <td class="py-1.5 pr-2 text-text" [attr.data-testid]="'ai-task-status-' + task()">{{ statusLabel() }}</td>
        @if (later()) {
          <td class="py-1.5 pr-2 text-text-muted" colspan="3">Not available yet. Nothing runs and nothing is sent.</td>
        } @else {
          <td class="py-1.5 pr-2">
            <label class="sr-only" [for]="'ai-provider-' + task()">Provider for {{ label() }}</label>
            <select [id]="'ai-provider-' + task()" class="rounded-sm border border-border bg-bg px-1 py-0.5 text-text" [attr.data-testid]="'ai-provider-select-' + task()" [disabled]="store.busy()"
              [value]="entry()?.providerId ?? ''" (change)="onProvider($event)">
              <option value="">{{ localEngine() ? 'None (runs on this Hub)' : 'None' }}</option>
              @for (o of options(); track o.provider.id) {
                <option [value]="o.provider.id" [disabled]="!o.eligibility.eligible" [selected]="o.provider.id === entry()?.providerId">{{ o.provider.label }} ({{ o.provider.egress === 'cloud' ? 'cloud' : 'local' }}){{ o.eligibility.eligible ? '' : ' - unavailable' }}</option>
              }
            </select>
            @for (o of options(); track o.provider.id) {
              @if (!o.eligibility.eligible) { <p class="text-ui-xs text-text-muted" [attr.data-testid]="'ai-provider-why-' + task() + '-' + o.provider.id">{{ o.eligibility.reason }}</p> }
            }
          </td>
          <td class="py-1.5 pr-2">
            @if (models().length > 0) {
              <label class="sr-only" [for]="'ai-model-' + task()">Model for {{ label() }}</label>
              <select [id]="'ai-model-' + task()" class="rounded-sm border border-border bg-bg px-1 py-0.5 font-mono text-text" [attr.data-testid]="'ai-model-select-' + task()" [disabled]="store.busy()"
                (change)="onModel($event)">
                <option value="" [selected]="entry()?.model === undefined">Default</option>
                @for (m of models(); track m) { <option [value]="m" [selected]="m === entry()?.model">{{ m }}</option> }
              </select>
            } @else {
              <span class="text-text-muted">{{ provider() === undefined ? '' : 'No models' }}</span>
            }
          </td>
          <td class="py-1.5">
            <button type="button" role="switch" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
              [attr.aria-checked]="entry()?.enabled === true" [attr.aria-label]="label() + (entry()?.enabled ? ' is on. Turn off' : ' is off. Turn on')" [attr.data-testid]="'ai-enable-' + task()"
              [disabled]="store.busy() || (entry()?.enabled !== true && !decision().ok)" (click)="toggle()">{{ entry()?.enabled ? 'On' : 'Off' }}</button>
          </td>
        }
      </tr>
      @if (!later()) {
        <tr [attr.data-testid]="'ai-task-detail-' + task()">
          <td colspan="5" class="pb-2">
            @if (entry()?.enabled !== true && !decision().ok && decision().reason !== '' && !decision().needsAck) {
              <p class="text-ui-xs text-text-muted" [attr.data-testid]="'ai-enable-why-' + task()">{{ decision().reason }}</p>
            }
            @if (text() !== '') {
              <div class="rounded-sm border border-border bg-panel px-2 py-1" [attr.data-testid]="'ai-disclosure-' + task()">
                <p class="text-ui-xs font-semibold text-text">{{ cloud() ? 'What is sent, and where' : 'What happens' }}{{ cloud() ? ' (' + (provider()?.label ?? '') + ', ' + destination() + ')' : '' }}</p>
                <p class="text-ui-xs text-text-muted">{{ text() }}</p>
                @if (cloud() && entry()?.enabled !== true) {
                  <label class="mt-1 flex items-start gap-1 text-ui-xs text-text">
                    <input type="checkbox" [checked]="acknowledged()" [attr.data-testid]="'ai-ack-' + task()" (change)="onAck($event)" />
                    <span>I have read this. {{ label() }} may send this to {{ provider()?.label }} ({{ destination() }}).</span>
                  </label>
                }
              </div>
            }
          </td>
        </tr>
      }
    }
  `,
})
export class AiTaskRow {
  protected readonly store = inject(AiSettingsStore);
  readonly task = input.required<SaveSphereAiTask>();

  protected readonly s = this.store.settings;
  protected readonly label = computed(() => TASK_LABELS[this.task()]);
  protected readonly entry = computed(() => this.s()?.tasks[this.task()]);
  protected readonly later = computed(() => !hasProcessor(this.task(), this.store.processing()));
  protected readonly status = computed(() => (this.s() === null ? 'disabled' : taskStatus(this.task(), this.s()!, this.store.processing())));
  protected readonly statusLabel = computed(() => STATUS_LABELS[this.status()]);
  protected readonly localEngine = computed(() => this.task() === 'embeddings' || this.task() === 'transcription');
  protected readonly provider = computed(() => this.store.providers().find((p) => p.id === this.entry()?.providerId));
  protected readonly options = computed(() => eligibleProviders(this.task(), this.store.providers()));
  protected readonly models = computed(() => this.provider()?.models ?? []);
  protected readonly cloud = computed(() => this.provider()?.egress === 'cloud');
  protected readonly destination = computed(() => (this.provider()?.kind === 'anthropic' ? 'api.anthropic.com' : (this.provider()?.baseUrl ?? '')));
  protected readonly decision = computed(() => canEnableTask(this.task(), this.s()!, this.store.processing(), this.store.acked()));
  protected readonly acknowledged = computed(() => {
    const id = this.provider()?.id;
    return id !== undefined && this.store.acked().has(`${this.task()}|${id}`);
  });
  protected readonly text = computed(() => disclosureTextFor(this.store.disclosure()?.tasks.find((d) => d.task === this.task()), this.provider()));

  protected toggle(): void {
    void this.store.setTaskEnabled(this.task(), this.entry()?.enabled !== true, this.label());
  }

  protected onProvider(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    void this.store.changeProvider(this.task(), value === '' ? null : value, this.label());
  }

  protected onModel(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    void this.store.changeModel(this.task(), value === '' ? null : value, this.label());
  }

  protected onAck(event: Event): void {
    const id = this.provider()?.id;
    if (id !== undefined) this.store.acknowledge(this.task(), id, (event.target as HTMLInputElement).checked);
  }
}
