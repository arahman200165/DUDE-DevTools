import { Component, DestroyRef, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DashboardPanel } from '../../../shared/components/dashboard-panel/dashboard-panel';
import { watchWhileVisible } from '../home-panels/home-refresh';
import { SaveSphereResurfaceStore } from './resurface.store';
import { SaveSphereResurfaceList } from './savesphere-resurface-list';

const LINK = 'text-ui-xs text-accent hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent';

/**
 * The Resurfaced Home panel (32-SS5, Milestone 1038; PD-160, PD-259): what SaveSphere brings back today, grouped by rule with the reason, Open, Dismiss, Snooze and Never (with Undo), the first rows only, and a link
 * to the Review list. When nothing resurfaces it says why (the engine's closed reason) and links to the settings. Lazy; read again on focus and every 60 seconds while visible. Reads through the store only.
 */
@Component({
  selector: 'app-savesphere-resurfaced-panel',
  imports: [DashboardPanel, RouterLink, SaveSphereResurfaceList],
  template: `
    <app-dashboard-panel
      title="Resurfaced"
      [loading]="store.homeView().state === 'loading'"
      [empty]="store.homeView().state !== 'rows' && store.homeView().state !== 'loading'"
      [itemCount]="store.homeView().state === 'rows' ? store.homeView().total : undefined"
    >
      @if (store.homeView().state === 'rows') {
        <app-savesphere-resurface-list [view]="store.homeView()" />
        <a routerLink="/savesphere/resurfaced" [class]="'mt-1 inline-block ' + link" data-testid="savesphere-resurfaced-review-link">Review list</a>
      }
      <ng-container panelEmpty>
        <p class="text-ui text-text-muted" [attr.role]="store.homeView().state === 'error' ? 'alert' : null" data-testid="savesphere-resurfaced-panel-message">{{ store.homeView().message }}</p>
        @if (store.homeView().state === 'error') {
          <button type="button" class="dude-chip dude-chip-off" (click)="store.load('home')">Retry</button>
        }
        @if (store.homeView().state === 'empty') {
          <a routerLink="/savesphere/resurfaced" fragment="settings" [class]="link" data-testid="savesphere-resurfaced-settings-link">Resurfacing settings</a>
        }
      </ng-container>
    </app-dashboard-panel>
  `,
})
export class SaveSphereResurfacedPanel {
  protected readonly store = inject(SaveSphereResurfaceStore);
  protected readonly link = LINK;

  constructor() {
    void this.store.load('home');
    const stop = watchWhileVisible(() => void this.store.load('home'));
    inject(DestroyRef).onDestroy(stop);
  }
}
