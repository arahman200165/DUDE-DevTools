import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import type { SaveSphereItemTypeEntry } from '@dude-devtools/contracts/hub';
import { SaveSphereStore } from '../../../../core/savesphere/savesphere.store';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereStructureStore } from '../structure.store';
import { SaveSphereTypeIcon } from '../savesphere-type-icon/savesphere-type-icon';
import { EMPTY_TYPE_DRAFT, TYPE_ICON_LABELS, TYPE_ICON_NAMES, draftOf, validateNewType, validateTypeEdit, type TypeDraft, type TypeFieldErrors } from '../type-model';

const TEMPLATE_MAX = 20_000;
const NAME_MAX = 80;

/**
 * Creates or edits one type: name, icon, body template (Markdown) and default notebook (32-SS5, Milestone 1009; PD-243). A built-in type can be renamed, re-iconed and given a template, never re-based
 * or deleted (the base kind is shown, not editable). Validation is the portable validator the Hub uses, so a refusal shows before any request; the Hub's own refusal (a name in use) shows as a fixed
 * sentence. Saving only sends the fields that changed. Reads and writes only through `SaveSphereStructureStore`.
 */
@Component({
  selector: 'app-savesphere-type-form',
  imports: [SaveSphereTypeIcon, StatusGlyph],
  templateUrl: './savesphere-type-form.html',
})
export class SaveSphereTypeForm {
  protected readonly store = inject(SaveSphereStructureStore);
  protected readonly library = inject(SaveSphereStore);

  /** The type being edited, or null to create a new owner type. */
  readonly type = input<SaveSphereItemTypeEntry | null>(null);
  readonly saved = output<void>();
  readonly cancelled = output<void>();

  protected readonly draft = signal<TypeDraft>(EMPTY_TYPE_DRAFT);
  protected readonly errors = signal<TypeFieldErrors>({});
  protected readonly failure = signal<string | null>(null);
  protected readonly icons = TYPE_ICON_NAMES;
  protected readonly iconLabels = TYPE_ICON_LABELS;
  protected readonly templateMax = TEMPLATE_MAX;
  protected readonly nameMax = NAME_MAX;

  protected readonly editing = computed(() => this.type() !== null);
  protected readonly busy = computed(() => this.store.isBusy(this.type() === null ? 'type:new' : `type:${this.type()!.id}`));
  protected readonly dirty = computed(() => {
    const current = this.type();
    return current === null || JSON.stringify(this.draft()) !== JSON.stringify(draftOf(current));
  });
  /** Live check of the draft, shown beside the field once it has been touched or saved. */
  private readonly touched = signal(false);
  protected readonly liveErrors = computed<TypeFieldErrors>(() => {
    if (!this.touched()) return {};
    const current = this.type();
    const result = current === null ? validateNewType(this.draft(), this.store.types()) : validateTypeEdit(this.draft(), current, this.store.types());
    return result.ok ? {} : result.errors;
  });

  constructor() {
    // A different type (or a reload of the same one) resets the form to what is stored.
    effect(() => {
      const current = this.type();
      untracked(() => {
        this.draft.set(current === null ? EMPTY_TYPE_DRAFT : draftOf(current));
        this.errors.set({});
        this.failure.set(null);
        this.touched.set(false);
      });
    });
  }

  /** Editing: back to what is stored. Creating: close the form. */
  protected reset(): void {
    const current = this.type();
    if (current === null) {
      this.cancelled.emit();
      return;
    }
    this.draft.set(draftOf(current));
    this.touched.set(false);
    this.failure.set(null);
  }

  protected set(field: keyof TypeDraft, event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
    this.draft.update((draft) => ({ ...draft, [field]: value }));
    this.touched.set(true);
    this.failure.set(null);
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    this.touched.set(true);
    if (Object.keys(this.liveErrors()).length > 0 || this.busy()) return;
    const current = this.type();
    const text = current === null ? await this.store.createType(this.draft()) : await this.store.updateType(current.id, this.draft());
    this.failure.set(text);
    if (text === null) this.saved.emit();
  }
}
