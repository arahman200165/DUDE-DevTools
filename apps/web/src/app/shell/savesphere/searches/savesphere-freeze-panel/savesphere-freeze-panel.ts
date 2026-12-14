import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { FREEZE_EXPLAIN, freezeResultText, freezeRows, freezeView, undoResultText } from '../searches-model';
import { SaveSphereSearchesStore } from '../searches.store';

/**
 * "Freeze into a normal collection" (32-SS5, Milestone 1013; PD-246; the Destructive-Action Contract): two steps. Pressing Preview asks the Hub what the freeze would do and changes NOTHING; the preview says how many
 * items would become members, how many trashed ones are skipped and whether the list is cut at 5,000. Only then can Freeze be pressed, and it sends the SAME collection (frozen at preview time) with the preview's
 * single-use token. Freeze is disabled unless a preview is fresh (under 60 seconds, counted on this page; the countdown is shown) and there is something to freeze. Neither button is focused when the panel opens, and
 * there is no shortcut. The freeze is one undoable revision: the result offers Undo, which puts the smart collection back. State machine: `confirm-flow.ts`; the words: `searches-model.ts`.
 */
@Component({
  selector: 'app-savesphere-freeze-panel',
  imports: [StatusGlyph],
  templateUrl: './savesphere-freeze-panel.html',
})
export class SaveSphereFreezePanel {
  protected readonly store = inject(SaveSphereSearchesStore);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  readonly collectionId = input.required<string>();
  readonly closed = output<void>();

  protected readonly now = signal(Date.now());
  protected readonly flow = this.store.freezeFlow;
  protected readonly view = computed(() => freezeView(this.flow(), this.now()));
  protected readonly preview = computed(() => this.flow().preview);
  protected readonly rows = computed(() => (this.preview() === null ? [] : freezeRows(this.preview()!)));
  protected readonly empty = computed(() => this.preview() !== null && this.preview()!.summary.members === 0);
  protected readonly working = computed(() => this.flow().phase === 'previewing' || this.flow().phase === 'applying');
  protected readonly explain = FREEZE_EXPLAIN;
  /** A collection that is no longer smart (already frozen) has nothing to preview. */
  protected readonly isSmart = computed(() => this.store.smartIds().has(this.collectionId()));
  protected readonly outcome = computed(() => {
    const outcome = this.store.freezeOutcome();
    return outcome !== null && outcome.collectionId === this.collectionId() ? outcome : null;
  });
  protected readonly resultText = computed(() => (this.outcome() === null || this.outcome()!.undone !== null ? '' : freezeResultText(this.outcome()!)));
  protected readonly undoneText = computed(() => {
    const undone = this.outcome()?.undone;
    return undone === null || undone === undefined ? '' : undoResultText(undone.removed);
  });
  protected readonly undoError = signal<string | null>(null);
  protected readonly confirmLabel = computed(() => {
    const members = this.preview()?.summary.members ?? 0;
    return this.flow().phase === 'applying' ? 'Freezing…' : `Freeze ${members.toLocaleString('en-US')} item${members === 1 ? '' : 's'}`;
  });

  constructor() {
    // A fresh panel never inherits another collection's preview.
    effect(() => {
      const id = this.collectionId();
      untracked(() => {
        if (this.flow().request !== null && this.flow().request!.collectionId !== id) this.store.closeFreeze();
      });
    });
    effect((onCleanup) => {
      if (this.flow().phase !== 'ready') return;
      const timer = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(timer));
    });
    // A preview that arrives announces itself and moves focus to the heading (never to the Freeze button).
    effect(() => {
      if (this.flow().phase === 'ready') untracked(() => afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector }));
    });
  }

  protected previewNow(): void {
    this.now.set(Date.now());
    this.undoError.set(null);
    void this.store.previewFreeze(this.collectionId());
  }

  protected confirm(): void {
    this.now.set(Date.now());
    void this.store.confirmFreeze();
  }

  protected async undo(): Promise<void> {
    this.undoError.set(await this.store.undoFreeze());
  }

  protected close(): void {
    this.store.closeFreeze();
    this.closed.emit();
  }
}
