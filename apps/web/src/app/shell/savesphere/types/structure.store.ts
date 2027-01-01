import { Injectable, computed, inject, signal } from '@angular/core';
import type {
  SaveSphereItem, SaveSphereItemTypeEntry, SaveSpherePropertyDef, SaveSpherePropertyKindChangePreview, SaveSpherePropertyKindChangeResponse, SaveSphereTypeMovePreview, SaveSphereTypeMoveResponse,
} from '@dude-devtools/contracts/hub';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';
import { mapSaveSphereError } from '../../../core/savesphere/savesphere-errors';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import {
  applyDone, applyFailed, beginApply, beginPreview, closeFlow, idleFlow, previewArrived, previewFailed, setAcknowledged, type TwoStepState,
} from './confirm-flow';
import { kindChangeRequest, losesValues, type KindChangeRequest } from './kind-change-model';
import { moveNeedsAcknowledgement, type MoveRequest } from './move-model';
import { createRequestOf, newItemChoices, planNewItem } from './new-item-model';
import { checkPropertyDraft, createBody, liveDefs, relationDefs, reorderedPropertyIds, updatePatch, type PropertyDraft } from './property-model';
import { STRUCTURE_REASON_MESSAGES, mapStructureError } from './structure-errors';
import { SAVESPHERE_STRUCTURE } from './structure.token';
import { deleteGuard, draftOf, reorderedIds, typeRows, validateNewType, validateTypeEdit, type TypeDraft } from './type-model';
import { SaveSphereFilingGuard } from '../sharing/savesphere-filing-guard';

export type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error';
export type KindFlow = TwoStepState<KindChangeRequest, SaveSpherePropertyKindChangePreview, SaveSpherePropertyKindChangeResponse>;
export type MoveFlow = TwoStepState<MoveRequest, SaveSphereTypeMovePreview, SaveSphereTypeMoveResponse>;

/** The result of an action a form started: `null` on success, otherwise what to show beside the form (a fixed sentence, or per-field errors the form already holds). */
export type ActionResult = string | null;

const OFFLINE = 'The Hub is not reachable, so types and properties cannot be changed. Retry when it is.';

/**
 * Types and properties for the lazy Types page, the "New" type picker and the move action (32-SS5, Milestone 1009; PD-243, PD-244). Reads and writes only through the structure port (Hub web). Holds the
 * type list, one type's property definitions (and those of the types its relations reach, which a rollup needs), and the two two-step flows (`confirm-flow.ts`: preview, confirm). Every refusal is a fixed
 * sentence. Provided in root but only ever injected by lazy components, so it is not in the initial bundle.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereStructureStore {
  private readonly port = inject(SAVESPHERE_STRUCTURE);
  private readonly library = inject(SaveSphereStore);
  private readonly filing = inject(SaveSphereFilingGuard);
  private readonly savesphere = inject(SAVESPHERE);
  private readonly docTransport = inject(SAVESPHERE_DOC_TRANSPORT);

  readonly available = this.port.available;
  /** Defining and changing types and properties (read only on a desktop build without the owner bridge). */
  readonly canEdit = this.port.editable !== false;
  /** The Hub is not answering and a cached copy is shown: structure changes are refused until it does (nothing here is cached or queued). */
  readonly offline = this.library.offline;

  private readonly typesState = signal<readonly SaveSphereItemTypeEntry[]>([]);
  private readonly statusState = signal<LoadStatus>('idle');
  private readonly errorState = signal<SaveSphereError | null>(null);
  private readonly selectedState = signal<string | null>(null);
  private readonly defsState = signal<Readonly<Record<string, readonly SaveSpherePropertyDef[]>>>({});
  private readonly defsStatusState = signal<Readonly<Record<string, LoadStatus>>>({});
  private readonly busyState = signal<ReadonlySet<string>>(new Set());
  private readonly noticeState = signal<{ readonly kind: 'info' | 'error'; readonly text: string } | null>(null);
  private readonly kindFlowState = signal<KindFlow>(idleFlow());
  private readonly moveFlowState = signal<MoveFlow>(idleFlow());

  readonly types = this.typesState.asReadonly();
  readonly status = this.statusState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly selectedTypeId = this.selectedState.asReadonly();
  readonly deviceCopyNote = computed(() => (this.typesState().length === 0 ? null : (this.port.deviceCopyNote?.() ?? null)));
  readonly busy = this.busyState.asReadonly();
  readonly notice = this.noticeState.asReadonly();
  readonly kindFlow = this.kindFlowState.asReadonly();
  readonly moveFlow = this.moveFlowState.asReadonly();

  readonly rows = computed(() => typeRows(this.typesState(), (id) => this.library.collections().find((collection) => collection.id === id)?.path ?? null));
  readonly selectedType = computed(() => this.typesState().find((type) => type.id === this.selectedState()) ?? null);
  /** Every definition loaded so far, of every type (a formula and a rollup are checked against these). */
  readonly allDefs = computed(() => Object.values(this.defsState()).flat());
  readonly selectedDefs = computed(() => liveDefs(this.defsState()[this.selectedState() ?? ''] ?? []));
  readonly selectedDefsStatus = computed(() => this.defsStatusState()[this.selectedState() ?? ''] ?? 'idle');
  readonly choices = computed(() => newItemChoices(this.typesState()).filter((choice) => this.port.creatableBaseKinds?.includes(choice.baseKind) ?? true));

  isBusy(key: string): boolean {
    return this.busyState().has(key);
  }

  defsOf(typeId: string): readonly SaveSpherePropertyDef[] {
    return this.defsState()[typeId] ?? [];
  }

  dismissNotice(): void {
    this.noticeState.set(null);
  }

  // ---- Types -----------------------------------------------------------------------------------------------------------------------------------------

  async load(options: { readonly silent?: boolean } = {}): Promise<void> {
    if (options.silent !== true) this.statusState.set('loading');
    try {
      const response = await this.port.listTypes();
      this.typesState.set(response.types);
      this.errorState.set(null);
      this.statusState.set('loaded');
    } catch (error) {
      this.errorState.set(mapStructureError(error));
      this.statusState.set('error');
    }
  }

  ensureLoaded(): void {
    if (this.statusState() === 'idle') void this.load();
  }

  select(typeId: string | null): void {
    this.selectedState.set(typeId);
    this.kindFlowState.set(idleFlow());
    if (typeId !== null) void this.loadProperties(typeId);
  }

  private async run<T>(key: string, action: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; text: string }> {
    this.busyState.update((set) => new Set(set).add(key));
    this.noticeState.set(null);
    try {
      return { ok: true, value: await action() };
    } catch (error) {
      return { ok: false, text: mapStructureError(error).message };
    } finally {
      this.busyState.update((set) => {
        const next = new Set(set);
        next.delete(key);
        return next;
      });
    }
  }

  async createType(draft: TypeDraft): Promise<ActionResult> {
    const checked = validateNewType(draft, this.typesState());
    if (!checked.ok) return Object.values(checked.errors)[0] ?? 'That type is not valid.';
    const result = await this.run('type:new', () => this.port.createType(checked.body));
    if (!result.ok) return result.text;
    await this.load({ silent: true });
    this.select(result.value.id);
    this.noticeState.set({ kind: 'info', text: 'Type created.' });
    return null;
  }

  async updateType(typeId: string, draft: TypeDraft): Promise<ActionResult> {
    const current = this.typesState().find((type) => type.id === typeId);
    if (current === undefined) return STRUCTURE_REASON_MESSAGES['unknown-property']!;
    const checked = validateTypeEdit(draft, current, this.typesState());
    if (!checked.ok) return Object.values(checked.errors)[0] ?? 'That type is not valid.';
    const result = await this.run(`type:${typeId}`, () => this.port.updateType(typeId, { ...checked.body, basedOnRevision: current.revision }));
    if (!result.ok) return result.text;
    await this.load({ silent: true });
    this.noticeState.set({ kind: 'info', text: 'Type saved.' });
    return null;
  }

  async deleteType(typeId: string): Promise<ActionResult> {
    const current = this.typesState().find((type) => type.id === typeId);
    if (current === undefined) return null;
    const guard = deleteGuard(current);
    if (!guard.allowed) return guard.text;
    const result = await this.run(`type:${typeId}`, () => this.port.deleteType(typeId));
    if (!result.ok) return result.text;
    if (this.selectedState() === typeId) this.select(null);
    await this.load({ silent: true });
    this.noticeState.set({ kind: 'info', text: 'Type deleted.' });
    return null;
  }

  async moveType(typeId: string, direction: 'up' | 'down'): Promise<ActionResult> {
    const ordered = reorderedIds(this.rows().map((row) => row.id), typeId, direction);
    if (ordered === null) return null;
    const result = await this.run('types:reorder', () => this.port.reorderTypes({ orderedIds: ordered }));
    if (!result.ok) return result.text;
    this.typesState.set(result.value.types);
    return null;
  }

  // ---- Properties ------------------------------------------------------------------------------------------------------------------------------------

  async loadProperties(typeId: string, options: { readonly force?: boolean } = {}): Promise<void> {
    const status = this.defsStatusState()[typeId];
    if (!options.force && (status === 'loading' || status === 'loaded')) return;
    this.defsStatusState.update((all) => ({ ...all, [typeId]: 'loading' }));
    try {
      const response = await this.port.listProperties(typeId);
      this.defsState.update((all) => ({ ...all, [typeId]: response.properties }));
      this.defsStatusState.update((all) => ({ ...all, [typeId]: 'loaded' }));
    } catch (error) {
      this.defsStatusState.update((all) => ({ ...all, [typeId]: 'error' }));
      this.noticeState.set({ kind: 'error', text: mapStructureError(error).message });
    }
  }

  /** The types a relation of this type points to (a rollup reads their properties): loaded on demand. */
  loadRelatedProperties(typeId: string): void {
    for (const relation of relationDefs(this.defsOf(typeId), typeId)) {
      const target = (relation.config as { targetTypeId?: string | null }).targetTypeId;
      if (typeof target === 'string') void this.loadProperties(target);
    }
  }

  /** Every type's definitions: a reverse rollup reads a relation of another type. */
  async loadAllProperties(): Promise<void> {
    if (this.typesState().length === 0) await this.load({ silent: true });
    await Promise.all(this.typesState().filter((type) => type.deletedAt === null).map((type) => this.loadProperties(type.id)));
  }

  /** Validates (including the formula engine's gate) and saves a property: create when `current` is null, otherwise a name or config edit. Nothing is sent when the check fails (`errors` come from `checkPropertyDraft`). */
  async saveProperty(typeId: string, draft: PropertyDraft, current: SaveSpherePropertyDef | null): Promise<{ readonly text: ActionResult; readonly check: ReturnType<typeof checkPropertyDraft> }> {
    const check = checkPropertyDraft(draft, this.allDefs(), typeId, current);
    if (!check.ok) return { text: 'Fix the highlighted fields, then save.', check };
    if (current === null) {
      const result = await this.run(`prop:new`, () => this.port.createProperty(createBody(typeId, draft, check)));
      if (!result.ok) return { text: result.text, check };
    } else {
      const patch = updatePatch(current, check);
      if (patch === null) return { text: 'Nothing to change.', check };
      const result = await this.run(`prop:${current.id}`, () => this.port.updateProperty(current.id, patch));
      if (!result.ok) return { text: result.text, check };
    }
    await Promise.all([this.loadProperties(typeId, { force: true }), this.load({ silent: true })]);
    return { text: null, check };
  }

  async deleteProperty(def: SaveSpherePropertyDef): Promise<ActionResult> {
    const result = await this.run(`prop:${def.id}`, () => this.port.deleteProperty(def.id));
    if (!result.ok) return result.text;
    await Promise.all([this.loadProperties(def.typeId, { force: true }), this.load({ silent: true })]);
    const broken = result.value.brokenDependents.length;
    this.noticeState.set({ kind: 'info', text: broken === 0 ? 'Property deleted.' : `Property deleted. ${broken} formula${broken === 1 ? '' : 's'} or rollup${broken === 1 ? '' : 's'} that read it now show as broken.` });
    return null;
  }

  async moveProperty(typeId: string, propertyId: string, direction: 'up' | 'down'): Promise<ActionResult> {
    const ordered = reorderedPropertyIds(liveDefs(this.defsOf(typeId)).map((def) => def.id), propertyId, direction);
    if (ordered === null) return null;
    const result = await this.run(`prop:${propertyId}`, () => this.port.reorderProperties({ typeId, orderedIds: ordered }));
    if (!result.ok) return result.text;
    this.defsState.update((all) => ({ ...all, [typeId]: result.value.properties }));
    return null;
  }

  // ---- The two-step kind change ----------------------------------------------------------------------------------------------------------------------

  /** Step one: asks the Hub what the conversion would do. Writes nothing. */
  async previewKindChange(propertyId: string, draft: PropertyDraft): Promise<void> {
    const request = kindChangeRequest(propertyId, draft);
    const started = beginPreview(this.kindFlowState(), request);
    if (started === this.kindFlowState()) return;
    this.kindFlowState.set(started);
    try {
      const preview = await this.port.kindChangePreview(propertyId, { kind: request.kind, ...(request.config === undefined ? {} : { config: request.config as never }) });
      this.kindFlowState.update((state) => previewArrived(state, preview, preview.confirmToken, Date.now()));
    } catch (error) {
      this.kindFlowState.update((state) => previewFailed(state, mapStructureError(error).message));
    }
  }

  acknowledgeKindChange(acknowledged: boolean): void {
    this.kindFlowState.update((state) => setAcknowledged(state, acknowledged));
  }

  /** Step two, only from a fresh preview (and the acknowledgement where values are lost): sends the SAME request with the preview's token. */
  async confirmKindChange(): Promise<void> {
    const state = this.kindFlowState();
    const lossy = state.preview === null ? false : losesValues(state.preview.summary);
    const begun = beginApply(state, Date.now(), lossy);
    if (begun === null) return;
    this.kindFlowState.set(begun.state);
    const { request, token } = begun.plan;
    try {
      const result = await this.port.kindChange(request.propertyId, { kind: request.kind, ...(request.config === undefined ? {} : { config: request.config as never }), confirmToken: token });
      this.kindFlowState.update((s) => applyDone(s, result));
      const typeId = result.property.typeId;
      await Promise.all([this.loadProperties(typeId, { force: true }), this.load({ silent: true })]);
    } catch (error) {
      this.kindFlowState.update((s) => applyFailed(s, mapStructureError(error, 'apply').message));
    }
  }

  closeKindChange(): void {
    this.kindFlowState.update((state) => closeFlow(state));
  }

  // ---- The two-step move of items between types ------------------------------------------------------------------------------------------------------

  async previewMove(request: MoveRequest): Promise<void> {
    const started = beginPreview(this.moveFlowState(), request);
    if (started === this.moveFlowState()) return;
    this.moveFlowState.set(started);
    try {
      const preview = await this.port.typeMovePreview(request.fromTypeId, { toTypeId: request.toTypeId, ...(request.itemIds === undefined ? {} : { itemIds: [...request.itemIds] }) });
      this.moveFlowState.update((state) => previewArrived(state, preview, preview.confirmToken, Date.now()));
    } catch (error) {
      this.moveFlowState.update((state) => previewFailed(state, mapStructureError(error).message));
    }
  }

  acknowledgeMove(acknowledged: boolean): void {
    this.moveFlowState.update((state) => setAcknowledged(state, acknowledged));
  }

  /** Step two: the frozen selection plus the token; refused locally unless the preview is fresh and (where values are removed) acknowledged. */
  async confirmMove(): Promise<void> {
    const state = this.moveFlowState();
    const needsAck = state.preview === null ? false : moveNeedsAcknowledgement(state.preview.summary);
    const begun = beginApply(state, Date.now(), needsAck);
    if (begun === null) return;
    this.moveFlowState.set(begun.state);
    const { request, token } = begun.plan;
    try {
      const result = await this.port.typeMove(request.fromTypeId, { toTypeId: request.toTypeId, ...(request.itemIds === undefined ? {} : { itemIds: [...request.itemIds] }), confirmToken: token });
      this.moveFlowState.update((s) => applyDone(s, result));
      await this.load({ silent: true });
      this.library.refresh();
    } catch (error) {
      this.moveFlowState.update((s) => applyFailed(s, mapStructureError(error, 'apply').message));
    }
  }

  closeMove(): void {
    this.moveFlowState.update((state) => closeFlow(state));
  }

  // ---- New item of a type ----------------------------------------------------------------------------------------------------------------------------

  /**
   * Creates an item of a type through the existing create path and returns it (the caller opens it), or null with a notice. An owner type is a note that is then put in the type row (the create request has no
   * type row yet: a one-item move from `builtin:note`, which drops no value because the item is new); the type's body template is written into the new note, and its default notebook is the item's collection.
   * A failure after the item exists leaves the item (never a lost note) and says what did not happen.
   */
  async createOfType(typeId: string): Promise<SaveSphereItem | null> {
    const type = this.typesState().find((candidate) => candidate.id === typeId);
    if (type === undefined) return null;
    if (this.library.offline()) {
      this.noticeState.set({ kind: 'error', text: OFFLINE });
      return null;
    }
    const plan = planNewItem(type, new Set(this.library.collections().map((collection) => collection.id)));
    this.noticeState.set(null);
    if (plan.notebookId !== null && !(await this.filing.confirm({ notebookIds: [plan.notebookId], itemTypes: [plan.createType], what: 'the new item' }))) return null;
    let item: SaveSphereItem;
    try {
      item = await this.savesphere.createItem(createRequestOf(plan));
    } catch (error) {
      this.noticeState.set({ kind: 'error', text: mapSaveSphereError(error).message });
      return null;
    }
    const problems: string[] = [];
    if (plan.assignTypeId !== null) {
      const assigned = await this.assignType(item.id, plan.assignTypeId);
      if (assigned !== null) problems.push(`It was created as a plain note but could not be put in the type. ${assigned}`);
    }
    if (plan.template !== null && problems.length === 0) {
      const { applyBodyTemplate } = await import('./template-apply');
      if ((await applyBodyTemplate(item.id, plan.template, this.docTransport)) !== 'applied') problems.push('The type template could not be written into the new note. You can paste it in yourself.');
    }
    this.library.refresh();
    if (problems.length > 0) this.noticeState.set({ kind: 'error', text: problems.join(' ') });
    return item;
  }

  /** Puts a brand-new note in an owner type: previews the one-item move, refuses unless it drops nothing, then confirms. Null on success, otherwise a fixed sentence. */
  private async assignType(itemId: string, typeId: string): Promise<string | null> {
    try {
      const preview = await this.port.typeMovePreview('builtin:note', { toTypeId: typeId, itemIds: [itemId] });
      if (preview.summary.items !== 1 || preview.summary.valuesDropped !== 0) return 'The Hub reported a different change than expected, so nothing was moved.';
      await this.port.typeMove('builtin:note', { toTypeId: typeId, itemIds: [itemId], confirmToken: preview.confirmToken });
      return null;
    } catch (error) {
      return mapStructureError(error, 'apply').message;
    }
  }
}
