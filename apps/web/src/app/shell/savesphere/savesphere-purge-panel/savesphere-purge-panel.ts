import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, untracked, viewChild } from '@angular/core';
import {
  BACKUP_SENTENCE, DESKTOP_SYNC_SENTENCE, PERMANENT_SENTENCE, STEP_UP_SENTENCE, acknowledgementLabel, confirmButtonLabel, describeTrashSummary, previewNotes, previewRows, previewTitle, purgePhrase, typedConfirmationLabel,
} from '../../../core/savesphere/savesphere-purge';
import { SaveSphereTrashStore } from '../../../core/savesphere/savesphere-trash.store';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../savesphere-notice/savesphere-notice';

/**
 * The Trash view's header and the permanent-purge panel (Milestone 874; PD-167, Destructive-Action Contract). The header says how many items the trash holds and how
 * many are past the 30-day limit, with a "Purge N eligible..." button. Opening a purge (that button, or a row's Delete permanently...) only asks the Hub for a
 * preview. The preview panel then lists what would be removed (items, attachments, stored size, files freed, links), says in words that deletion is permanent and that
 * backups keep the data until their retention expires, and needs an explicit "I understand" tick before the delete button works; the owner password may be asked for
 * on top (the shared step-up prompt). The result and every refusal are announced in the panel's polite live region. Reads and writes only through the trash store.
 */
@Component({
  selector: 'app-savesphere-purge-panel',
  imports: [StatusGlyph, SaveSphereNotice],
  templateUrl: './savesphere-purge-panel.html',
})
export class SaveSpherePurgePanel {
  protected readonly trash = inject(SaveSphereTrashStore);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  protected readonly flow = this.trash.flow;
  protected readonly summaryText = computed(() => {
    const data = this.trash.summary().data;
    return data === null ? null : describeTrashSummary(data);
  });
  protected readonly eligibleCount = computed(() => this.trash.summary().data?.purgeEligible ?? 0);
  protected readonly preview = computed(() => this.flow().preview?.summary ?? null);
  protected readonly rows = computed(() => {
    const summary = this.preview();
    return summary === null ? [] : previewRows(summary);
  });
  protected readonly notes = computed(() => {
    const summary = this.preview();
    return summary === null ? [] : previewNotes(summary);
  });
  protected readonly title = computed(() => {
    const summary = this.preview();
    return summary === null ? 'Delete permanently' : previewTitle(summary);
  });
  protected readonly itemCount = computed(() => this.preview()?.items ?? 0);
  protected readonly acknowledgement = computed(() => acknowledgementLabel(this.itemCount()));
  protected readonly confirmLabel = computed(() => confirmButtonLabel(this.itemCount()));
  protected readonly expiresAt = computed(() => {
    const iso = this.flow().preview?.expiresAt;
    const at = iso === undefined ? Number.NaN : Date.parse(iso);
    return Number.isNaN(at) ? null : new Date(at).toLocaleTimeString();
  });

  /** The desktop's confirmation (Milestone 1044): `typed`, so a phrase for more than one item and only the explicit button for exactly one; otherwise the Hub web tick. */
  protected readonly typedMode = this.trash.confirmation === 'typed';
  protected readonly phrase = computed(() => purgePhrase(this.itemCount()));
  protected readonly typedLabel = computed(() => typedConfirmationLabel(this.itemCount()));
  protected readonly typedValue = computed(() => this.flow().typed);
  protected readonly desktopSync = DESKTOP_SYNC_SENTENCE;

  protected readonly permanent = PERMANENT_SENTENCE;
  protected readonly backups = BACKUP_SENTENCE;
  protected readonly stepUp = STEP_UP_SENTENCE;

  constructor() {
    // Opening the panel moves focus to its heading so a keyboard or screen-reader user lands on what was asked for.
    effect(() => {
      const opened = this.trash.open();
      if (opened) untracked(() => afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector }));
    });
  }

  protected purgeEligible(): void {
    void this.trash.startPurge({ mode: 'eligible' });
  }

  protected typeConfirmation(event: Event): void {
    this.trash.setTyped((event.target as HTMLInputElement).value);
  }

  protected acknowledge(event: Event): void {
    this.trash.setAcknowledged((event.target as HTMLInputElement).checked);
  }
}
