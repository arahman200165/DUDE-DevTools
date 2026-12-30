import { Component, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { AskTurnView } from './ask-view';
import { AskRendered } from './ask-rendered';

/**
 * One question and its answer (32-SS5, Milestone 1036, PD-258): the question, an origin label that says in words where the answer comes from (your notes, or "From general knowledge — not from your notes"), the answer as
 * the closed Markdown subset (rendered by interpolation, see `AskRendered`), the claims with their verified citations (each chip is the item's title and a link to it) and the "Unsupported" flag as TEXT on a claim no
 * passage backs, the sources, what was sent and what it cost, and Copy answer (plain text). Nothing here can load a URL or run HTML.
 */
@Component({
  selector: 'app-ask-answer',
  imports: [RouterLink, AskRendered],
  template: `
    <article class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" [attr.aria-label]="'Question: ' + turn().question" data-testid="ask-turn">
      <p class="text-ui text-text-muted"><span class="font-semibold text-text">You asked:</span> <span class="whitespace-pre-wrap break-words" data-testid="ask-turn-question">{{ turn().question }}</span></p>
      <p class="text-ui-xs font-semibold uppercase tracking-wider text-text-muted" data-testid="ask-origin">{{ turn().answer.originLabel }}</p>
      @if (turn().answer.mixedLabel; as mixed) { <p class="text-ui-xs text-text" data-testid="ask-mixed">{{ mixed }}</p> }
      <app-ask-rendered [blocks]="turn().answer.blocks" />
      @if (turn().answer.truncated) { <p class="text-ui-xs text-text-muted">The answer was long, so only its first part is shown.</p> }
      @if (turn().answer.hasUnsupported) {
        <p class="text-ui text-text" data-testid="ask-unsupported-note"><span class="font-semibold">Some claims are unsupported.</span> They are listed below without a source; check them against your notes.</p>
      }
      @if (turn().answer.claims.length > 0) {
        <section aria-label="Claims and their sources" class="flex flex-col gap-1">
          <h3 class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Claims and sources</h3>
          <ul class="flex flex-col gap-1.5">
            @for (claim of turn().answer.claims; track $index) {
              <li class="flex flex-col gap-0.5 text-ui" data-testid="ask-claim">
                <span class="whitespace-pre-wrap break-words text-text">{{ claim.text }}</span>
                <span class="flex flex-wrap items-center gap-1">
                  @for (citation of claim.citations; track citation.key) {
                    <a [routerLink]="['/savesphere', citation.itemId]" class="dude-chip dude-chip-off" data-testid="ask-citation" [attr.aria-label]="'Source: ' + citation.title + (citation.guestWritten ? ' (guest-written)' : '')">{{ citation.title }}{{ citation.guestWritten ? ' (guest-written)' : '' }}</a>
                  }
                  @if (claim.flag; as flag) {
                    <span class="rounded-sm border border-border px-1 text-ui-xs font-semibold text-warning" data-testid="ask-unsupported-flag">{{ flag }}</span>
                  }
                </span>
              </li>
            }
          </ul>
        </section>
      }
      @if (turn().answer.sources.length > 0) {
        <p class="text-ui-xs text-text-muted" data-testid="ask-sources">Sources used:
          @for (source of turn().answer.sources; track source.itemId; let last = $last) {
            <a [routerLink]="['/savesphere', source.itemId]" class="text-accent underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">{{ source.title }}</a>{{ last ? '' : ', ' }}
          }
        </p>
      }
      <p class="text-ui-xs text-text-muted" data-testid="ask-sent">{{ turn().sent }}</p>
      <div class="flex items-center gap-2">
        <button type="button" class="dude-chip dude-chip-off" (click)="copy()" data-testid="ask-copy">Copy answer</button>
        <span role="status" aria-live="polite" class="text-ui-xs text-text-muted" data-testid="ask-copy-status">{{ copied() }}</span>
      </div>
    </article>
  `,
})
export class AskAnswer {
  readonly turn = input.required<AskTurnView>();
  protected readonly copied = signal('');

  protected async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.turn().answer.plain);
      this.copied.set('Answer copied.');
    } catch {
      this.copied.set('Could not copy. Select the text and copy it.');
    }
  }
}
