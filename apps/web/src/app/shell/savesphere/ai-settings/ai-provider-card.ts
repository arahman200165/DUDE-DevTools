import { Component, computed, inject, input, signal } from '@angular/core';
import type { SaveSphereAiProvider } from '@dude-devtools/contracts/hub';
import { AiProviderKey } from './ai-provider-key';
import { AiSettingsStore } from './ai-settings.store';
import { microUsdToField, parsePrice } from './ai-settings-view';

interface ModelRow {
  id: string;
  input: string;
  output: string;
}

/**
 * One configured provider (32-SS5, Milestone 1033, PD-253): its kind, whether it is local or cloud (a badge AND a word), where it sends (the fixed `api.anthropic.com` for Anthropic, the base URL and any confirmed host
 * for a local one), its models with, for a cloud provider, the price estimate per million tokens in dollars ("an estimate, edit it to match your plan"; used for the spend cap and the ledger), the key and Remove.
 */
@Component({
  selector: 'app-ai-provider-card',
  imports: [AiProviderKey],
  template: `
    <li class="flex flex-col gap-1.5 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" [attr.data-testid]="'ai-provider-' + provider().id">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="font-semibold text-text">{{ provider().label }}</h3>
        <span class="rounded-sm border border-border px-1.5 text-ui-xs text-text" [attr.data-testid]="'ai-provider-egress-' + provider().id">{{ provider().egress === 'cloud' ? 'Cloud' : 'Local' }}</span>
        <span class="text-ui-xs text-text-muted">{{ provider().kind === 'anthropic' ? 'Anthropic' : 'Local OpenAI-compatible' }}</span>
        @if (!provider().adapterReady) { <span class="text-ui-xs text-text-muted">No adapter in this Hub build</span> }
      </div>
      <p class="font-mono text-ui-xs text-text-muted" [attr.data-testid]="'ai-provider-destination-' + provider().id">Sends to: {{ destination() }}@if (provider().confirmedHost) { (confirmed host {{ provider().confirmedHost }}) }</p>

      <fieldset class="flex flex-col gap-1" [disabled]="store.busy()">
        <legend class="text-ui-xs font-semibold text-text-muted">Models{{ cloud() ? ' and price estimates' : '' }}</legend>
        @if (cloud()) { <p class="text-ui-xs text-text-muted" [attr.data-testid]="'ai-price-note-' + provider().id">Prices are an estimate in dollars per million tokens. Edit them to match your plan: the spend cap and the ledger use them, and a model with no price cannot run.</p> }
        <table class="w-full text-left text-ui-xs">
          <caption class="sr-only">Models of {{ provider().label }}</caption>
          <thead><tr class="text-text-muted"><th scope="col" class="pr-2 font-semibold">Model</th>@if (cloud()) { <th scope="col" class="pr-2 font-semibold">Input $/M tokens (estimate)</th><th scope="col" class="pr-2 font-semibold">Output $/M tokens (estimate)</th> }<th scope="col" class="font-semibold"><span class="sr-only">Remove</span></th></tr></thead>
          <tbody>
            @for (row of shown(); track $index; let i = $index) {
              <tr [attr.data-testid]="'ai-model-row-' + provider().id">
                <td class="pr-2 py-0.5 font-mono text-text">{{ row.id }}</td>
                @if (cloud()) {
                  <td class="pr-2 py-0.5"><input type="text" inputmode="decimal" class="w-24 rounded-sm border border-border bg-bg px-1 py-0.5 font-mono text-text" [attr.aria-label]="'Input price in dollars per million tokens for ' + row.id" [value]="row.input" (input)="edit(i, 'input', $event)" [attr.data-testid]="'ai-price-in-' + row.id" /></td>
                  <td class="pr-2 py-0.5"><input type="text" inputmode="decimal" class="w-24 rounded-sm border border-border bg-bg px-1 py-0.5 font-mono text-text" [attr.aria-label]="'Output price in dollars per million tokens for ' + row.id" [value]="row.output" (input)="edit(i, 'output', $event)" [attr.data-testid]="'ai-price-out-' + row.id" /></td>
                }
                <td class="py-0.5"><button type="button" class="rounded-sm border border-border px-1.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" [attr.aria-label]="'Remove model ' + row.id" (click)="removeRow(i)">Remove</button></td>
              </tr>
            }
          </tbody>
        </table>
        <div class="flex flex-wrap items-end gap-2">
          <label class="flex flex-col gap-0.5 text-ui-xs text-text" [for]="'ai-new-model-' + provider().id">Add a model id
            <input [id]="'ai-new-model-' + provider().id" type="text" autocomplete="off" maxlength="128" class="w-56 rounded-sm border border-border bg-bg px-1 py-0.5 font-mono text-text" [value]="newModel()" (input)="newModel.set($any($event.target).value)" (keydown.enter)="addRow()" [attr.data-testid]="'ai-new-model-' + provider().id" />
          </label>
          <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" (click)="addRow()">Add model</button>
          <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" [disabled]="!dirty()" [attr.data-testid]="'ai-models-save-' + provider().id" (click)="saveModels()">Save models</button>
          @if (dirty()) { <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" (click)="discard()">Discard changes</button> }
        </div>
        @if (problem()) { <p class="text-error" role="alert" [attr.data-testid]="'ai-models-problem-' + provider().id">{{ problem() }}</p> }
      </fieldset>

      <app-ai-provider-key [provider]="provider()" />

      <div>
        @if (removing()) {
          <div role="alertdialog" [attr.aria-label]="'Confirm removing ' + provider().label" class="flex flex-wrap items-center gap-2 rounded-sm border border-warning p-1.5" [attr.data-testid]="'ai-remove-confirm-' + provider().id">
            <span class="text-text">Remove {{ provider().label }}, delete its key and turn off every task that uses it?</span>
            <button type="button" class="rounded-sm border border-warning px-2 py-0.5 font-semibold text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" [disabled]="store.busy()" [attr.data-testid]="'ai-remove-apply-' + provider().id" (click)="remove()">Remove {{ provider().label }}</button>
            <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" (click)="removing.set(false)">Keep it</button>
          </div>
        } @else {
          <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" [attr.data-testid]="'ai-remove-start-' + provider().id" (click)="removing.set(true)">Remove provider…</button>
        }
      </div>
    </li>
  `,
})
export class AiProviderCard {
  protected readonly store = inject(AiSettingsStore);
  readonly provider = input.required<SaveSphereAiProvider>();

  protected readonly cloud = computed(() => this.provider().egress === 'cloud');
  protected readonly destination = computed(() => (this.provider().kind === 'anthropic' ? 'api.anthropic.com' : (this.provider().baseUrl ?? '')));
  protected readonly removing = signal(false);
  protected readonly newModel = signal('');
  protected readonly problem = signal('');
  private readonly draft = signal<ModelRow[] | null>(null);

  private readonly saved = computed<ModelRow[]>(() => this.provider().models.map((id) => {
    const price = this.provider().prices?.[id];
    return { id, input: price === undefined ? '' : microUsdToField(price.inputMicroUsdPerMTok), output: price === undefined ? '' : microUsdToField(price.outputMicroUsdPerMTok) };
  }));
  protected readonly shown = computed(() => this.draft() ?? this.saved());
  protected readonly dirty = computed(() => this.draft() !== null);

  private change(rows: ModelRow[]): void {
    this.draft.set(rows);
    this.problem.set('');
  }

  protected edit(index: number, field: 'input' | 'output', event: Event): void {
    this.change(this.shown().map((row, i) => (i === index ? { ...row, [field]: (event.target as HTMLInputElement).value } : row)));
  }

  protected removeRow(index: number): void {
    if (this.shown().length <= 1) { this.problem.set('A provider needs at least one model.'); return; }
    this.change(this.shown().filter((_, i) => i !== index));
  }

  protected addRow(): void {
    const id = this.newModel().trim();
    if (id === '') return;
    if (id.length > 128) { this.problem.set('A model id is at most 128 characters.'); return; }
    if (this.shown().some((row) => row.id === id)) { this.problem.set('That model is already listed.'); return; }
    this.change([...this.shown(), { id, input: '', output: '' }]);
    this.newModel.set('');
  }

  protected discard(): void {
    this.draft.set(null);
    this.problem.set('');
  }

  protected async saveModels(): Promise<void> {
    const rows = this.shown();
    const prices: Record<string, { inputMicroUsdPerMTok: number; outputMicroUsdPerMTok: number }> = {};
    if (this.cloud()) {
      for (const row of rows) {
        if (row.input.trim() === '' && row.output.trim() === '') continue;
        const input = parsePrice(row.input);
        const output = parsePrice(row.output);
        if (!input.ok || !output.ok) { this.problem.set(`The price of ${row.id} is not valid: ${!input.ok ? input.reason : !output.ok ? output.reason : ''} Fill in both prices or leave both empty.`); return; }
        prices[row.id] = { inputMicroUsdPerMTok: input.microUsd, outputMicroUsdPerMTok: output.microUsd };
      }
    }
    const ok = await this.store.setModels(this.provider(), rows.map((r) => r.id), this.cloud() ? prices : undefined);
    if (ok) this.draft.set(null);
  }

  protected async remove(): Promise<void> {
    await this.store.removeProvider(this.provider());
    this.removing.set(false);
  }
}
