import { Component, computed, effect, inject, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { HOME_LIMIT, type SaveSphereHomeSectionId, RESURFACED_PLACEHOLDER } from '../../../core/savesphere/savesphere-home';
import { SaveSphereHomeStore } from '../../../core/savesphere/savesphere-home.store';
import { HOME_INBOX_EMPTY_MESSAGE, HOME_INBOX_UNAVAILABLE_MESSAGE, SaveSphereHomeInboxStore } from '../../../core/savesphere/savesphere-home-inbox.store';
import { badgeLabel, badgeText, toInboxRow } from '../../../core/savesphere/savesphere-inbox';
import { DashboardPanel } from '../../../shared/components/dashboard-panel/dashboard-panel';
import { PANEL_CONTEXT, panelNumber } from '../../../shared/models/panel-context.model';
import { SaveSphereCaptureBox } from '../savesphere-capture-box/savesphere-capture-box';
import { SaveSphereHomeSection } from './savesphere-home-section';

/** Shared by the three data panels: loads its section when it mounts and again when `limit` changes, reads it through `SaveSphereHomeStore`, never the port. */
abstract class SaveSphereHomeDataPanel {
  private readonly context = inject(PANEL_CONTEXT, { optional: true });
  protected readonly store = inject(SaveSphereHomeStore);
  protected abstract readonly sectionId: SaveSphereHomeSectionId;
  protected abstract readonly heading: string;

  protected limit(): number {
    return panelNumber(this.context, 'limit', HOME_LIMIT.default);
  }

  protected readonly reload = () => void this.store.load(this.sectionId, this.limit());

  constructor() {
    effect(() => {
      const limit = this.limit();
      untracked(() => void this.store.load(this.sectionId, limit));
    });
  }
}

const SECTION_TEMPLATE = `<app-savesphere-home-section [id]="sectionId" [title]="heading" [section]="store.section(sectionId)()" [limit]="limit()" (retry)="reload()" />`;

@Component({ selector: 'app-savesphere-recent-panel', imports: [SaveSphereHomeSection], template: SECTION_TEMPLATE })
export class SaveSphereRecentPanel extends SaveSphereHomeDataPanel {
  protected readonly sectionId = 'recent';
  protected readonly heading = 'Recent notes';
}

@Component({ selector: 'app-savesphere-pinned-panel', imports: [SaveSphereHomeSection], template: SECTION_TEMPLATE })
export class SaveSpherePinnedPanel extends SaveSphereHomeDataPanel {
  protected readonly sectionId = 'pinned';
  protected readonly heading = 'Pinned notes';
}

@Component({ selector: 'app-savesphere-needs-review-panel', imports: [SaveSphereHomeSection], template: SECTION_TEMPLATE })
export class SaveSphereNeedsReviewPanel extends SaveSphereHomeDataPanel {
  protected readonly sectionId = 'review';
  protected readonly heading = 'Needs review';
}

/** Honest placeholder (PD-160): resurfacing arrives with 32-SS5 Track D (PD-259), so this panel says so and reads nothing. The Reminders panel is real since Milestone 1023 (`savesphere-structure-panels.ts`). */
@Component({
  selector: 'app-savesphere-resurfaced-panel',
  imports: [DashboardPanel],
  template: `<app-dashboard-panel title="Resurfaced" [empty]="true"><p panelEmpty class="text-ui text-text-muted">{{ message }}</p></app-dashboard-panel>`,
})
export class SaveSphereResurfacedPanel {
  protected readonly message = RESURFACED_PLACEHOLDER;
}

/** Quick capture (32-SS3, Milestone 899 part B; PD-188): the capture box on Home. Loaded lazily by the panel framework (`deferUntilVisible`), so the box and its store stay out of the main bundle. */
@Component({
  selector: 'app-savesphere-capture-panel',
  imports: [DashboardPanel, SaveSphereCaptureBox],
  template: `<app-dashboard-panel title="Quick capture"><app-capture-box /></app-dashboard-panel>`,
})
export class SaveSphereCapturePanel {}

/** Inbox (Milestone 899 part B): how many untriaged items there are and the latest few, with a link to the inbox. Reads through `SaveSphereHomeInboxStore`, never the port. */
@Component({
  selector: 'app-savesphere-inbox-panel',
  imports: [DashboardPanel, RouterLink],
  template: `
    <app-dashboard-panel
      title="Inbox"
      [loading]="view().state === 'loading'"
      [empty]="view().state !== 'rows' && view().state !== 'loading'"
      [itemCount]="view().state === 'rows' || view().state === 'empty' ? view().total : undefined"
    >
      @if (view().state === 'rows') {
        <p class="text-ui-xs text-text-muted" data-testid="savesphere-inbox-panel-count">{{ view().countLabel }}</p>
        <ul class="divide-y divide-border" aria-label="Latest inbox items">
          @for (row of view().rows; track row.id) {
            <li class="flex items-baseline gap-1.5 py-1" [attr.data-item-id]="row.id">
              <a
                [routerLink]="['/savesphere', row.id]"
                class="min-w-0 flex-1 truncate text-ui text-text hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >{{ row.title }}</a>
              <span class="shrink-0 text-ui-xs text-text-muted">{{ row.typeLabel }}</span>
              <span class="shrink-0 text-ui-xs text-text-muted" [attr.title]="row.capturedIso">{{ row.captured }}</span>
            </li>
          }
        </ul>
        <a routerLink="/savesphere/inbox" class="mt-1 inline-block text-ui-xs text-accent hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">Open the inbox</a>
      }
      <ng-container panelEmpty>
        <p class="text-ui text-text-muted" [attr.role]="view().state === 'error' ? 'alert' : null">{{ view().message }}</p>
        @if (view().state === 'error') {
          <button type="button" class="dude-chip dude-chip-off" (click)="reload()">Retry</button>
        }
      </ng-container>
    </app-dashboard-panel>
  `,
})
export class SaveSphereInboxPanel {
  private readonly context = inject(PANEL_CONTEXT, { optional: true });
  private readonly store = inject(SaveSphereHomeInboxStore);

  protected readonly view = computed(() => {
    const { status, count, entries, error } = this.store.inbox();
    const total = count.total;
    switch (status) {
      case 'unavailable':
        return { state: 'unavailable' as const, message: HOME_INBOX_UNAVAILABLE_MESSAGE, rows: [], total: 0, countLabel: '' };
      case 'error':
        return { state: 'error' as const, message: error?.message ?? 'The inbox could not be loaded.', rows: [], total: 0, countLabel: '' };
      case 'idle':
      case 'loading':
        if (entries.length === 0) return { state: 'loading' as const, message: '', rows: [], total: 0, countLabel: '' };
    }
    if (entries.length === 0) return { state: 'empty' as const, message: HOME_INBOX_EMPTY_MESSAGE, rows: [], total: 0, countLabel: '' };
    const now = Date.now();
    return { state: 'rows' as const, message: '', rows: entries.map((entry) => toInboxRow(entry, now)), total, countLabel: `${badgeText(total)} - ${badgeLabel(total)}` };
  });

  protected readonly reload = () => void this.store.load(this.limit());

  private limit(): number {
    return panelNumber(this.context, 'limit', HOME_LIMIT.default);
  }

  constructor() {
    effect(() => {
      const limit = this.limit();
      untracked(() => void this.store.load(limit));
    });
  }
}
