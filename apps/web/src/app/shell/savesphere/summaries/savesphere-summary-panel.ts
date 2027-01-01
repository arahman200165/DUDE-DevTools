import { Component, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { SaveSphereSummaryTargetKind } from '@dude-devtools/contracts/hub';
import { AskRendered } from '../ask/ask-rendered';
import { SummaryStore } from './summary.store';
import { NEEDS_HUB_TEXT, targetHeading } from './summary-view';
import { SaveSphereHubPageLink } from '../savesphere-hub-page-link';

/**
 * "Summary" of an item, a notebook or a collection (32-SS5, Milestone 1037, PD-258; Hub web only, lazy behind `@defer`). It starts closed and reads nothing until it is opened (`openToken`, from Ctrl+K "Summarize this item",
 * opens it once and removes the token from the address). Opening only READS the stored summary; a summary is made by Generate / Regenerate, which follow THE SEND RULE of `SummaryStore` (preview first, a cloud provider
 * only after the owner reads what would be sent and presses "Send to <provider>"). The text is the model's, so it is labelled "AI summary — not your text", rendered through the closed Markdown subset by interpolation
 * (no `innerHTML`, no URL from the model, no image), and every point shows only the citations the Hub verified, or an "Unsupported" flag as text.
 */
@Component({
  selector: 'app-savesphere-summary-panel',
  imports: [SaveSphereHubPageLink, RouterLink, AskRendered],
  providers: [SummaryStore],
  template: `
    @if (!store.available) {
      <section class="flex flex-col gap-1 rounded-sm border border-border bg-panel p-2" [attr.aria-label]="heading()" data-testid="summary-needs-hub">
        <h3 class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">{{ heading() }}</h3>
        <p class="text-ui text-text-muted">{{ needsHub }}</p>
      </section>
    } @else {
      <section class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" [attr.aria-labelledby]="headingId" data-testid="summary-panel">
        <div class="flex flex-wrap items-center gap-2">
          <h3 [id]="headingId" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">{{ heading() }}</h3>
          <button type="button" class="dude-chip dude-chip-off ml-auto" [attr.aria-expanded]="open()" [attr.aria-controls]="bodyId" (click)="toggle()" data-testid="summary-toggle">{{ open() ? 'Close' : 'Open' }}</button>
        </div>
        @if (open()) {
          <div [id]="bodyId" class="flex flex-col gap-2" data-testid="summary-body">
            @if (store.loading()) { <p class="text-ui text-text-muted" role="status" data-testid="summary-loading">Loading…</p> }
            @if (store.view(); as view) {
              <article class="flex flex-col gap-2" data-testid="summary-article">
                <div class="flex flex-wrap items-center gap-2">
                  <p class="text-ui-xs font-semibold uppercase tracking-wider text-text" data-testid="summary-label">{{ view.label }}</p>
                  @if (view.staleBadge; as badge) {
                    <span class="rounded-sm border border-border px-1 text-ui-xs font-semibold text-warning" data-testid="summary-stale">{{ badge }}</span>
                  }
                </div>
                <p class="text-ui-xs text-text-muted" data-testid="summary-provenance">{{ view.provenance }}</p>
                @if (view.generalKnowledgeNote; as note) { <p class="text-ui-xs font-semibold text-text" data-testid="summary-general">{{ note }}</p> }
                <app-ask-rendered [blocks]="view.blocks" />
                @if (view.truncated) { <p class="text-ui-xs text-text-muted">The summary was long, so only its first part is shown.</p> }
                <p class="text-ui-xs text-text-muted" data-testid="summary-coverage">{{ view.coverage }}</p>
                @if (view.hasUnsupported) {
                  <p class="text-ui text-text" data-testid="summary-unsupported-note"><span class="font-semibold">Some points are unsupported.</span> Check them against your notes.</p>
                }
                @if (view.points.length > 0) {
                  <section aria-label="Points and their sources" class="flex flex-col gap-1">
                    <h4 class="text-ui-xs font-semibold uppercase tracking-wider text-text-muted">Points and sources</h4>
                    <ul class="flex flex-col gap-1.5">
                      @for (point of view.points; track $index) {
                        <li class="flex flex-col gap-0.5 text-ui" data-testid="summary-point">
                          <span class="whitespace-pre-wrap break-words text-text">{{ point.text }}</span>
                          <span class="flex flex-wrap items-center gap-1">
                            @for (citation of point.citations; track citation.key) {
                              <a [routerLink]="['/savesphere', citation.itemId]" class="dude-chip dude-chip-off" data-testid="summary-citation" [attr.aria-label]="'Source: ' + citation.title">{{ citation.title }}</a>
                            }
                            @if (point.flag; as flag) {
                              <span class="rounded-sm border border-border px-1 text-ui-xs font-semibold text-warning" data-testid="summary-unsupported-flag">{{ flag }}</span>
                            }
                          </span>
                        </li>
                      }
                    </ul>
                  </section>
                }
              </article>
            } @else if (store.loaded() && store.working() === 'idle') {
              <p class="text-ui text-text-muted" data-testid="summary-none">There is no summary yet. Generate one to read a short account of {{ subject() }}, with the notes each point comes from.</p>
            }

            @if (store.disclosure(); as disclosure) {
              <section class="flex flex-col gap-1 rounded-sm border border-border bg-bg px-2 py-1.5 text-ui" aria-label="What will be sent" data-testid="summary-disclosure">
                <p class="font-semibold text-text" data-testid="summary-disclosure-headline">{{ disclosure.headline }}</p>
                @if (disclosure.items.length > 0) {
                  <ul class="list-disc pl-4 text-text" data-testid="summary-disclosure-items">
                    @for (item of disclosure.items; track item.itemId) { <li>{{ item.title }} <span class="text-text-muted">({{ item.passages }} {{ item.passages === 1 ? 'passage' : 'passages' }})</span></li> }
                  </ul>
                }
                @if (disclosure.cost; as cost) { <p class="text-text" data-testid="summary-disclosure-cost">{{ cost }}</p> }
                @if (disclosure.cap; as cap) { <p [class]="disclosure.capOk ? 'text-text' : 'font-semibold text-error'" data-testid="summary-disclosure-cap">{{ cap }}</p> }
                @for (note of disclosure.notes; track note) { <p class="text-ui-xs text-text-muted" data-testid="summary-disclosure-note">{{ note }}</p> }
                @if (disclosure.refusal === null && disclosure.needsExplicitSend) {
                  <p class="text-ui-xs text-text-muted" data-testid="summary-disclosure-hint">Nothing has been sent. Check the list above, then press Send.</p>
                }
              </section>
            }

            <div class="flex flex-wrap items-center gap-2">
              <button #send type="button" class="dude-chip dude-chip-on" [disabled]="!store.canRequest()" (click)="store.request()" data-testid="summary-request">{{ label() }}</button>
              @if (store.readyToSend()) {
                <button type="button" class="dude-chip dude-chip-off" (click)="store.dismissPreview()" data-testid="summary-cancel">Cancel</button>
              }
              @if (store.view() !== null) {
                @if (store.confirmingDelete()) {
                  <span class="flex flex-wrap items-center gap-1" role="group" aria-label="Delete this summary?" data-testid="summary-delete-confirm">
                    <span class="text-ui text-text">Delete this summary?</span>
                    <button type="button" class="dude-chip dude-chip-on" (click)="store.confirmDelete()" data-testid="summary-delete-yes">Delete summary</button>
                    <button type="button" class="dude-chip dude-chip-off" (click)="store.keep()" data-testid="summary-delete-keep">Keep</button>
                  </span>
                } @else {
                  <button type="button" class="dude-chip dude-chip-off" [disabled]="store.busy()" (click)="store.askDelete()" data-testid="summary-delete">Delete</button>
                }
              }
            </div>
            <div role="status" aria-live="polite" class="min-h-4 text-ui text-text-muted" data-testid="summary-status">{{ status() }}</div>
            @if (store.refusal(); as refusal) {
              <p class="text-ui text-text" role="alert" data-testid="summary-refusal">{{ refusal.text }}
                @if (refusal.action === 'settings') { <app-savesphere-hub-page-link testId="summary-refusal-link" [label]="refusal.actionLabel ?? 'Open the AI settings'" /> }
              </p>
            }
            @if (store.error()) { <p class="text-ui text-error" role="alert" data-testid="summary-error">{{ store.error() }}</p> }
          </div>
        }
      </section>
    }
  `,
})
export class SaveSphereSummaryPanel {
  protected readonly store = inject(SummaryStore);
  private readonly router = inject(Router, { optional: true });

  readonly kind = input.required<SaveSphereSummaryTargetKind>();
  readonly targetId = input.required<string>();
  /** A token that opens the panel when it is set or changes (Ctrl+K puts one in the address). */
  readonly openToken = input<string | null>(null);

  protected readonly needsHub = NEEDS_HUB_TEXT;
  protected readonly open = signal(false);
  protected readonly heading = computed(() => targetHeading(this.kind()));
  protected readonly subject = computed(() => (this.kind() === 'item' ? 'this item' : this.kind() === 'notebook' ? 'this notebook' : 'this collection'));
  private static serial = 0;
  protected readonly headingId = `savesphere-summary-h-${++SaveSphereSummaryPanel.serial}`;
  protected readonly bodyId = `savesphere-summary-body-${SaveSphereSummaryPanel.serial}`;
  private readonly sendButton = viewChild<ElementRef<HTMLButtonElement>>('send');
  private handledToken: string | null = null;

  protected readonly label = computed(() => {
    const working = this.store.working();
    if (working === 'previewing') return 'Checking…';
    if (working === 'sending') return 'Summarizing…';
    const view = this.store.disclosure();
    if (this.store.readyToSend() && view !== null) return `Send to ${view.provider}`;
    return this.store.current() === null ? 'Generate summary' : 'Regenerate';
  });

  protected readonly status = computed(() => {
    const working = this.store.working();
    if (working === 'previewing') return 'Checking what would be sent…';
    if (working === 'sending') return 'Summarizing. This can take a few seconds.';
    if (working === 'deleting') return 'Deleting…';
    return this.store.readyToSend() ? 'Review what will be sent, then press Send.' : this.store.notice();
  });

  constructor() {
    // The target follows the page (the page component is reused when the next item opens); an open panel reads the new target's summary.
    effect(() => {
      const target = { kind: this.kind(), id: this.targetId() };
      untracked(() => {
        const before = this.store.target();
        this.store.setTarget(target);
        if (before !== null && this.open()) void this.store.load();
      });
    });
    effect(() => {
      const token = this.openToken();
      if (token === null || token === this.handledToken || !this.store.available) return;
      this.handledToken = token;
      untracked(() => {
        this.show();
        void this.router?.navigate([], { queryParams: { summarize: null }, queryParamsHandling: 'merge', replaceUrl: true });
      });
    });
    // A cloud preview is on screen: put focus on the Send button so Enter or Space sends THIS preview and nothing else does.
    effect(() => {
      if (this.store.readyToSend()) queueMicrotask(() => this.sendButton()?.nativeElement.focus());
    });
  }

  protected toggle(): void {
    if (this.open()) this.open.set(false);
    else this.show();
  }

  private show(): void {
    this.open.set(true);
    if (!this.store.loaded() && !this.store.loading()) void this.store.load();
  }
}
