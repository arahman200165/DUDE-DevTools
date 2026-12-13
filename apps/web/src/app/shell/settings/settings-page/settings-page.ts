import { Component, ElementRef, Type, afterRenderEffect, computed, effect, inject, signal, viewChild } from '@angular/core';
import { OpenInDesktop } from '../../../shared/components/open-in-desktop/open-in-desktop';
import { DudeDeepLink } from "@dude-devtools/domain/core/deep-link/deep-link.model";
import { NgComponentOutlet, NgTemplateOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { map } from 'rxjs';
import { PlatformService } from '../../../core/platform/platform.service';
import { ContributedSettingsSection, ToolRegistryService } from '../../../core/registry/tool-registry.service';
import { CORE_SETTINGS_SECTIONS, CoreSettingsSection, DEFAULT_SETTINGS_SECTION_ID, settingsSectionAvailability } from '../settings-sections';
import type { HostKind } from '../../../core/platform/host-kind';
import { SAMPLE_CONTEXT } from '../../../core/sample-data/sample-context';
import { SampleDataPreference } from '../../../core/sample-data/sample-preference';
import { PageHeaderEntry } from '../../../shared/components/page-header/page-header';

interface NavItem {
  readonly key: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly link: string;
  readonly keywords: readonly string[];
  readonly hosts: readonly HostKind[] | undefined;
  readonly load: () => Promise<unknown>;
}

const toCoreItem = (section: CoreSettingsSection): NavItem => ({
  key: section.id,
  title: section.title,
  link: `/settings/${section.id}`,
  keywords: section.keywords,
  hosts: section.hosts,
  load: section.load,
});

const toToolItem = (section: ContributedSettingsSection): NavItem => ({
  key: `tools/${section.toolId}`,
  title: section.toolTitle,
  subtitle: section.title,
  link: `/settings/tools/${section.toolId}`,
  keywords: [section.title, ...(section.keywords ?? [])],
  hosts: section.desktopOnly ? ['desktop'] : undefined,
  load: section.load,
});

export function matchesSettingsFilter(item: Pick<NavItem, 'title' | 'subtitle' | 'keywords'>, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [item.title, item.subtitle ?? '', ...item.keywords].some((text) => text.toLowerCase().includes(needle));
}

/**
 * The Settings shell destination (`/settings/:section`, `/settings/tools/:toolId`) — sanctioned
 * shell exception #8 (see shell/AGENTS.md). Core sections are hand-listed app-level panels; the
 * "Tools" group is generated from manifests' `settingsSection` declarations, so a tool adds its own
 * settings without touching this directory. On the web build desktop-only sections stay listed
 * (with a "Desktop" badge) but render an explainer instead of their controls.
 */
@Component({
  selector: 'app-settings-page',
  imports: [PageHeaderEntry, NgComponentOutlet, NgTemplateOutlet, RouterLink, RouterLinkActive, OpenInDesktop],
  templateUrl: './settings-page.html',
})
export class SettingsPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly registry = inject(ToolRegistryService);
  protected readonly platform = inject(PlatformService);
  private readonly sample = inject(SAMPLE_CONTEXT);
  private readonly sampleData = inject(SampleDataPreference);

  protected readonly filter = signal('');
  private readonly availableHere = (item: NavItem): boolean => settingsSectionAvailability(item.hosts, this.platform.hostKind) !== 'hidden';
  private readonly coreItems = computed(() => CORE_SETTINGS_SECTIONS.map(toCoreItem).filter(this.availableHere).filter(({ key }) => {
    if (this.sample) return ['general', 'appearance', 'home-layout'].includes(key);
    return key !== 'sample-data' || this.sampleData.enabled();
  }));
  protected readonly toolItems = this.registry.settingsSections().map(toToolItem).filter(this.availableHere);

  protected readonly visibleCoreItems = computed(() => this.coreItems().filter((item) => matchesSettingsFilter(item, this.filter())));
  protected readonly visibleToolItems = computed(() => this.toolItems.filter((item) => matchesSettingsFilter(item, this.filter())));

  private readonly activeKey = toSignal(
    this.route.paramMap.pipe(
      map((params) => (params.has('toolId') ? `tools/${params.get('toolId')}` : (params.get('section') ?? DEFAULT_SETTINGS_SECTION_ID))),
    ),
    { initialValue: DEFAULT_SETTINGS_SECTION_ID },
  );

  protected readonly active = computed(() => [...this.coreItems(), ...this.toolItems].find((item) => item.key === this.activeKey()));
  protected readonly unavailableHere = computed(() => this.isDimmed(this.active()));
  /** "Configure this in Desktop DUDE-DevTools" from a desktop-only explainer (Phase 26 Item 8). Tool sections open Settings' root. */
  protected readonly desktopLink = computed<DudeDeepLink>(() => {
    const key = this.activeKey();
    return key.includes('/') ? { action: 'open', target: 'settings' } : { action: 'open', target: 'settings', section: key };
  });
  protected readonly component = signal<Type<unknown> | null>(null);

  private readonly content = viewChild<ElementRef<HTMLElement>>('content');

  constructor() {
    // An unknown section id falls back to General rather than rendering an empty page.
    effect(() => {
      if (!this.active()) void this.router.navigate(['/settings', DEFAULT_SETTINGS_SECTION_ID], { replaceUrl: true });
    });

    effect(() => {
      const item = this.active();
      const unavailable = this.unavailableHere();
      this.component.set(null);
      if (!item || unavailable) return;
      void item.load().then((component) => {
        if (this.active() === item) this.component.set(component as Type<unknown>);
      });
    });

    // Highlight the rows in the open section whose text matches the filter.
    afterRenderEffect(() => {
      const needle = this.filter().trim().toLowerCase();
      this.component();
      const host = this.content()?.nativeElement;
      if (!host) return;
      for (const row of Array.from(host.querySelectorAll<HTMLElement>('[data-setting]'))) {
        const match = needle !== '' && (row.textContent ?? '').toLowerCase().includes(needle);
        row.classList.toggle('ring-1', match);
        row.classList.toggle('ring-accent', match);
        row.classList.toggle('rounded-sm', match);
      }
    });
  }

  protected isDimmed(item: NavItem | undefined): boolean {
    return item !== undefined && settingsSectionAvailability(item.hosts, this.platform.hostKind) === 'desktop-only';
  }

  protected onFilterInput(event: Event): void {
    this.filter.set((event.target as HTMLInputElement).value);
  }
}
