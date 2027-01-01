import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import type { SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';
import type { DateTimeZoneRule, PropertyDefKind, RollupAggregate } from '@dude-devtools/savesphere';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { FORMULA_MAX_CHARS, referencableNames, type FormulaContext } from '../formula-diagnostics';
import {
  DATE_TIME_ZONE_RULES, PROPERTY_KIND_HINTS, PROPERTY_KIND_LABELS, PROPERTY_KIND_ORDER, ROLLUP_AGGREGATES, ROLLUP_AGGREGATE_LABELS, TIME_ZONE_LABELS, checkPropertyDraft, draftOfDef, liveDefs,
  newDraft, relationDefs, reverseRelationDefs, rollupTargetChoices, type OptionDraft, type PropertyDraft, type PropertyFieldErrors,
} from '../property-model';
import { SaveSphereStructureStore } from '../structure.store';
import { SaveSphereOptionsEditor } from './savesphere-options-editor';

/**
 * One property definition's form (32-SS5, Milestone 1009; PD-244, PD-245): creates one of the ten kinds or edits a name and its settings. Kind-specific settings: select options (with token colors), date time
 * and zone rule, a relation's target type, a formula (a monospace box with live save-time diagnostics: the position and message the engine reports, and the display-name to stored-id mapping, so a rename never
 * breaks a formula) and a rollup (relation, target property, aggregate). Changing the KIND of an existing property is the separate two-step panel, never this form. Nothing is sent while a check fails.
 */
@Component({
  selector: 'app-savesphere-property-form',
  imports: [SaveSphereOptionsEditor, StatusGlyph],
  templateUrl: './savesphere-property-form.html',
})
export class SaveSpherePropertyForm {
  protected readonly store = inject(SaveSphereStructureStore);

  readonly typeId = input.required<string>();
  /** The definition being edited, or null to add one. */
  readonly def = input<SaveSpherePropertyDef | null>(null);
  readonly saved = output<void>();
  readonly cancelled = output<void>();

  protected readonly draft = signal<PropertyDraft>(newDraft('text'));
  protected readonly touched = signal(false);
  protected readonly failure = signal<string | null>(null);

  protected readonly kinds = PROPERTY_KIND_ORDER;
  protected readonly kindLabels = PROPERTY_KIND_LABELS;
  protected readonly kindHints = PROPERTY_KIND_HINTS;
  protected readonly zoneRules = DATE_TIME_ZONE_RULES;
  protected readonly zoneLabels = TIME_ZONE_LABELS;
  protected readonly aggregates = ROLLUP_AGGREGATES;
  protected readonly aggregateLabels = ROLLUP_AGGREGATE_LABELS;
  protected readonly formulaMax = FORMULA_MAX_CHARS;

  protected readonly editing = computed(() => this.def() !== null);
  protected readonly busy = computed(() => this.store.isBusy(this.def() === null ? 'prop:new' : `prop:${this.def()!.id}`));
  protected readonly context = computed<FormulaContext>(() => ({ typeId: this.typeId(), selfId: this.def()?.id ?? null, defs: liveDefs(this.store.allDefs()) }));
  protected readonly check = computed(() => checkPropertyDraft(this.draft(), this.store.allDefs(), this.typeId(), this.def()));
  protected readonly errors = computed<PropertyFieldErrors>(() => {
    const check = this.check();
    return check.ok ? {} : check.errors;
  });
  protected readonly names = computed(() => referencableNames(this.context()));
  protected readonly relations = computed(() => relationDefs(this.store.allDefs(), this.typeId()).filter((def) => def.id !== this.def()?.id));
  /** Relations of any type that point at this one, labelled with their type. */
  protected readonly reverseRelations = computed(() => reverseRelationDefs(this.store.allDefs(), this.typeId()).map((def) => ({
    id: def.id, label: `${this.store.rows().find((row) => row.id === def.typeId)?.name ?? 'Items'}: ${def.name}`,
  })));
  protected readonly targetChoices = computed(() => {
    const { relationPropertyId, reverse } = this.draft();
    return rollupTargetChoices(this.store.allDefs(), this.store.allDefs().find((def) => def.id === relationPropertyId), reverse);
  });
  protected readonly targetTypeChoices = computed(() => this.store.rows());
  protected readonly formulaOk = computed(() => {
    const c = this.check();
    return c.ok && c.formula !== null && c.formula.ok ? c.formula : null;
  });

  constructor() {
    effect(() => {
      const def = this.def();
      const typeId = this.typeId();
      untracked(() => {
        this.draft.set(def === null ? newDraft('text') : draftOfDef(def, { typeId, selfId: def.id, defs: liveDefs(this.store.allDefs()) }));
        this.touched.set(false);
        this.failure.set(null);
      });
    });
    // A rollup needs the properties of the types its relations reach, and of the types whose relations point here.
    effect(() => {
      const typeId = this.typeId();
      if (this.draft().kind === 'rollup') untracked(() => void this.store.loadAllProperties());
      else if (this.draft().kind === 'relation') untracked(() => this.store.loadRelatedProperties(typeId));
    });
  }

  protected patch(change: Partial<PropertyDraft>): void {
    this.draft.update((draft) => ({ ...draft, ...change }));
    this.touched.set(true);
    this.failure.set(null);
  }

  protected setKind(event: Event): void {
    const kind = (event.target as HTMLSelectElement).value as PropertyDefKind;
    this.draft.update((draft) => ({ ...newDraft(kind), name: draft.name }));
    this.touched.set(true);
  }

  protected onText(field: 'name' | 'formula', event: Event): void {
    this.patch({ [field]: (event.target as HTMLInputElement | HTMLTextAreaElement).value });
  }

  protected onOptions(options: readonly OptionDraft[]): void {
    this.patch({ options });
  }

  protected onTimeZone(event: Event): void {
    this.patch({ timeZone: (event.target as HTMLSelectElement).value as DateTimeZoneRule });
  }

  protected onAggregate(event: Event): void {
    this.patch({ aggregate: (event.target as HTMLSelectElement).value as RollupAggregate });
  }

  protected onSelect(field: 'targetTypeId' | 'targetPropertyId', event: Event): void {
    this.patch({ [field]: (event.target as HTMLSelectElement).value });
  }

  /** The choice is `<direction>:<relation id>`: a relation to this type itself is offered in both directions. */
  protected onRelation(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    const split = value.indexOf(':');
    this.patch({ relationPropertyId: value.slice(split + 1), reverse: value.slice(0, split) === 'in', targetPropertyId: '' });
  }

  /** Inserts `prop("Name")` at the end of the formula: a click-through for the names a formula may read. */
  protected insertName(name: string): void {
    const quoted = `prop(${JSON.stringify(name)})`;
    this.patch({ formula: this.draft().formula + quoted });
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    this.touched.set(true);
    if (this.busy()) return;
    const result = await this.store.saveProperty(this.typeId(), this.draft(), this.def());
    this.failure.set(result.text);
    if (result.text === null) this.saved.emit();
  }
}
