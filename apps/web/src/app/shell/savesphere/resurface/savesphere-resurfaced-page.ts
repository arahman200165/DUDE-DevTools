import { Component, DestroyRef, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { watchWhileVisible } from '../home-panels/home-refresh';
import { SaveSphereResurfaceStore } from './resurface.store';
import { SaveSphereResurfaceList } from './savesphere-resurface-list';
import { SaveSphereResurfaceSettingsForm } from './savesphere-resurface-settings-form';

/**
 * `/savesphere/resurfaced` (32-SS5, Milestone 1038; PD-160, PD-259): the Review list. The same rule engine as the Home panel without the daily limits, so everything that is due is here ("N more" past 50, with Show
 * all), each item with its reason, Open, Dismiss, Snooze and Never, and the resurfacing settings below. Lazy; Hub web and a desktop with a replica. (The flashcard review lives at `/savesphere/review`.)
 */
@Component({
  selector: 'app-savesphere-resurfaced-page',
  imports: [RouterLink, SaveSphereResurfaceList, SaveSphereResurfaceSettingsForm],
  template: `
    <section class="flex h-full flex-col" aria-labelledby="savesphere-resurfaced-title" data-testid="savesphere-resurfaced-page">
      <header class="border-b-2 border-border px-3 py-2">
        <a routerLink="/savesphere" class="text-ui-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">&larr; All items</a>
        <h1 id="savesphere-resurfaced-title" class="text-sm font-semibold tracking-wide text-text">Resurfaced: Review list</h1>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        @switch (store.reviewView().state) {
          @case ('loading') { <p class="text-ui text-text-muted" role="status">Loading…</p> }
          @case ('unavailable') { <p class="text-ui text-text-muted" data-testid="savesphere-resurfaced-message">{{ store.reviewView().message }}</p> }
          @case ('error') {
            <p class="text-ui text-error" role="alert" data-testid="savesphere-resurfaced-message">{{ store.reviewView().message }}</p>
            <button type="button" class="dude-chip dude-chip-off" (click)="store.load('review')">Retry</button>
          }
          @case ('empty') {
            <p class="text-ui text-text-muted" data-testid="savesphere-resurfaced-message">{{ store.reviewView().message }}</p>
          }
          @default { <app-savesphere-resurface-list [view]="store.reviewView()" [showAll]="true" /> }
        }
        <div class="mt-4 border-t-2 border-border pt-2">
          <app-savesphere-resurface-settings-form />
        </div>
      </div>
    </section>
  `,
})
export class SaveSphereResurfacedPage {
  protected readonly store = inject(SaveSphereResurfaceStore);

  constructor() {
    void this.store.load('review');
    const stop = watchWhileVisible(() => void this.store.load('review'));
    inject(DestroyRef).onDestroy(stop);
  }
}
