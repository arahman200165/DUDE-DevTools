import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import type { SaveSphereAiLedgerRow } from '@dude-devtools/contracts/hub';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { formatWhen } from '../ai-processing/ai-processing-labels';
import { AiSettingsStore } from './ai-settings.store';
import { TASK_LABELS, formatUsd, ledgerToCsv, monthOptions, outcomeLabel } from './ai-settings-view';

/** Rows per page of the ledger table (the Hub returns the newest first, at most 500). */
export const LEDGER_PAGE = 25;

/**
 * Usage and the ledger (32-SS5, Milestone 1033, PD-252): this month's calls by task and provider (the Hub's `GET /ai/usage`), the disclosure outcomes (a refusal reads as its plain-language reason), a paged ledger table with a month
 * filter (time, task, provider, model, tokens and the estimated cost: the ledger has NO content column, so none can be shown) and a CSV export of the loaded rows built here. Each task's disclosure text is shown too.
 */
@Component({
  selector: 'app-ai-ledger-panel',
  template: `
    <section class="flex flex-col gap-2 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" aria-labelledby="ai-ledger-h" data-testid="ai-ledger">
      <h2 id="ai-ledger-h" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Usage and ledger</h2>
      <p class="text-ui-xs text-text-muted">The ledger records only counts: which task, provider and model, how many tokens, and an estimated cost. It never holds a note, a title, a prompt or an answer.</p>
      @if (usage(); as u) {
        @if (u.groups.length === 0) {
          <p class="text-text-muted" data-testid="ai-usage-empty">No AI calls this month ({{ u.month }}).</p>
        } @else {
          <table class="w-full text-left text-ui-xs" data-testid="ai-usage-table">
            <caption class="sr-only">Calls this month by task and provider</caption>
            <thead><tr class="border-b border-border text-text-muted"><th scope="col" class="py-1 pr-2 font-semibold">Task</th><th scope="col" class="py-1 pr-2 font-semibold">Provider</th><th scope="col" class="py-1 pr-2 text-right font-semibold">Calls</th><th scope="col" class="py-1 pr-2 text-right font-semibold">Tokens in / out</th><th scope="col" class="py-1 text-right font-semibold">Estimated cost</th></tr></thead>
            <tbody>
              @for (g of u.groups; track g.task + g.providerId) {
                <tr class="border-b border-border text-text" data-testid="ai-usage-row"><td class="py-1 pr-2">{{ taskLabel(g.task) }}</td><td class="py-1 pr-2 font-mono">{{ g.providerId }}</td><td class="py-1 pr-2 text-right font-mono">{{ g.calls }}</td><td class="py-1 pr-2 text-right font-mono">{{ g.inputTokens }} / {{ g.outputTokens }}</td><td class="py-1 text-right font-mono">{{ usd(g.costMicroUsd) }}</td></tr>
              }
            </tbody>
          </table>
        }
        @if (u.disclosures && u.disclosures.length > 0) {
          <div data-testid="ai-disclosure-outcomes">
            <h3 class="text-ui-xs font-semibold text-text-muted">Disclosure records this month ({{ disclosureTotal() }})</h3>
            <ul class="flex flex-col gap-0.5 text-ui-xs text-text">
              @for (d of u.disclosures; track d.outcome) { <li data-testid="ai-disclosure-outcome"><span class="font-mono">{{ d.calls }}</span> {{ outcome(d.outcome) }}</li> }
            </ul>
          </div>
        }
      }

      <div class="flex flex-wrap items-end gap-2">
        <label class="flex flex-col gap-0.5 text-ui-xs text-text" for="ai-ledger-month">Month
          <select id="ai-ledger-month" class="rounded-sm border border-border bg-bg px-1 py-0.5 font-mono text-text" data-testid="ai-ledger-month" (change)="pickMonth($event)">
            @for (m of months(); track m) { <option [value]="m" [selected]="m === month()">{{ m }}</option> }
          </select>
        </label>
        <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" [disabled]="rows().length === 0" data-testid="ai-ledger-csv" (click)="exportCsv()">Export CSV</button>
      </div>
      @if (error()) { <p class="text-error" role="alert" data-testid="ai-ledger-error">{{ error() }}</p> }
      @if (rows().length === 0) {
        <p class="text-text-muted" data-testid="ai-ledger-empty">{{ loaded() ? 'No ledger rows for ' + month() + '.' : 'Loading…' }}</p>
      } @else {
        <table class="w-full text-left text-ui-xs" data-testid="ai-ledger-table">
          <caption class="sr-only">Ledger rows for {{ month() }}, newest first</caption>
          <thead><tr class="border-b border-border text-text-muted"><th scope="col" class="py-1 pr-2 font-semibold">Time</th><th scope="col" class="py-1 pr-2 font-semibold">Task</th><th scope="col" class="py-1 pr-2 font-semibold">Provider</th><th scope="col" class="py-1 pr-2 font-semibold">Model</th><th scope="col" class="py-1 pr-2 text-right font-semibold">Tokens in / out</th><th scope="col" class="py-1 text-right font-semibold">Estimated cost</th></tr></thead>
          <tbody>
            @for (r of pageRows(); track r.id) {
              <tr class="border-b border-border text-text" data-testid="ai-ledger-row"><td class="py-1 pr-2">{{ when(r.at) }}</td><td class="py-1 pr-2">{{ taskLabel(r.task) }}</td><td class="py-1 pr-2 font-mono">{{ r.providerId }}</td><td class="py-1 pr-2 font-mono">{{ r.model }}</td><td class="py-1 pr-2 text-right font-mono">{{ r.inputTokens }} / {{ r.outputTokens }}</td><td class="py-1 text-right font-mono">{{ usd(r.costMicroUsd) }}</td></tr>
            }
          </tbody>
        </table>
        <div class="flex items-center gap-2 text-ui-xs text-text">
          <button type="button" class="rounded-sm border border-border px-2 py-0.5 hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" [disabled]="page() === 0" data-testid="ai-ledger-prev" (click)="page.set(page() - 1)">Newer</button>
          <span data-testid="ai-ledger-page">Page {{ page() + 1 }} of {{ pages() }} ({{ rows().length }} rows)</span>
          <button type="button" class="rounded-sm border border-border px-2 py-0.5 hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" [disabled]="page() + 1 >= pages()" data-testid="ai-ledger-next" (click)="page.set(page() + 1)">Older</button>
        </div>
      }

      @if (store.disclosure(); as d) {
        <div class="flex flex-col gap-1" data-testid="ai-ledger-disclosure">
          <h3 class="text-ui-xs font-semibold text-text-muted">What each task sends</h3>
          <dl class="flex flex-col gap-1 text-ui-xs">
            @for (t of d.tasks; track t.task) {
              <div><dt class="font-semibold text-text">{{ taskLabel(t.task) }}</dt><dd class="text-text-muted">Local: {{ t.local }}</dd><dd class="text-text-muted">Cloud: {{ t.cloud }}</dd></div>
            }
          </dl>
        </div>
      }
    </section>
  `,
})
export class AiLedgerPanel {
  private readonly admin = inject(HUB_ADMIN);
  protected readonly store = inject(AiSettingsStore);
  protected readonly usage = this.store.usage;
  protected readonly rows = signal<readonly SaveSphereAiLedgerRow[]>([]);
  protected readonly loaded = signal(false);
  protected readonly error = signal('');
  protected readonly page = signal(0);
  protected readonly selected = signal<string | null>(null);
  protected readonly month = computed(() => this.selected() ?? this.usage()?.month ?? '');
  protected readonly months = computed(() => (this.usage() === null ? [] : monthOptions(this.usage()!.month)));
  protected readonly pages = computed(() => Math.max(1, Math.ceil(this.rows().length / LEDGER_PAGE)));
  protected readonly pageRows = computed(() => this.rows().slice(this.page() * LEDGER_PAGE, (this.page() + 1) * LEDGER_PAGE));
  protected readonly disclosureTotal = computed(() => (this.usage()?.disclosures ?? []).reduce((sum, d) => sum + d.calls, 0));
  protected readonly taskLabel = (task: string): string => (TASK_LABELS as Readonly<Record<string, string>>)[task] ?? task;
  protected readonly usd = formatUsd;
  protected readonly outcome = outcomeLabel;
  protected readonly when = (at: number): string => formatWhen(new Date(at).toISOString());

  constructor() {
    // Load the ledger for the shown month (the current month once usage is known), and again whenever the month or a settings change refreshes the usage.
    effect(() => {
      const month = this.month();
      this.usage();
      if (month !== '') untracked(() => void this.load(month));
    });
  }

  private async load(month: string): Promise<void> {
    if (this.admin.getAiLedger === undefined) { this.loaded.set(true); return; }
    try {
      const result = await this.admin.getAiLedger({ month, limit: 500 });
      this.rows.set(result.rows);
      this.page.set(0);
      this.error.set('');
    } catch {
      this.error.set('The ledger could not be read.');
    }
    this.loaded.set(true);
  }

  protected pickMonth(event: Event): void {
    this.selected.set((event.target as HTMLSelectElement).value);
  }

  protected exportCsv(): void {
    const blob = new Blob([ledgerToCsv(this.rows())], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `savesphere-ai-ledger-${this.month()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
