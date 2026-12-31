import { isNoteLikeItemType } from '@dude-devtools/savesphere';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import {
  METADATA_RESTORE_SENTENCE, RESTORE_SAFETY_SENTENCE, describeComparison, describeEnd, draftOf, groupVersionsByDay, toDiffRows,
} from '../../../core/savesphere/savesphere-history';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { Disclosure } from '../../../shared/components/disclosure/disclosure';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../savesphere-notice/savesphere-notice';

/**
 * The detail's History section (Milestone 873, chunk B; PD-165, PD-166, PD-170), Hub-live only: the open item's versions grouped by day with their kind (idle
 * snapshot, manual snapshot, pre-restore snapshot, metadata revision), a checkbox on each to pick two to compare (one pick compares with the current state), the
 * Hub's line diff with a +/− marker on every changed line, and an inline two-step Restore that says why it is safe (a pre-restore snapshot is written first, so
 * nothing is lost and the restore can itself be undone). Restore is disabled while the item is in the trash. A small settings control sets how long every
 * version, then one per day, are kept (the Hub enforces the floors and its refusals are shown). Nothing loads until the section is opened. Reads and writes
 * only through `SaveSphereStore`; the restore result is announced in this section's own polite live region.
 */
@Component({
  selector: 'app-savesphere-history-panel',
  imports: [Disclosure, StatusGlyph, SaveSphereNotice],
  templateUrl: './savesphere-history-panel.html',
})
export class SaveSphereHistoryPanel {
  protected readonly store = inject(SaveSphereStore);

  protected readonly open = signal(false);
  protected readonly settingsOpen = signal(false);
  /** The version whose Restore is waiting for its second step. */
  protected readonly confirmingId = signal<string | null>(null);
  protected readonly keepAllDraft = signal('');
  protected readonly dailyDraft = signal('');
  protected readonly settingsError = signal<string | null>(null);

  protected readonly groups = computed(() => groupVersionsByDay(this.store.historyVersions(), Date.now()));
  protected readonly selected = computed(() => new Set(this.store.historySelection()));
  protected readonly canRestore = computed(() => this.store.detailEditable());
  protected readonly canName = computed(() => {
    const item = this.store.detailItem();
    return item !== null && isNoteLikeItemType(item.type) && this.canRestore();
  });
  protected readonly nameDraft = signal('');
  protected readonly versionCount = computed(() => this.store.historyVersions().length);
  protected readonly comparison = computed(() => this.store.comparison());
  protected readonly diffRows = computed(() => toDiffRows(this.comparison()?.lines ?? []));
  protected readonly summary = computed(() => {
    const result = this.comparison();
    return result === null ? '' : describeComparison(result);
  });
  protected readonly fromLabel = computed(() => {
    const result = this.comparison();
    return result === null ? '' : describeEnd(result.from);
  });
  protected readonly toLabel = computed(() => {
    const result = this.comparison();
    return result === null ? '' : describeEnd(result.to);
  });
  protected readonly settings = computed(() => this.store.historySettings());

  protected readonly safetySentence = RESTORE_SAFETY_SENTENCE;
  protected readonly metadataSentence = METADATA_RESTORE_SENTENCE;

  constructor() {
    // Opening the section (or opening another item while it is open) loads the first page; an error is retried with its own button, never in a loop.
    effect(() => {
      const wanted = this.open() && this.store.detailItem() !== null && this.store.historyStatus() === 'idle';
      if (wanted) untracked(() => void this.store.loadHistory());
    });
    effect(() => {
      if (this.settingsOpen() && this.store.historySettings().status === 'idle') untracked(() => void this.store.loadHistorySettings());
    });
    effect(() => {
      const data = this.store.historySettings().data;
      if (data === null) return;
      const draft = draftOf(data);
      this.keepAllDraft.set(draft.keepAllDays);
      this.dailyDraft.set(draft.dailyUntilDays);
    });
    // A confirm that points at a version that is gone (another item, a reload) must not linger.
    effect(() => {
      const id = this.confirmingId();
      if (id !== null && !this.store.historyVersions().some((version) => version.id === id)) untracked(() => this.confirmingId.set(null));
    });
  }

  protected async saveNamedVersion(event: Event): Promise<void> {
    event.preventDefault();
    if (await this.store.nameCurrentVersion(this.nameDraft())) this.nameDraft.set('');
  }

  protected askRestore(id: string): void {
    this.store.dismissHistoryNotice();
    this.confirmingId.set(id);
  }

  protected cancelRestore(): void {
    this.confirmingId.set(null);
  }

  protected async confirmRestore(id: string): Promise<void> {
    await this.store.restoreHistoryVersion(id);
    this.confirmingId.set(null);
  }

  /** Whole class strings (not built up), so the Tailwind scan finds every token class. */
  protected rowClass(kind: 'add' | 'remove' | 'same' | 'gap'): string {
    switch (kind) {
      case 'add': return 'bg-success/10 text-success';
      case 'remove': return 'bg-error/10 text-error';
      case 'gap': return 'italic text-text-muted';
      default: return 'text-text-muted';
    }
  }

  protected isMetadata(id: string): boolean {
    return id.startsWith('meta.');
  }

  protected input(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected async saveSettings(): Promise<void> {
    this.settingsError.set(null);
    this.settingsError.set(await this.store.saveHistorySettings({ keepAllDays: this.keepAllDraft(), dailyUntilDays: this.dailyDraft() }));
  }
}
