import { CdkTrapFocus } from '@angular/cdk/a11y';
import { Component, computed, inject, input, linkedSignal, output, signal, type OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { PublicLinksState } from './public-links.state';
import { SaveSphereShareLinks } from './savesphere-share-links';
import { SaveSphereSharePeople } from './savesphere-share-people';
import { ShareDialogState } from './share-dialog.state';
import { previewText, type ShareSubject } from './share-model';
import { SAVESPHERE_SHARING } from './sharing.token';

/** The Share dialog (32-SS6, Milestone 1078; PD-279). Rendered only where the sharing gateway exists, by `SaveSphereShareButton`. */
@Component({
  selector: 'app-savesphere-share-dialog',
  imports: [CdkTrapFocus, RouterLink, StatusGlyph, SaveSphereSharePeople, SaveSphereShareLinks],
  template: `
    <div class="fixed inset-0 z-40 flex items-center justify-center bg-bg/70 p-2" (keydown.escape)="$event.stopPropagation(); closed.emit()">
      <section cdkTrapFocus cdkTrapFocusAutoCapture role="dialog" aria-modal="true" aria-labelledby="share-title" data-testid="share-dialog"
        class="flex max-h-full w-160 max-w-full flex-col rounded-sm border border-border bg-panel text-left font-normal text-text shadow-lg">
        <header class="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
          <h2 id="share-title" class="min-w-0 break-words text-sm font-semibold">Share “{{ subject().name }}”</h2>
          <button type="button" cdkFocusInitial class="dude-chip dude-chip-off shrink-0" data-testid="share-close" (click)="closed.emit()">Close</button>
        </header>
        <div class="flex min-h-0 flex-col gap-2 overflow-y-auto p-3">
          @switch (state.status()) {
            @case ('loading') {
              <p class="text-ui text-text-muted" role="status">Loading…</p>
            }
            @case ('error') {
              <p class="text-ui text-error" role="alert">{{ state.loadError()?.message }}</p>
              <button type="button" class="dude-chip dude-chip-off self-start" (click)="state.load()">Retry</button>
            }
            @default {
              @if (state.sharing(); as sharing) {
                @if (!sharing.enabled || sharing.paused) {
                  <p class="rounded-sm border border-warning p-2 text-ui-sm" data-testid="share-off">
                    <app-status-glyph kind="warning" />
                    {{ sharing.enabled ? 'All sharing is paused' : 'Sharing is off' }}, so no guest or link can open anything until you
                    {{ sharing.enabled ? 'resume it' : 'turn it on' }} in
                    <a routerLink="/settings/savesphere" class="text-accent hover:underline" data-testid="share-off-link">Settings, SaveSphere</a>.
                  </p>
                }
                @if (sharing.viaTunnel) {
                  <p class="text-ui-sm text-text-muted" data-testid="share-tunnel">This Hub is reached through a Cloudflare Tunnel, so Cloudflare can read the traffic.</p>
                }
              }
              @if (subject().options.length > 1) {
                <fieldset class="flex flex-wrap gap-3">
                  <legend class="text-ui-sm font-semibold">What to share</legend>
                  @for (option of subject().options; track option.label; let i = $index) {
                    <label class="flex items-center gap-1 text-ui-sm">
                      <input type="radio" name="share-target" [checked]="state.optionIndex() === i" (change)="choose(i)" />
                      <span>{{ option.label }}</span>
                    </label>
                  }
                </fieldset>
              }
              @if (state.previewStatus() !== 'none') {
                <section aria-label="What this shares now" class="rounded-sm border border-border p-2" data-testid="share-preview">
                  <div class="flex flex-wrap items-center gap-2">
                    <p class="text-ui-sm" role="status">
                      @switch (state.previewStatus()) {
                        @case ('loading') { Counting what matches… }
                        @case ('error') { What matches could not be counted. }
                        @default { {{ previewLine() }} }
                      }
                    </p>
                    <button type="button" class="dude-chip dude-chip-off" (click)="state.refreshPreview()">Refresh</button>
                  </div>
                  @if (state.previewStatus() === 'ready') {
                    <ul class="list-disc pl-4 text-ui-xs text-text-muted">
                      @for (title of state.preview()?.titles ?? []; track $index) {
                        <li class="break-words">{{ title }}</li>
                      }
                    </ul>
                  }
                  <p class="text-ui-xs text-text-muted">New matches are shared automatically. Journal entries, flashcards, vault items and the trash are never shared.</p>
                </section>
              }
              <div class="flex gap-1" role="group" aria-label="How to share">
                <button type="button" class="dude-chip" [class]="tab() === 'people' ? 'dude-chip-on' : 'dude-chip-off'" [attr.aria-pressed]="tab() === 'people'" data-testid="share-tab-people" (click)="tab.set('people')">People</button>
                <button type="button" class="dude-chip" [class]="tab() === 'link' ? 'dude-chip-on' : 'dude-chip-off'" [attr.aria-pressed]="tab() === 'link'" data-testid="share-tab-link" (click)="openLinks()">Public link</button>
              </div>
              @if (tab() === 'people') {
                <app-savesphere-share-people [state]="state" />
              } @else if (links(); as linkState) {
                <app-savesphere-share-links [state]="linkState" />
              }
            }
          }
        </div>
      </section>
    </div>
  `,
})
export class SaveSphereShareDialog implements OnInit {
  readonly subject = input.required<ShareSubject>();
  readonly closed = output<void>();

  private readonly gateway = inject(SAVESPHERE_SHARING)!;
  protected state!: ShareDialogState;
  protected readonly tab = signal<'people' | 'link'>('people');
  /** Made when the tab is first opened, and again for another target. */
  protected readonly links = linkedSignal<number, PublicLinksState | null>({ source: () => this.state?.optionIndex() ?? 0, computation: () => null });
  protected readonly previewLine = computed(() => {
    const preview = this.state.preview();
    return preview === null ? '' : previewText(preview.count, preview.more);
  });

  ngOnInit(): void {
    this.state = new ShareDialogState(this.gateway, this.subject());
    void this.state.load();
  }

  protected openLinks(): void {
    this.tab.set('link');
    if (this.links() !== null) return;
    const linkState = new PublicLinksState(this.gateway, this.state.target(), location.origin);
    this.links.set(linkState);
    void linkState.load();
  }

  protected choose(index: number): void {
    this.tab.set('people');
    void this.state.selectOption(index);
  }
}
