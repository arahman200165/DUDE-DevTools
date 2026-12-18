import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { RELATED_NEEDS_HUB_TEXT, relatedErrorText, relatedView } from './summary-view';
import type { RelatedView } from './summary-view';

/**
 * "Related items" on the item page (32-SS5, Milestone 1037, PD-258; Hub web only, lazy behind `@defer`): the item's links, the items that link to it and its nearest neighbours by meaning. No model is called and nothing
 * leaves the Hub, so there is no AI wording and no disclosure. It starts closed and reads nothing until it is opened (`openToken`, from Ctrl+K "Show related items", opens it once and removes the token from the
 * address). Without the Hub's owner session (the desktop adapter has no `getRelatedItems`) it says so and calls nothing. Every title is rendered by interpolation; each row is a router link to the item.
 */
@Component({
  selector: 'app-savesphere-related-panel',
  imports: [RouterLink],
  template: `
    @if (!available) {
      <section class="flex flex-col gap-1 rounded-sm border border-border bg-panel p-2" aria-label="Related items" data-testid="related-needs-hub">
        <h3 class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Related items</h3>
        <p class="text-ui text-text-muted">{{ needsHub }}</p>
      </section>
    } @else {
      <section class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" aria-labelledby="savesphere-related-h" data-testid="related-panel">
        <div class="flex flex-wrap items-center gap-2">
          <h3 id="savesphere-related-h" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Related items</h3>
          <button type="button" class="dude-chip dude-chip-off ml-auto" [attr.aria-expanded]="open()" aria-controls="savesphere-related-body" (click)="toggle()" data-testid="related-toggle">{{ open() ? 'Close' : 'Show' }}</button>
        </div>
        @if (open()) {
          <div id="savesphere-related-body" class="flex flex-col gap-2" data-testid="related-body">
            @if (loading()) {
              <p class="text-ui text-text-muted" role="status" data-testid="related-loading">Loading…</p>
            } @else if (error()) {
              <p class="text-ui text-error" role="alert" data-testid="related-error">{{ error() }}</p>
            } @else if (view(); as related) {
              @if (related.degradedNote; as note) { <p class="text-ui-xs text-text-muted" data-testid="related-degraded">{{ note }}</p> }
              @if (related.empty) {
                <p class="text-ui text-text-muted" data-testid="related-empty">Nothing is related to this item yet. Link it to another item, or add more notes for similar items to show up.</p>
              }
              @for (section of related.sections; track section.key) {
                <section class="flex flex-col gap-0.5" [attr.aria-label]="section.heading" [attr.data-testid]="'related-section-' + section.key">
                  <h4 class="text-ui-xs font-semibold uppercase tracking-wider text-text-muted">{{ section.heading }}</h4>
                  <ul class="flex flex-col gap-0.5">
                    @for (row of section.rows; track row.itemId) {
                      <li class="flex flex-wrap items-baseline gap-1.5 text-ui" data-testid="related-row">
                        <a [routerLink]="['/savesphere', row.itemId]" class="text-accent underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="related-link">{{ row.title }}</a>
                        @if (row.similarity; as similarity) { <span class="text-ui-xs text-text-muted" data-testid="related-similarity">{{ similarity }}</span> }
                      </li>
                    }
                  </ul>
                </section>
              }
            }
          </div>
        }
      </section>
    }
  `,
})
export class SaveSphereRelatedPanel {
  private readonly admin = inject(HUB_ADMIN);
  private readonly router = inject(Router, { optional: true });

  readonly itemId = input.required<string>();
  /** A token that opens the panel when it is set or changes (Ctrl+K puts one in the address). */
  readonly openToken = input<string | null>(null);

  protected readonly needsHub = RELATED_NEEDS_HUB_TEXT;
  /** The Hub web adapter has the member; the desktop adapter does not. */
  protected readonly available = this.admin.getRelatedItems !== undefined;
  protected readonly open = signal(false);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly view = signal<RelatedView | null>(null);

  private sequence = 0;
  private loadedFor: string | null = null;
  private handledToken: string | null = null;

  constructor() {
    // The panel follows the item the page shows (the page component is reused when the next item opens): an earlier item's list is dropped, and an open panel reads the new one.
    effect(() => {
      const id = this.itemId();
      untracked(() => {
        ++this.sequence;
        this.loadedFor = null;
        this.view.set(null);
        this.error.set('');
        this.loading.set(false);
        if (this.open()) void this.load(id);
      });
    });
    effect(() => {
      const token = this.openToken();
      if (token === null || token === this.handledToken || !this.available) return;
      this.handledToken = token;
      untracked(() => {
        this.show();
        void this.router?.navigate([], { queryParams: { related: null }, queryParamsHandling: 'merge', replaceUrl: true });
      });
    });
  }

  protected toggle(): void {
    if (this.open()) this.open.set(false);
    else this.show();
  }

  private show(): void {
    this.open.set(true);
    const id = this.itemId();
    if (this.loadedFor !== id) void this.load(id);
  }

  private async load(id: string): Promise<void> {
    if (this.admin.getRelatedItems === undefined) return;
    const ticket = ++this.sequence;
    this.loading.set(true);
    this.error.set('');
    try {
      const response = await this.admin.getRelatedItems(id);
      if (ticket !== this.sequence) return;
      this.view.set(relatedView(response));
      this.loadedFor = id;
    } catch (e) {
      if (ticket !== this.sequence) return;
      this.error.set(relatedErrorText(e instanceof HubAdminError ? e.code : 'unknown'));
    } finally {
      if (ticket === this.sequence) this.loading.set(false);
    }
  }
}
