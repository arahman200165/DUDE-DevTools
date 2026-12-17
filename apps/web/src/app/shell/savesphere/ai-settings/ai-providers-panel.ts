import { Component, computed, inject, signal } from '@angular/core';
import { AiEndpointConfirm } from './ai-endpoint-confirm';
import { AiProviderCard } from './ai-provider-card';
import { AiSettingsStore } from './ai-settings.store';
import { providerIdFromLabel, reduceEndpointFlow } from './ai-settings-view';
import type { EndpointFlow } from './ai-settings-view';

type AddRequest = Parameters<AiSettingsStore['addProvider']>[0];

/** The models a new Anthropic provider starts with: the Hub's shipped catalog (its default is the first). The owner edits them and their price estimates afterwards. */
export const ANTHROPIC_STARTER_MODELS: readonly string[] = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'];

/**
 * The providers (32-SS5, Milestone 1033, PD-253): the configured list, Add local provider (base URL, optional name and the model ids; a base URL outside the private range is the two-step confirmation of
 * `reduceEndpointFlow`: the first request answers a preview naming the host and port, the confirm panel sends the second with the single-use token, Cancel discards it) and Add Anthropic (a fixed destination
 * `api.anthropic.com`, no URL field). Every add needs step-up, which the Hub adapter asks for.
 */
@Component({
  selector: 'app-ai-providers-panel',
  imports: [AiProviderCard, AiEndpointConfirm],
  template: `
    <section class="flex flex-col gap-2 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" aria-labelledby="ai-providers-h" data-testid="ai-providers">
      <h2 id="ai-providers-h" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Providers</h2>
      @if (store.providers().length === 0) {
        <p class="text-text-muted" data-testid="ai-providers-empty">No provider is set up. SaveSphere works without one.</p>
      } @else {
        <ul class="flex flex-col gap-2" aria-label="Providers">
          @for (p of store.providers(); track p.id) { <app-ai-provider-card [provider]="p" /> }
        </ul>
      }

      <div class="grid gap-3 md:grid-cols-2">
        <form class="flex flex-col gap-1 rounded-sm border border-border p-2" (submit)="$event.preventDefault(); submitLocal()" data-testid="ai-add-local" aria-labelledby="ai-add-local-h">
          <h3 id="ai-add-local-h" class="font-semibold text-text">Add a local provider</h3>
          <p class="text-ui-xs text-text-muted">Ollama, LM Studio or any OpenAI-compatible server. An address inside your private network is added at once; any other address asks you to confirm the exact host first.</p>
          <label class="flex flex-col gap-0.5 text-ui-xs text-text">Base URL
            <input type="url" autocomplete="off" class="rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text" placeholder="http://localhost:11434" [value]="url()" (input)="url.set($any($event.target).value)" data-testid="ai-add-local-url" />
          </label>
          <label class="flex flex-col gap-0.5 text-ui-xs text-text">Name (optional)
            <input type="text" autocomplete="off" maxlength="80" class="rounded-sm border border-border bg-bg px-2 py-1 text-text" [value]="name()" (input)="name.set($any($event.target).value)" data-testid="ai-add-local-name" />
          </label>
          <label class="flex flex-col gap-0.5 text-ui-xs text-text">Model ids, separated by commas
            <input type="text" autocomplete="off" class="rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text" placeholder="llama3.2, nomic-embed-text" [value]="models()" (input)="models.set($any($event.target).value)" data-testid="ai-add-local-models" />
          </label>
          <div><button type="submit" class="rounded-sm border border-border px-3 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" [disabled]="store.busy() || flow().state !== 'idle' && flow().state !== 'failed' && flow().state !== 'added'" data-testid="ai-add-local-submit">Add local provider</button></div>
          @if (formError()) { <p class="text-error" role="alert" data-testid="ai-add-local-error">{{ formError() }}</p> }
        </form>

        <div class="flex flex-col gap-1 rounded-sm border border-border p-2" data-testid="ai-add-anthropic" role="group" aria-labelledby="ai-add-anthropic-h">
          <h3 id="ai-add-anthropic-h" class="font-semibold text-text">Add Anthropic (cloud)</h3>
          <p class="text-ui-xs text-text-muted">Sends to <span class="font-mono font-semibold" data-testid="ai-add-anthropic-destination">api.anthropic.com</span> only, with your own API key. There is no other cloud destination and the address cannot be changed.</p>
          <div><button type="button" class="rounded-sm border border-border px-3 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" [disabled]="store.busy() || hasAnthropic()" data-testid="ai-add-anthropic-submit" (click)="addAnthropic()">Add Anthropic</button></div>
          @if (hasAnthropic()) { <p class="text-ui-xs text-text-muted">An Anthropic provider is already set up.</p> }
        </div>
      </div>

      @if (confirming(); as c) {
        <app-ai-endpoint-confirm [flow]="c" [busy]="store.busy()" [nowMs]="now()" (confirmed)="confirm()" (cancelled)="cancel()" />
      }
    </section>
  `,
})
export class AiProvidersPanel {
  protected readonly store = inject(AiSettingsStore);
  protected readonly url = signal('');
  protected readonly name = signal('');
  protected readonly models = signal('');
  protected readonly formError = signal('');
  protected readonly flow = signal<EndpointFlow>({ state: 'idle' });
  /** The moment the confirm panel judges expiry against; refreshed when the panel opens. */
  protected readonly now = signal(Date.now());
  protected readonly confirming = computed(() => {
    const f = this.flow();
    return f.state === 'confirming' ? f : null;
  });
  protected readonly hasAnthropic = computed(() => this.store.providers().some((p) => p.kind === 'anthropic'));

  private dispatch(event: Parameters<typeof reduceEndpointFlow>[1]): EndpointFlow {
    const next = reduceEndpointFlow(this.flow(), event);
    this.flow.set(next);
    return next;
  }

  protected async submitLocal(): Promise<void> {
    this.formError.set('');
    const baseUrl = this.url().trim();
    const label = this.name().trim() === '' ? this.defaultName(baseUrl) : this.name().trim();
    const models = [...new Set(this.models().split(',').map((m) => m.trim()).filter((m) => m !== ''))];
    const id = providerIdFromLabel(label, this.store.providers().map((p) => p.id));
    if (baseUrl === '') { this.formError.set('Enter the base URL of the server.'); return; }
    if (models.length === 0) { this.formError.set('Enter at least one model id.'); return; }
    if (id === '') { this.formError.set('Give the provider a name with letters or digits.'); return; }
    const request = { id, label, baseUrl, models };
    if (this.dispatch({ type: 'submit', request }).state !== 'submitting') return;
    await this.send(request);
  }

  private defaultName(baseUrl: string): string {
    try { return `Local ${new URL(baseUrl).host}`; } catch { return 'Local provider'; }
  }

  private async send(request: AddRequest, confirmToken?: string): Promise<void> {
    try {
      const result = await this.store.addProvider(request, confirmToken);
      if ('status' in result) {
        this.now.set(Date.now());
        this.dispatch({ type: 'preview', preview: result });
      } else {
        this.dispatch({ type: 'added', providerId: result.id });
        this.url.set(''); this.name.set(''); this.models.set('');
      }
    } catch (e) {
      this.dispatch({ type: 'failed', message: '' });
      this.store.report(e);
    }
  }

  protected async confirm(): Promise<void> {
    const c = this.confirming();
    if (c === null) return;
    this.dispatch({ type: 'confirm' });
    await this.send(c.request, c.confirmToken);
  }

  protected cancel(): void {
    this.dispatch({ type: 'cancel' });
  }

  protected async addAnthropic(): Promise<void> {
    const id = providerIdFromLabel('anthropic', this.store.providers().map((p) => p.id));
    try {
      await this.store.addProvider({ id, kind: 'anthropic', label: 'Anthropic', models: [...ANTHROPIC_STARTER_MODELS] });
    } catch (e) {
      this.store.report(e);
    }
  }
}
