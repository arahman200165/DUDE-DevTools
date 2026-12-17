import { Component, computed, effect, inject, signal } from '@angular/core';
import { AiSettingsStore } from './ai-settings.store';
import { microUsdToField, parseDollars, spendMeter } from './ai-settings-view';

/**
 * The monthly spend cap (32-SS5, Milestone 1033, PD-252, PD-264): dollars in the field, stored as an integer number of micro-USD (parsed from the text, never through floating point). The default is $0 and it is stated plainly:
 * cloud calls are impossible at 0. Changing it needs step-up (the Hub adapter asks). Shows the month's spend against the cap as a meter AND a sentence, and says what a reached cap means.
 */
@Component({
  selector: 'app-ai-cap-panel',
  template: `
    <section class="flex flex-col gap-2 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" aria-labelledby="ai-cap-h" data-testid="ai-cap">
      <h2 id="ai-cap-h" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Monthly spend cap</h2>
      <p class="text-text-muted" data-testid="ai-cap-default">The cap starts at $0.00. Cloud calls are impossible at 0: nothing is sent to a cloud provider until you set a cap above zero. Local providers have no cost and no cap.</p>
      @if (store.settings(); as s) {
        <form class="flex flex-wrap items-end gap-2" (submit)="$event.preventDefault(); save()">
          <label class="flex flex-col gap-0.5 text-ui-xs text-text" for="ai-cap-input">Cap per month (US dollars)
            <input id="ai-cap-input" type="text" inputmode="decimal" autocomplete="off" class="w-32 rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text" [value]="text()" (input)="text.set($any($event.target).value)"
              aria-describedby="ai-cap-help" data-testid="ai-cap-input" />
          </label>
          <button type="submit" class="rounded-sm border border-border px-3 py-1 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" [disabled]="store.busy() || !changed()" data-testid="ai-cap-save">Save cap</button>
          <span id="ai-cap-help" class="text-ui-xs text-text-muted">Up to $1,000,000, at most six decimals. Saving asks for your password.</span>
        </form>
        @if (problem()) { <p class="text-error" role="alert" data-testid="ai-cap-problem">{{ problem() }}</p> }
        @if (meter(); as m) {
          <div class="flex flex-col gap-1" data-testid="ai-cap-usage">
            <div role="meter" class="h-2 w-64 overflow-hidden rounded-sm border border-border bg-bg" aria-label="Spend this month against the cap" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="m.percent" [attr.aria-valuetext]="m.text" data-testid="ai-cap-meter">
              <span class="block h-full bg-accent" [style.width.%]="m.percent"></span>
            </div>
            <p class="text-text" data-testid="ai-cap-usage-text">{{ m.text }}</p>
            @if (m.state === 'exceeded') { <p class="text-text" role="status" data-testid="ai-cap-exceeded">Calls that would go over the cap are refused (not retried) until the month changes or you raise the cap. Nothing is lost.</p> }
          </div>
        }
        @if (s.monthlyCapMicroUsd === 0) { <p class="text-text" data-testid="ai-cap-zero">The cap is $0.00. Cloud calls are impossible.</p> }
      }
    </section>
  `,
})
export class AiCapPanel {
  protected readonly store = inject(AiSettingsStore);
  protected readonly text = signal('0');
  protected readonly problem = signal('');
  private loadedCap = -1;

  protected readonly meter = computed(() => {
    const usage = this.store.usage();
    const s = this.store.settings();
    return usage === null || s === null ? null : spendMeter(usage.spentMicroUsd, s.monthlyCapMicroUsd);
  });
  protected readonly changed = computed(() => {
    const parsed = parseDollars(this.text());
    return !parsed.ok || parsed.microUsd !== this.store.settings()?.monthlyCapMicroUsd;
  });

  constructor() {
    // Follow the saved cap (the first load and every save), without overwriting what the owner is typing otherwise.
    effect(() => {
      const cap = this.store.settings()?.monthlyCapMicroUsd;
      if (cap !== undefined && cap !== this.loadedCap) {
        this.loadedCap = cap;
        this.text.set(microUsdToField(cap));
      }
    });
  }

  protected async save(): Promise<void> {
    const parsed = parseDollars(this.text());
    if (!parsed.ok) { this.problem.set(parsed.reason); return; }
    this.problem.set('');
    await this.store.setCap(parsed.microUsd);
  }
}
