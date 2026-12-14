import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { journalTitle, type JournalPeriod } from '@dude-devtools/savesphere';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereEditor } from '../../editor/savesphere-editor';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { entryTitle, journalLink, resolveJournalRoute, yearsAgoLabel, type JournalTarget } from '../journal-model';
import { SaveSphereJournalStore } from '../journal.store';
import { SaveSphereJournalCalendar } from '../savesphere-journal-calendar/savesphere-journal-calendar';

/**
 * `/savesphere/journal[/:period/:date]` (32-SS5, Milestone 1017; PD-249): the journal. A header with Previous, Today and Next, a day/week toggle and the entry's title; the entry's note body in the existing
 * SaveSphere editor (embedded here, in its own deferred chunk, rather than navigating to the item page: the detail page only mounts the editor for notes and bookmarks); a month picker with a dot on days that have an
 * entry; and "On this day" for earlier years. The URL is the state: every move navigates, so entries can be linked, and the bare route opens today's entry (made on the Hub if it is missing, with the type's template
 * written into the empty body while online). Nothing is ever added to the body automatically beyond that template. The route is lazy and exists only on Hub web.
 */
@Component({
  selector: 'app-savesphere-journal-page',
  imports: [RouterLink, StatusGlyph, SaveSphereNotice, SaveSphereEditor, SaveSphereJournalCalendar],
  templateUrl: './savesphere-journal-page.html',
})
export class SaveSphereJournalPage {
  protected readonly store = inject(SaveSphereJournalStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  /** The route did not name a real entry. */
  protected readonly invalidLink = signal(false);
  protected readonly title = computed(() => {
    const target = this.store.target();
    return target === null ? 'Journal' : entryTitle(target);
  });
  protected readonly selected = computed<JournalTarget>(() => this.store.target() ?? { period: 'day', date: this.store.today() });
  protected readonly unit = computed<'day' | 'week'>(() => this.store.target()?.period ?? 'day');
  protected readonly onThisDayRows = computed(() => this.store.onThisDay().map((entry) => ({ ...entry, title: journalTitle('day', entry.date), ago: yearsAgoLabel(entry.yearsAgo), link: journalLink('day', entry.date) })));

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const target = resolveJournalRoute(params.get('period'), params.get('date'), this.store.today());
      this.invalidLink.set(target === null);
      if (target !== null) void this.store.open(target.period, target.date);
    });
    void this.store.loadOnThisDay();
  }

  protected go(target: JournalTarget | null): void {
    if (target !== null) void this.router.navigate(journalLink(target.period, target.date));
  }

  protected today(): void {
    this.go({ period: 'day', date: this.store.today() });
  }

  protected setPeriod(period: JournalPeriod): void {
    this.go(this.store.otherPeriod(period));
  }

  protected openDay(date: string): void {
    this.go({ period: 'day', date });
  }

  protected openWeek(date: string): void {
    this.go({ period: 'week', date });
  }
}
