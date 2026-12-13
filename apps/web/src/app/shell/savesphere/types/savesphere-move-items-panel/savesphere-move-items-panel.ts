import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { canConfirm } from '../confirm-flow';
import { NO_MOVE_TARGET, moveAcknowledgementText, moveNeedsAcknowledgement, moveNotes, moveResultText, moveRows } from '../move-model';
import { SaveSphereStructureStore } from '../structure.store';
import { moveTargets } from '../type-model';

/**
 * "Move items to type" (32-SS5, Milestone 1009; PD-243; the Destructive-Action Contract): two steps. Choosing the target type and pressing Preview asks the Hub what the move would do and writes NOTHING; the
 * preview lists the items moved, the values that stay and the values removed. Only then can Move be pressed, and it sends the SAME selection (frozen at preview time) with the preview's single-use token. Move
 * is disabled unless a preview of exactly this selection and target is fresh (under 60 seconds) and, where values are removed, the acknowledgement is ticked. The move is one undoable bulk revision. The same
 * panel serves the Types page (every item of a type) and a bulk selection (`itemIds`). State machine: `confirm-flow.ts`.
 */
@Component({
  selector: 'app-savesphere-move-items-panel',
  imports: [StatusGlyph],
  templateUrl: './savesphere-move-items-panel.html',
})
export class SaveSphereMoveItemsPanel {
  protected readonly store = inject(SaveSphereStructureStore);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  /** The type the items are in now. */
  readonly fromTypeId = input.required<string>();
  /** The selected items; absent: every live item of the type (the Hub takes at most 500 per request). */
  readonly itemIds = input<readonly string[] | undefined>(undefined);
  readonly closed = output<void>();

  private readonly chosen = signal('');
  protected readonly now = signal(Date.now());

  protected readonly flow = this.store.moveFlow;
  protected readonly targets = computed(() => moveTargets(this.store.types(), this.fromTypeId()));
  protected readonly fromName = computed(() => this.store.types().find((type) => type.id === this.fromTypeId())?.name ?? '');
  protected readonly target = computed(() => (this.targets().some((type) => type.id === this.chosen()) ? this.chosen() : this.targets()[0]?.id ?? ''));
  protected readonly noTarget = NO_MOVE_TARGET;
  protected readonly summary = computed(() => this.flow().preview?.summary ?? null);
  protected readonly rows = computed(() => (this.summary() === null ? [] : moveRows(this.summary()!)));
  protected readonly notes = computed(() => (this.summary() === null ? [] : moveNotes(this.summary()!)));
  protected readonly needsAck = computed(() => (this.summary() === null ? false : moveNeedsAcknowledgement(this.summary()!)));
  protected readonly acknowledgement = computed(() => (this.summary() === null ? '' : moveAcknowledgementText(this.summary()!)));
  protected readonly resultText = computed(() => (this.flow().result === null ? '' : moveResultText(this.flow().result!)));
  protected readonly working = computed(() => this.flow().phase === 'previewing' || this.flow().phase === 'applying');
  protected readonly confirmable = computed(() => canConfirm(this.flow(), this.now(), this.needsAck()));
  protected readonly selectionText = computed(() => {
    const ids = this.itemIds();
    return ids === undefined ? 'every item of this type' : `${ids.length} selected item${ids.length === 1 ? '' : 's'}`;
  });

  constructor() {
    // The targets are the loaded types of the same base kind.
    this.store.ensureLoaded();
    // A fresh panel never inherits another selection's preview.
    effect(() => {
      this.fromTypeId();
      this.itemIds();
      untracked(() => this.store.closeMove());
    });
    effect((onCleanup) => {
      if (this.flow().phase !== 'ready') return;
      const timer = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(timer));
    });
    effect(() => {
      if (this.flow().phase === 'ready') untracked(() => afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector }));
    });
  }

  protected onTarget(event: Event): void {
    this.chosen.set((event.target as HTMLSelectElement).value);
    // A different target is a different request: an earlier preview no longer describes it.
    this.store.closeMove();
  }

  protected preview(): void {
    if (this.target() === '') return;
    this.now.set(Date.now());
    const itemIds = this.itemIds();
    void this.store.previewMove({ fromTypeId: this.fromTypeId(), toTypeId: this.target(), ...(itemIds === undefined ? {} : { itemIds }) });
  }

  protected acknowledge(event: Event): void {
    this.store.acknowledgeMove((event.target as HTMLInputElement).checked);
  }

  protected confirm(): void {
    this.now.set(Date.now());
    void this.store.confirmMove();
  }

  protected close(): void {
    this.store.closeMove();
    this.closed.emit();
  }
}
