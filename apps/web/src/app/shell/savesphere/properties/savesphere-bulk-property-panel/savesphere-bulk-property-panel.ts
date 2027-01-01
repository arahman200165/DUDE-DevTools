import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import type { SaveSphereItem } from '@dude-devtools/contracts/hub';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { applyDone, beginApply, beginPreview, canConfirm, closeFlow, idleFlow, previewArrived, previewFailed, setAcknowledged, type TwoStepState } from '../../types/confirm-flow';
import { PROPERTY_KIND_LABELS, liveDefs } from '../../types/property-model';
import { SaveSphereStructureStore } from '../../types/structure.store';
import { SAVESPHERE_ITEM_PROPERTIES } from '../item-properties.token';
import {
  BULK_MAX_ITEMS, applyBulk, bulkAcknowledgementText, bulkNeedsAcknowledgement, bulkReadFailure, bulkResultText, bulkRows, bulkSelection, previewBulk, summarizeBulk,
  type BulkPreview, type BulkRequest, type BulkSummary,
} from '../property-bulk';
import { commitValue, isEditable, type StoredValue } from '../property-values';
import { SaveSpherePropertyInput } from '../savesphere-property-input/savesphere-property-input';

type BulkFlow = TwoStepState<BulkRequest, BulkPreview, BulkSummary>;

/**
 * "Set property" on a selection (32-SS5, Milestone 1010; PD-244; the Destructive-Action Contract): two steps, for the selected items of ONE type. Choose a property and a value (the same typed editors as the item
 * panel), press Preview: the property of every selected item is READ (by the Hub in one request where it can) and nothing is written, and says how many items change, how many already hold the value and how many existing values it would replace or clear.
 * Only then can "Set" be pressed, and it is disabled unless a preview of exactly this request is fresh (under 60 seconds) and, where existing values are replaced, the acknowledgement is ticked. Set sends one request
 * per item, each at the revision the preview saw, with bounded concurrency (a value changed meanwhile is merged and said so), and ends in a summary that lists every item that failed. State machine:
 * `types/confirm-flow.ts`; the planner and the runner: `property-bulk.ts`. A formula or rollup is not offered: it is computed.
 */
@Component({
  selector: 'app-savesphere-bulk-property-panel',
  imports: [StatusGlyph, SaveSpherePropertyInput],
  templateUrl: './savesphere-bulk-property-panel.html',
})
export class SaveSphereBulkPropertyPanel {
  private readonly structure = inject(SaveSphereStructureStore);
  private readonly port = inject(SAVESPHERE_ITEM_PROPERTIES);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  /** The selected items (all of the inbox's selection). */
  readonly items = input.required<readonly SaveSphereItem[]>();
  readonly closed = output<void>();

  private readonly chosenProperty = signal('');
  protected readonly value = signal<StoredValue | null>(null);
  private readonly valueChosen = signal(false);
  protected readonly valueError = signal<string | null>(null);
  protected readonly clearValues = signal(false);
  protected readonly flow = signal<BulkFlow>(idleFlow());
  protected readonly now = signal(Date.now());

  protected readonly selection = computed(() => bulkSelection(this.items()));
  protected readonly maxItems = BULK_MAX_ITEMS;
  protected readonly refusal = computed(() => { const selection = this.selection(); return selection.ok ? null : selection.text; });
  protected readonly skipped = computed(() => { const selection = this.selection(); return selection.ok ? selection.skipped : 0; });
  protected readonly typeId = computed(() => (this.selection().ok ? (this.selection() as { typeId: string }).typeId : null));
  protected readonly defs = computed(() => liveDefs(this.structure.defsOf(this.typeId() ?? '')).filter(isEditable));
  protected readonly def = computed(() => this.defs().find((candidate) => candidate.id === this.chosenProperty()) ?? this.defs()[0] ?? null);
  protected readonly kindLabels = PROPERTY_KIND_LABELS;
  protected readonly available = this.port.available;
  protected readonly hasValue = computed(() => this.clearValues() || this.valueChosen());
  protected readonly preview = computed(() => this.flow().preview);
  protected readonly rows = computed(() => (this.preview() === null ? [] : bulkRows(this.preview()!)));
  protected readonly needsAck = computed(() => (this.preview() === null ? false : bulkNeedsAcknowledgement(this.preview()!)));
  protected readonly acknowledgement = computed(() => (this.preview() === null ? '' : bulkAcknowledgementText(this.preview()!)));
  protected readonly working = computed(() => this.flow().phase === 'previewing' || this.flow().phase === 'applying');
  protected readonly confirmable = computed(() => canConfirm(this.flow(), this.now(), this.needsAck()));
  protected readonly summary = computed(() => this.flow().result);
  protected readonly resultText = computed(() => (this.summary() === null ? '' : bulkResultText(this.summary()!)));
  protected readonly titles = computed(() => new Map(this.items().map((item) => [item.id, item.title.trim() === '' ? 'Untitled' : item.title] as const)));

  constructor() {
    effect(() => {
      const typeId = this.typeId();
      if (typeId !== null && this.available) untracked(() => void this.structure.loadProperties(typeId));
    });
    // A different selection is a different request: an earlier preview never carries over.
    effect(() => {
      this.items();
      untracked(() => this.flow.update((state) => closeFlow(state)));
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

  private request(): BulkRequest | null {
    const selection = this.selection();
    const def = this.def();
    if (!selection.ok || def === null || !this.hasValue()) return null;
    return { typeId: selection.typeId, propertyId: def.id, value: this.clearValues() ? null : this.value(), itemIds: selection.targets.map((target) => target.id) };
  }

  protected onProperty(event: Event): void {
    this.chosenProperty.set((event.target as HTMLSelectElement).value);
    this.value.set(null);
    this.valueChosen.set(false);
    this.valueError.set(null);
    this.flow.update((state) => closeFlow(state));
  }

  protected onValue(raw: unknown): void {
    const def = this.def();
    if (def === null) return;
    const checked = commitValue(def, raw);
    this.flow.update((state) => closeFlow(state));
    if (!checked.ok) {
      this.valueError.set(checked.message);
      return;
    }
    this.valueError.set(null);
    this.value.set(checked.value);
    this.valueChosen.set(checked.value !== null);
  }

  protected onClear(event: Event): void {
    this.clearValues.set((event.target as HTMLInputElement).checked);
    this.flow.update((state) => closeFlow(state));
  }

  protected async runPreview(): Promise<void> {
    const request = this.request();
    if (request === null) return;
    const started = beginPreview(this.flow(), request);
    if (started === this.flow()) return;
    this.now.set(Date.now());
    this.flow.set(started);
    try {
      const preview = await previewBulk(request, this.port);
      this.flow.update((state) => previewArrived(state, preview, 'client-preview', Date.now()));
    } catch (error) {
      this.flow.update((state) => previewFailed(state, bulkReadFailure(error)));
    }
  }

  protected acknowledge(event: Event): void {
    this.flow.update((state) => setAcknowledged(state, (event.target as HTMLInputElement).checked));
  }

  protected async confirm(): Promise<void> {
    const state = this.flow();
    const begun = beginApply(state, Date.now(), state.preview === null ? false : bulkNeedsAcknowledgement(state.preview));
    if (begun === null) return;
    this.flow.set(begun.state);
    const results = await applyBulk(begun.plan.request, state.preview as BulkPreview, this.port);
    this.flow.update((current) => applyDone(current, summarizeBulk(results)));
  }

  protected close(): void {
    this.flow.update((state) => closeFlow(state));
    this.closed.emit();
  }
}
