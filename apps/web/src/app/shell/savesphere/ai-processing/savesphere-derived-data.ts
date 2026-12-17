import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import type { SaveSphereDerivedArtifact } from '@dude-devtools/contracts/hub';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { artifactKindLabel, errorMessage, formatWhen } from './ai-processing-labels';

/**
 * An item's "Derived data" (32-SS5, Milestone 1027): which AI results the Hub holds for the item and what produced each (processor and version, provider and model, when), never the results themselves. Hub web only,
 * lazy (the detail mounts it behind `@defer`). It renders nothing at all, not even the heading, while the list is empty, while it loads and when the call fails: derived data is an aside, never an error state. The detail
 * never mounts it for a vault item (vault items have their own page and are never processed).
 */
@Component({
  selector: 'app-savesphere-derived-data',
  template: `
    @if (artifacts().length > 0) {
      <section aria-labelledby="savesphere-derived-heading" data-testid="savesphere-derived-data">
        <h2 id="savesphere-derived-heading" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Derived data</h2>
        <ul class="mt-1 flex flex-col gap-1" aria-label="AI results for this item">
          @for (a of artifacts(); track a.id) {
            <li class="flex flex-wrap items-baseline gap-x-2 rounded-sm border border-border bg-panel px-2 py-1 text-ui" data-testid="savesphere-derived-row">
              <span class="font-semibold text-text">{{ kind(a.kind) }}</span>
              <span class="font-mono text-ui-xs text-text-muted">{{ a.processor }}@{{ a.version }}</span>
              @if (a.provider || a.model) { <span class="font-mono text-ui-xs text-text-muted">{{ [a.provider, a.model].filter(present).join(' / ') }}</span> }
              <span class="text-ui-xs text-text-muted">{{ when(a.at) }}</span>
              @if (a.state === 'failed') { <span class="text-ui-xs text-error" data-testid="savesphere-derived-failed">failed: {{ message(a.error ?? 'unknown') }}</span> }
            </li>
          }
        </ul>
      </section>
    }
  `,
})
export class SaveSphereDerivedData {
  private readonly admin = inject(HUB_ADMIN);

  readonly itemId = input.required<string>();

  protected readonly artifacts = signal<readonly SaveSphereDerivedArtifact[]>([]);
  protected readonly kind = artifactKindLabel;
  protected readonly when = formatWhen;
  protected readonly message = errorMessage;
  protected readonly present = (value: string): boolean => value !== '';

  private requests = 0;

  constructor() {
    effect(() => {
      const id = this.itemId();
      untracked(() => void this.load(id));
    });
  }

  private async load(id: string): Promise<void> {
    const request = ++this.requests;
    this.artifacts.set([]);
    if (this.admin.getItemDerived === undefined) return;
    try {
      const response = await this.admin.getItemDerived(id);
      if (request === this.requests) this.artifacts.set(response.artifacts);
    } catch {
      if (request === this.requests) this.artifacts.set([]);
    }
  }
}
