import { Component, ElementRef, effect, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AskAnswer } from './ask-answer';
import { AskComposer } from './ask-composer';
import { AskThreadsPanel } from './ask-threads-panel';
import { AskStore } from './ask.store';
import { isItemId } from './ask-view';
import { SaveSphereHubPageLink } from '../savesphere-hub-page-link';

/**
 * `/savesphere/ask` (32-SS5, Milestone 1036, PD-258): ask a question of your own notes and read an answer whose every claim names the item it came from. Lazy and registered like the AI settings page. It holds one
 * `AskStore` that its small components share: the thread sidebar, the open thread's answers, the question box with the scope filters and the "what will be sent" disclosure. It needs the Hub's owner session (Hub web);
 * where the app has no such session (the desktop app today, or any host without the Hub's web interface) it explains that and where to go instead, and never calls anything. `?item=<id>` starts a question scoped to
 * "only this item and its links".
 */
@Component({
  selector: 'app-savesphere-ask',
  imports: [SaveSphereHubPageLink, RouterLink, AskAnswer, AskComposer, AskThreadsPanel],
  providers: [AskStore],
  template: `
    <section class="flex h-full flex-col" aria-labelledby="savesphere-ask-title" data-testid="ask-page">
      <header class="border-b-2 border-border px-3 py-2">
        <a routerLink="/savesphere" class="text-ui-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">&larr; All items</a>
        <h1 id="savesphere-ask-title" class="text-sm font-semibold tracking-wide text-text">Ask SaveSphere</h1>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto p-3">
        @if (!store.available) {
          <div class="flex max-w-2xl flex-col gap-2 text-ui text-text" data-testid="ask-needs-hub">
            <p class="font-semibold">Ask SaveSphere needs your Hub.</p>
            <p>The Copilot runs on your self-hosted Hub and answers from your notes there. This app is not signed in to the Hub's web interface, so it cannot ask. Open your Hub's address in a browser, sign in as the owner and open Ask SaveSphere there.</p>
            <p class="text-text-muted">It also needs a chat provider: a local model on your machine, or a cloud provider with a spend cap above zero. <app-savesphere-hub-page-link testId="ask-needs-hub-ai" label="The AI settings" /> explain how to add one.</p>
          </div>
        } @else {
          <div class="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
            <aside><app-ask-threads-panel /></aside>
            <div class="flex max-w-3xl flex-col gap-3">
              <p class="text-ui text-text-muted">Answers come from your own notes and never from the vault. The Copilot has no tools: it cannot change, fetch or send anything. Every claim shows the item it came from, and a claim no note backs is marked Unsupported.</p>
              @if (store.threadTitle() !== '') {
                <div class="flex items-center gap-2">
                  <h2 class="min-w-0 flex-1 text-ui-sm font-semibold uppercase tracking-wider text-text-muted" data-testid="ask-thread-title">{{ store.threadTitle() }}</h2>
                  <button type="button" class="dude-chip dude-chip-off" [disabled]="store.busy()" (click)="store.exportThread()" data-testid="ask-thread-export">Export thread</button>
                </div>
              }
              <div class="flex flex-col gap-2" aria-label="Conversation" data-testid="ask-turns">
                @for (turn of store.turns(); track turn.id) { <app-ask-answer [turn]="turn" /> }
              </div>
              <app-ask-composer mode="full" />
            </div>
          </div>
        }
      </div>
    </section>
  `,
})
export class SaveSphereAskPage {
  protected readonly store = inject(AskStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    const item = inject(ActivatedRoute).snapshot.queryParamMap.get('item');
    if (item !== null && isItemId(item)) this.store.setFilters({ onlyItemId: item });
    void this.store.init();
    // A new answer takes focus (so a screen reader reads it); it is a plain region, not a trap.
    let seen = 0;
    effect(() => {
      const serial = this.store.answerSerial();
      if (serial === seen) return;
      seen = serial;
      setTimeout(() => {
        const turns = this.host.nativeElement.querySelectorAll<HTMLElement>('[data-testid="ask-turn"]');
        const last = turns.item(turns.length - 1) as HTMLElement | null;
        if (last !== null) {
          last.tabIndex = -1;
          last.focus();
        }
      });
    });
  }
}
