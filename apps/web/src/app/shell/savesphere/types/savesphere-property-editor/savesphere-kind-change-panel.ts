import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import type { SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';
import type { PropertyDefKind } from '@dude-devtools/savesphere';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { canConfirm } from '../confirm-flow';
import {
  CONVERTIBLE_KINDS, OUTCOME_LABELS, acknowledgementText, kindChangeNotes, kindChangeResultText, kindChangeRows, losesValues, sampleText,
} from '../kind-change-model';
import { PROPERTY_KIND_LABELS, newDraft } from '../property-model';
import { SaveSphereStructureStore } from '../structure.store';

/**
 * The two-step property kind change (32-SS5, Milestone 1009; PD-244; the Destructive-Action Contract): choose the new kind, then PREVIEW, which writes nothing and shows how many values convert exactly, are kept
 * with information lost and are removed, with samples; then an explicit Confirm sends the SAME request with the preview's single-use token. Opening the panel or choosing a kind never changes anything; the
 * Confirm button is disabled unless a preview of exactly this request has arrived, is under 60 seconds old and, where values are lost, the acknowledgement is ticked. The state machine is `confirm-flow.ts`.
 */
@Component({
  selector: 'app-savesphere-kind-change-panel',
  imports: [StatusGlyph],
  templateUrl: './savesphere-kind-change-panel.html',
})
export class SaveSphereKindChangePanel {
  protected readonly store = inject(SaveSphereStructureStore);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  readonly def = input.required<SaveSpherePropertyDef>();
  readonly closed = output<void>();

  private readonly chosenKind = signal<PropertyDefKind | null>(null);
  protected readonly includeTime = signal(false);
  protected readonly targetTypeId = signal('');
  protected readonly now = signal(Date.now());

  protected readonly flow = this.store.kindFlow;
  protected readonly kinds = computed(() => CONVERTIBLE_KINDS.filter((kind) => kind !== this.def().kind));
  protected readonly targetKind = computed<PropertyDefKind>(() => this.chosenKind() ?? this.kinds()[0] ?? 'text');
  protected readonly kindLabels = PROPERTY_KIND_LABELS;
  protected readonly outcomeLabels = OUTCOME_LABELS;
  protected readonly summary = computed(() => this.flow().preview?.summary ?? null);
  protected readonly rows = computed(() => (this.summary() === null ? [] : kindChangeRows(this.summary()!)));
  protected readonly notes = computed(() => (this.summary() === null ? [] : kindChangeNotes(this.summary()!)));
  protected readonly lossy = computed(() => (this.summary() === null ? false : losesValues(this.summary()!)));
  protected readonly acknowledgement = computed(() => (this.summary() === null ? '' : acknowledgementText(this.summary()!)));
  protected readonly resultText = computed(() => (this.flow().result === null ? '' : kindChangeResultText(this.flow().result!)));
  protected readonly working = computed(() => this.flow().phase === 'previewing' || this.flow().phase === 'applying');
  /** Whether Confirm is enabled: a fresh preview of this request, and the acknowledgement where values are lost. */
  protected readonly confirmable = computed(() => canConfirm(this.flow(), this.now(), this.lossy()));
  protected readonly typeChoices = computed(() => this.store.rows());

  constructor() {
    // A new look starts from nothing: the panel never inherits a preview of another property.
    effect(() => {
      this.def();
      untracked(() => {
        this.chosenKind.set(null);
        this.store.closeKindChange();
      });
    });
    // The 60-second age is re-read each second while a preview is waiting, so Confirm turns off by itself when it expires.
    effect((onCleanup) => {
      if (this.flow().phase !== 'ready') return;
      const timer = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(timer));
    });
    effect(() => {
      if (this.flow().phase === 'ready') untracked(() => afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector }));
    });
  }

  protected onKind(event: Event): void {
    this.chosenKind.set((event.target as HTMLSelectElement).value as PropertyDefKind);
    // A different choice is a different request: any earlier preview no longer describes it.
    this.store.closeKindChange();
  }

  protected setIncludeTime(event: Event): void {
    this.includeTime.set((event.target as HTMLInputElement).checked);
    this.store.closeKindChange();
  }

  protected setTargetType(event: Event): void {
    this.targetTypeId.set((event.target as HTMLSelectElement).value);
    this.store.closeKindChange();
  }

  protected preview(): void {
    this.now.set(Date.now());
    void this.store.previewKindChange(this.def().id, { ...newDraft(this.targetKind()), includeTime: this.includeTime(), targetTypeId: this.targetTypeId() });
  }

  protected acknowledge(event: Event): void {
    this.store.acknowledgeKindChange((event.target as HTMLInputElement).checked);
  }

  protected confirm(): void {
    this.now.set(Date.now());
    void this.store.confirmKindChange();
  }

  protected sample = sampleText;

  protected close(): void {
    this.store.closeKindChange();
    this.closed.emit();
  }
}
