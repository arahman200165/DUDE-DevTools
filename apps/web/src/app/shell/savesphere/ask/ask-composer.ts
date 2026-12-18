import { Component, computed, effect, ElementRef, inject, input, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AskDisclosureBar } from './ask-disclosure-bar';
import { AskScopePanel } from './ask-scope-panel';
import { AskStore } from './ask.store';
import { ASK_LIMITS } from './ask-view';

/**
 * The question box of the Ask panel (32-SS5, Milestone 1036, PD-258): the textarea (Ctrl/Cmd+Enter asks), the scope filters, the disclosure of what would be sent and the Ask / Send button. THE SEND RULE lives in the
 * store: Ask previews first; a local provider then answers, a cloud provider waits on the disclosure and sends only when the owner activates "Send to <provider>" for that preview. So the keyboard shortcut never sends a
 * cloud question: with a cloud preview on screen it moves focus to the Send button instead. Refusals read in words with the fix (a link to the AI settings, or a new thread when this one is full).
 */
@Component({
  selector: 'app-ask-composer',
  imports: [RouterLink, AskScopePanel, AskDisclosureBar],
  template: `
    <form class="flex flex-col gap-2" (submit)="$event.preventDefault(); store.submit()" data-testid="ask-composer">
      @if (!store.readiness().ready && store.readiness().view; as setup) {
        <p class="rounded-sm border border-border bg-panel px-2 py-1.5 text-ui text-text" data-testid="ask-setup">{{ setup.text }}
          <a routerLink="/savesphere/ai" class="text-accent underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="ask-setup-link">Open the AI settings</a>
        </p>
      }
      @if (store.threadFull()) {
        <p class="text-ui text-text" role="status" data-testid="ask-thread-full">This thread has reached its limit of {{ maxTurns }} questions.
          <button type="button" class="dude-chip dude-chip-on" (click)="store.newThread()" data-testid="ask-thread-full-new">New thread</button>
        </p>
      }
      <label class="flex flex-col gap-0.5 text-ui text-text" for="ask-question">Your question
        <textarea #box id="ask-question" rows="3" class="dude-input resize-y" [disabled]="store.threadFull()" [value]="store.question()" (input)="store.setQuestion(text($event))" (keydown)="onKey($event)"
          aria-describedby="ask-question-hint ask-question-problem" data-testid="ask-question"></textarea>
      </label>
      <p id="ask-question-hint" class="text-ui-xs text-text-muted">Ctrl+Enter (or Cmd+Enter) asks. Answers come from your notes, never the vault. {{ store.question().trim().length }} / {{ limit }}</p>
      <p id="ask-question-problem" class="text-ui text-error" role="alert" data-testid="ask-problem">{{ store.problem() ?? '' }}</p>

      <app-ask-scope-panel [mode]="mode()" />
      <app-ask-disclosure-bar />

      <div class="flex flex-wrap items-center gap-2">
        <button #send type="submit" class="dude-chip dude-chip-on" [disabled]="!store.canSubmit()" data-testid="ask-send">{{ label() }}</button>
        <button type="button" class="dude-chip dude-chip-off" [disabled]="!store.canSubmit() || store.readyToSend()" (click)="store.checkOnly()" data-testid="ask-check">Check what will be sent</button>
      </div>

      <div role="status" aria-live="polite" class="min-h-4 text-ui text-text-muted" data-testid="ask-status">{{ status() }}</div>
      @if (store.refusal(); as refusal) {
        <p class="text-ui text-text" role="alert" data-testid="ask-refusal">{{ refusal.text }}
          @if (refusal.action === 'settings') { <a routerLink="/savesphere/ai" class="text-accent underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="ask-refusal-link">{{ refusal.actionLabel }}</a> }
          @if (refusal.action === 'new-thread') { <button type="button" class="dude-chip dude-chip-on" (click)="store.newThread()" data-testid="ask-refusal-new">{{ refusal.actionLabel }}</button> }
        </p>
      }
      @if (store.error()) { <p class="text-ui text-error" role="alert" data-testid="ask-error">{{ store.error() }}</p> }
    </form>
  `,
})
export class AskComposer {
  protected readonly store = inject(AskStore);
  readonly mode = input<'full' | 'item'>('full');
  protected readonly limit = ASK_LIMITS.questionChars;
  protected readonly maxTurns = ASK_LIMITS.maxTurns;
  private readonly box = viewChild.required<ElementRef<HTMLTextAreaElement>>('box');
  private readonly send = viewChild.required<ElementRef<HTMLButtonElement>>('send');

  protected readonly label = computed(() => {
    const working = this.store.working();
    if (working === 'previewing') return 'Checking…';
    if (working === 'sending') return 'Asking…';
    const view = this.store.disclosure();
    return this.store.readyToSend() && view !== null ? `Send to ${view.provider}` : 'Ask';
  });

  protected readonly status = computed(() => {
    const working = this.store.working();
    if (working === 'previewing') return 'Checking what would be sent…';
    if (working === 'sending') return 'Asking. This can take a few seconds.';
    return this.store.readyToSend() ? 'Review what will be sent, then press Send.' : this.store.notice();
  });

  constructor() {
    // A cloud preview is on screen: put focus on the Send button so Enter or Space sends THIS preview and nothing else does.
    effect(() => {
      if (this.store.readyToSend()) queueMicrotask(() => this.send().nativeElement.focus());
    });
  }

  protected text(event: Event): string {
    return (event.target as HTMLTextAreaElement).value;
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    if (this.store.readyToSend()) this.send().nativeElement.focus();
    else void this.store.submit();
  }

  /** Puts the cursor in the question box (the item panel and the page call it when they open). */
  focus(): void {
    this.box().nativeElement.focus();
  }
}
