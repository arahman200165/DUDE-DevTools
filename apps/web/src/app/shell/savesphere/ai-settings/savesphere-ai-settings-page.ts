import { Component, DestroyRef, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SaveSphereOrganizationSettings } from '../ai-processing/savesphere-organization-settings';
import { AiCapPanel } from './ai-cap-panel';
import { AiLedgerPanel } from './ai-ledger-panel';
import { AiModelsPanel } from './ai-models-panel';
import { AiOverviewPanel } from './ai-overview-panel';
import { AiProvidersPanel } from './ai-providers-panel';
import { AiSettingsStore } from './ai-settings.store';

/**
 * `/savesphere/ai` (32-SS5, Milestone 1033): the AI settings area. Hub web only, lazy. It holds one `AiSettingsStore` (settings, processing status, usage and the disclosure text) that its small panels share: the overview
 * and per-task table with the disclosure and acknowledgement, the providers and their write-only keys, the monthly spend cap, the auto-apply threshold (the Milestone 1032 component, reused as it is), the local models and
 * the ledger with usage. Nothing here is on by default and nothing here shows a key.
 */
@Component({
  selector: 'app-savesphere-ai-settings-page',
  imports: [RouterLink, AiOverviewPanel, AiProvidersPanel, AiCapPanel, SaveSphereOrganizationSettings, AiModelsPanel, AiLedgerPanel],
  providers: [AiSettingsStore],
  template: `
    <section class="flex h-full flex-col" aria-labelledby="savesphere-ai-title" data-testid="ai-settings-page">
      <header class="border-b-2 border-border px-3 py-2">
        <a routerLink="/savesphere" class="text-ui-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">&larr; All items</a>
        <h1 id="savesphere-ai-title" class="text-sm font-semibold tracking-wide text-text">AI settings</h1>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto p-3">
        <div class="flex max-w-4xl flex-col gap-3">
          <p class="text-ui text-text-muted">Background work is on the <a routerLink="/savesphere/processing" class="text-accent underline" data-testid="ai-processing-link">Processing page</a>. Vault items are never sent to any provider.</p>
          <div role="status" aria-live="polite" class="min-h-4 text-ui" data-testid="ai-settings-notice">
            @if (store.notice()) { <p class="text-success">{{ store.notice() }}</p> }
          </div>
          @if (store.error()) { <p class="text-ui text-error" role="alert" data-testid="ai-settings-error">{{ store.error() }}</p> }
          @if (store.available) {
            <app-ai-overview-panel />
            <app-ai-providers-panel />
            <app-ai-cap-panel />
            <app-savesphere-organization-settings />
            <app-ai-models-panel />
            <app-ai-ledger-panel />
          }
        </div>
      </div>
    </section>
  `,
})
export class SaveSphereAiSettingsPage {
  protected readonly store = inject(AiSettingsStore);

  constructor() {
    void this.store.refresh();
    // Usage and the processing status move while the page is open; refresh them with the same visible-tab guard the Processing page uses.
    const timer = setInterval(() => {
      if ((typeof document === 'undefined' || !document.hidden) && !this.store.busy()) void this.store.refresh();
    }, 30_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}
