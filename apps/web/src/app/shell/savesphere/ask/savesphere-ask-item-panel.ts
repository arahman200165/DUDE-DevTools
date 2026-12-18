import { Component, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AskAnswer } from './ask-answer';
import { AskComposer } from './ask-composer';
import { AskStore } from './ask.store';

/**
 * "Ask about this item" on the item page (32-SS5, Milestone 1036, PD-258; Hub web only, lazy behind `@defer`): the same store, composer, disclosure and answer components as `/savesphere/ask`, scoped to "only this item and
 * its links". It starts closed and reads nothing until it is opened (`openToken`, from Ctrl+K "Ask about this item", opens it once and removes the token from the address). Its thread lives in this panel only (it is
 * stored on the Hub like any thread and appears in the Ask page's list); "Open in Ask" continues it on the full page.
 */
@Component({
  selector: 'app-savesphere-ask-item-panel',
  imports: [RouterLink, AskAnswer, AskComposer],
  providers: [AskStore],
  template: `
    @if (store.available) {
      <section class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" aria-labelledby="savesphere-ask-item-h" data-testid="savesphere-ask-item">
        <div class="flex flex-wrap items-center gap-2">
          <h3 id="savesphere-ask-item-h" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Ask about this item</h3>
          <button type="button" class="dude-chip dude-chip-off ml-auto" [attr.aria-expanded]="open()" aria-controls="savesphere-ask-item-body" (click)="toggle()" data-testid="savesphere-ask-item-toggle">{{ open() ? 'Close' : 'Ask' }}</button>
        </div>
        @if (open()) {
          <div id="savesphere-ask-item-body" class="flex flex-col gap-2" data-testid="savesphere-ask-item-body">
            <p class="text-ui-xs text-text-muted">Answers come from this item and the items it links to or is linked from. <a [routerLink]="['/savesphere/ask']" [queryParams]="{ item: itemId() }" class="text-accent underline" data-testid="savesphere-ask-item-open-page">Open in Ask</a></p>
            @for (turn of store.turns(); track turn.id) { <app-ask-answer [turn]="turn" /> }
            <app-ask-composer #composer mode="item" />
          </div>
        }
      </section>
    }
  `,
})
export class SaveSphereAskItemPanel {
  protected readonly store = inject(AskStore);
  private readonly router = inject(Router, { optional: true });

  readonly itemId = input.required<string>();
  /** A token that opens the panel when it is set or changes (Ctrl+K puts one in the address). */
  readonly openToken = input<string | null>(null);

  protected readonly open = signal(false);
  private readonly composer = viewChild(AskComposer);
  private handledToken: string | null = null;
  private loaded = false;

  constructor() {
    // The scope follows the item the page shows (the page component is reused when the next item opens).
    effect(() => {
      const id = this.itemId();
      untracked(() => {
        this.store.setFilters({ onlyItemId: id });
        this.store.newThread(false);
      });
    });
    effect(() => {
      const token = this.openToken();
      if (token === null || token === this.handledToken || !this.store.available) return;
      this.handledToken = token;
      untracked(() => {
        this.show();
        void this.router?.navigate([], { queryParams: { ask: null }, queryParamsHandling: 'merge', replaceUrl: true });
      });
    });
  }

  protected toggle(): void {
    if (this.open()) this.open.set(false);
    else this.show();
  }

  private show(): void {
    this.open.set(true);
    if (!this.loaded) {
      this.loaded = true;
      // Only the AI settings are read (the "set up a provider" banner); the thread list is the Ask page's.
      void this.store.init({ threads: false });
    }
    setTimeout(() => this.composer()?.focus());
  }
}
