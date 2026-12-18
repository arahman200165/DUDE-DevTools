import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AskStore } from './ask.store';

/**
 * What a question would send, shown BEFORE it is sent (32-SS5, Milestone 1036, PD-258, PD-252): it is the answer of the Hub's preview route, which runs the retrieval and the prompt and never calls a provider. For a CLOUD
 * provider: how many passages from which items go to which provider, the estimated cost and the spend-cap check, and a Send button (a cloud question is never sent on its own). For a LOCAL provider: the passage count only.
 * A refusal the Hub would give (the task is off, no provider, the cap, no sources) is shown in words with a link to the AI settings where that is the fix.
 */
@Component({
  selector: 'app-ask-disclosure-bar',
  imports: [RouterLink],
  template: `
    @if (store.disclosure(); as view) {
      <section class="flex flex-col gap-1 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" aria-label="What will be sent" data-testid="ask-disclosure">
        <p class="font-semibold text-text" data-testid="ask-disclosure-headline">{{ view.headline }}</p>
        @if (view.items.length > 0) {
          <ul class="list-disc pl-4 text-text" data-testid="ask-disclosure-items">
            @for (item of view.items; track item.itemId) { <li>{{ item.title }} <span class="text-text-muted">({{ item.passages }} {{ item.passages === 1 ? 'passage' : 'passages' }})</span></li> }
          </ul>
        }
        @if (view.cost; as cost) { <p class="text-text" data-testid="ask-disclosure-cost">{{ cost }}</p> }
        @if (view.cap; as cap) { <p [class]="view.capOk ? 'text-text' : 'font-semibold text-error'" data-testid="ask-disclosure-cap">{{ cap }}</p> }
        @for (note of view.notes; track note) { <p class="text-ui-xs text-text-muted" data-testid="ask-disclosure-note">{{ note }}</p> }
        @if (view.refusal; as refusal) {
          <p class="text-text" data-testid="ask-disclosure-refusal">{{ refusal.text }}
            @if (refusal.action === 'settings') { <a routerLink="/savesphere/ai" class="text-accent underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="ask-settings-link">{{ refusal.actionLabel }}</a> }
          </p>
        } @else if (view.needsExplicitSend) {
          <p class="text-ui-xs text-text-muted" data-testid="ask-disclosure-hint">Nothing has been sent. Check the list above, then press Send.</p>
        }
      </section>
    }
  `,
})
export class AskDisclosureBar {
  protected readonly store = inject(AskStore);
}
