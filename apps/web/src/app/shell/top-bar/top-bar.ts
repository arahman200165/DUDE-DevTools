import { Location, NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { HUB_WEB_BOOT } from '../../core/hub-web/hub-web.types';
import { PageHeaderService } from '../../core/page-header/page-header.service';
import { isGuestTools } from '../../core/platform/guest-tools-flag';
import { ToolRegistryService } from '../../core/registry/tool-registry.service';
import { SAMPLE_CONTEXT } from '../../core/sample-data/sample-context';
import { SAVESPHERE } from '../../core/savesphere/savesphere.token';
import { OfflineBadge } from '../../shared/components/offline-badge/offline-badge';
import { ShortcutHint } from '../../shared/components/shortcut-hint/shortcut-hint';
import { UpdateBadge } from '../../shared/components/update-badge/update-badge';
import { CommandPaletteService } from '../command-palette/command-palette.service';
import { NotificationsBell } from '../notifications/notifications-bell';
import { SaveSphereRemindersBell } from '../savesphere/reminders/savesphere-reminders-bell/savesphere-reminders-bell';
import { SampleSessionBadge } from '../sample-data/sample-session-badge';
import { SyncIndicator } from '../sync-indicator/sync-indicator';
import { navigationApi } from './top-bar-nav';

/** "settings/sync" -> "Settings"; the first path segment, capitalized, hyphens as spaces. */
export function sectionLabel(url: string): string {
  const segment = url.split(/[?#]/)[0].split('/').filter(Boolean)[0];
  if (segment === undefined || segment === 'app') return 'Deck';
  const words = decodeURIComponent(segment).replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The persistent top bar (PD-241): a reserved row above the sidebar and page content, so status never floats over a page's own top-right.
 * It spans the content area only (the sidebar, with the full logo lockup, runs the full window height). Left to right: Back and Forward, the page zone (a registered page header, else the route's title), the
 * search field that opens the command palette, and the status cluster (conditional Sample and Offline chips, then Update, Sync and the bell).
 * Every status item is an existing component that renders nothing where its host does not support it. The bar has no `overflow-hidden` on
 * purpose: the Sample and notifications popovers and a page's own menus open downward over the content.
 */
@Component({
  selector: 'app-top-bar',
  imports: [NgTemplateOutlet, ShortcutHint, OfflineBadge, UpdateBadge, SyncIndicator, NotificationsBell, SaveSphereRemindersBell, SampleSessionBadge],
  templateUrl: './top-bar.html',
})
export class TopBar {
  /** A guest using the tools (32-SS6, PD-278) gets the way back to what was shared with them. */
  protected readonly guestTools = isGuestTools();
  protected readonly sample = inject(SAMPLE_CONTEXT);
  private readonly saveSphere = inject(SAVESPHERE);
  private readonly hubWebBoot = inject(HUB_WEB_BOOT);
  /** Where the structure screens exist, the reminders bell (Milestone 1023) is mounted, lazily. */
  protected readonly showRemindersBell = computed(() =>
    this.saveSphere.available && this.saveSphere.capabilities.structure === true &&
    (this.saveSphere.kind !== 'hub-web' || this.hubWebBoot?.saveSphereReady === true));
  protected readonly palette = inject(CommandPaletteService);
  protected readonly pageHeader = inject(PageHeaderService);
  private readonly connectivity = inject(ConnectivityService);
  private readonly location = inject(Location);
  private readonly router = inject(Router);
  private readonly registry = inject(ToolRegistryService);

  private readonly url = toSignal(this.router.events.pipe(filter((event) => event instanceof NavigationEnd), map(() => this.router.url)), { initialValue: this.router.url });
  private readonly history = signal({ back: true, forward: true });

  /** The narrow-zone badges popover (PD-241): opens on hover, on click (which pins it) and by keyboard; Escape or focus leaving closes it. */
  protected readonly chipsHover = signal(false);
  private readonly chipsPinned = signal(false);
  protected readonly chipsOpen = computed(() => this.chipsHover() || this.chipsPinned());

  protected readonly fallbackTitle = () => {
    const url = this.url();
    return this.registry.getByRoute(url)?.title ?? sectionLabel(url);
  };
  protected readonly canGoBack = () => this.history().back;
  protected readonly canGoForward = () => this.history().forward;

  constructor() {
    const nav = navigationApi();
    if (!nav) return;
    const sync = () => this.history.set({ back: nav.canGoBack, forward: nav.canGoForward });
    sync();
    nav.addEventListener('currententrychange', sync);
    inject(DestroyRef).onDestroy(() => nav.removeEventListener('currententrychange', sync));
  }

  protected offline(): boolean {
    return !this.connectivity.online();
  }

  protected toggleChips(): void {
    this.chipsPinned.update((pinned) => !pinned);
  }

  protected closeChips(): void {
    this.chipsPinned.set(false);
    this.chipsHover.set(false);
  }

  protected chipsFocusOut(event: FocusEvent): void {
    const wrapper = event.currentTarget as HTMLElement;
    if (!(event.relatedTarget instanceof Node) || !wrapper.contains(event.relatedTarget)) this.chipsPinned.set(false);
  }

  protected back(): void {
    this.location.back();
  }

  protected forward(): void {
    this.location.forward();
  }
}
