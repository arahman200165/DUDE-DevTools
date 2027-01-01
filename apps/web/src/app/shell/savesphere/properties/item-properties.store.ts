import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereItem, SaveSpherePropertyDef } from '@dude-devtools/contracts/hub';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { SaveSphereStructureStore } from '../types/structure.store';
import { liveDefs } from '../types/property-model';
import { computeProperties, formatHubValue, type ComputedView, type ItemRead } from './computed-values';
import { SAVESPHERE_ITEM_PROPERTIES } from './item-properties.token';
import { mapLimit } from './map-limit';
import { describeFailure, describeWrite, type WriteOutcome } from './property-conflict';
import { RELATION_LIMIT, commitValue, isEditable, sameValue, toggleEntry, type StoredValue, type TitleLookup } from './property-values';
import { relationCandidates, relationRoom, type RelationCandidate } from './relation-picker-model';

export type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error';
export type FieldStatus = 'idle' | 'saving' | 'failed';

/** One property's editing state (the confirmed value is in `values`). `pending` is what the editor shows while a write is in flight or failed: an edit is kept until it is saved or discarded, never dropped. */
export interface FieldState {
  readonly status: FieldStatus;
  readonly pending: { readonly value: StoredValue | null } | null;
  /** A fixed sentence about a refused or unsent edit. */
  readonly error: string | null;
  /** The last merge or conflict the Hub reported, kept until dismissed or the next edit. */
  readonly outcome: WriteOutcome | null;
}

export const IDLE_FIELD: FieldState = { status: 'idle', pending: null, error: null, outcome: null };

interface Held { readonly value: StoredValue; readonly revision: number }

const TITLE_CONCURRENCY = 6;
const SEARCH_LIMIT = 30;

/**
 * The item property panel's state (32-SS5, Milestone 1010; PD-244, PD-245): one item's type row, stored values (each with the revision the Hub last confirmed), the read-only `source_meta` block, the editing
 * state per property (optimistic, one write in flight per property, later edits coalesced), the titles of related items, and the computed (formula and rollup) values, which are evaluated HERE from the values this
 * page holds and never written. Reads and writes only through the item property port, the structure store (definitions) and the SaveSphere port (titles and the relation search). Provided in root but only ever
 * injected by lazy components, so it is not in the initial bundle.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereItemPropertiesStore {
  private readonly port = inject(SAVESPHERE_ITEM_PROPERTIES);
  private readonly structure = inject(SaveSphereStructureStore);
  private readonly savesphere = inject(SAVESPHERE);

  readonly available = this.port.available;

  private readonly itemIdState = signal<string | null>(null);
  private readonly statusState = signal<LoadStatus>('idle');
  private readonly errorState = signal<SaveSphereError | null>(null);
  private readonly typeRowState = signal<string | null>(null);
  private readonly valuesState = signal<Readonly<Record<string, Held>>>({});
  private readonly sourceMetaState = signal<{ readonly entries: Readonly<Record<string, unknown>>; readonly promotedKeys: readonly string[] } | null>(null);
  private readonly fieldsState = signal<Readonly<Record<string, FieldState>>>({});
  private readonly titlesState = signal<Readonly<Record<string, string | null>>>({});
  private readonly computedState = signal<ReadonlyMap<string, ComputedView>>(new Map());
  private readonly computingState = signal(false);
  private readonly defsReadyState = signal(false);
  private request = 0;
  private computeRequest = 0;
  private readonly queued = new Map<string, StoredValue | null>();
  private readonly loadingTitles = new Set<string>();

  readonly itemId = this.itemIdState.asReadonly();
  readonly status = this.statusState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly typeRowId = this.typeRowState.asReadonly();
  readonly values = this.valuesState.asReadonly();
  readonly sourceMeta = this.sourceMetaState.asReadonly();
  readonly fields = this.fieldsState.asReadonly();
  readonly computedValues = this.computedState.asReadonly();
  readonly computing = this.computingState.asReadonly();

  /** The type the item is in, by name (null until the types are loaded). */
  readonly typeName = computed(() => this.structure.types().find((type) => type.id === this.typeRowState())?.name ?? null);
  /** The live definitions of the item's type, in order. */
  readonly defs = computed(() => liveDefs(this.structure.defsOf(this.typeRowState() ?? '')));
  /** False until the definitions of the type (and of the types its relations reach) have been read. */
  readonly defsReady = this.defsReadyState.asReadonly();
  readonly storedDefs = computed(() => this.defs().filter(isEditable));
  readonly computedDefs = computed(() => this.defs().filter((def) => !isEditable(def)));

  /** The title lookup for a relation chip: a title, `null` for an item that no longer exists, `undefined` while unknown. A signal read, so a template follows it. */
  readonly titleOf: TitleLookup = (itemId) => this.titlesState()[itemId];

  // ---- Loading ---------------------------------------------------------------------------------------------------------------------------------------

  /** Opens an item's properties: values and `source_meta` first, then the definitions of its type and of the types its relations reach, then the computed values. */
  async open(itemId: string): Promise<void> {
    const request = ++this.request;
    this.computeRequest++;
    this.itemIdState.set(itemId);
    this.statusState.set('loading');
    this.errorState.set(null);
    this.fieldsState.set({});
    this.queued.clear();
    this.defsReadyState.set(false);
    this.computedState.set(new Map());
    this.structure.ensureLoaded();
    await this.load(itemId, request);
  }

  /** Reads the values again (after a type change, or Retry). Keeps what is shown until the answer arrives, and keeps edits that have not been saved. */
  async refresh(): Promise<void> {
    const itemId = this.itemIdState();
    if (itemId === null) return;
    const request = ++this.request;
    await this.load(itemId, request);
  }

  private async load(itemId: string, request: number): Promise<void> {
    try {
      const response = await this.port.getItemProperties(itemId);
      if (request !== this.request) return;
      const values: Record<string, Held> = {};
      for (const entry of response.values) values[entry.propertyId] = { value: entry.value as StoredValue, revision: entry.revision };
      this.valuesState.set(values);
      this.typeRowState.set(response.typeId);
      this.sourceMetaState.set(response.sourceMeta === null ? null : { entries: response.sourceMeta.entries, promotedKeys: response.sourceMeta.promotedKeys });
      this.statusState.set('loaded');
      this.errorState.set(null);
      void this.afterLoad(response.typeId, request);
    } catch (error) {
      if (request !== this.request) return;
      this.errorState.set(error instanceof SaveSphereError ? error : new SaveSphereError('unreachable', 'The properties could not be read.'));
      this.statusState.set('error');
    }
  }

  /** Definitions of the type and, following relations (and the rollups over them), of the types they reach; titles of related items; then the computed values. */
  private async afterLoad(typeId: string, request: number): Promise<void> {
    await this.loadDefsClosure(typeId);
    if (request !== this.request) return;
    this.defsReadyState.set(true);
    this.resolveTitles(this.relatedIds());
    await this.recompute();
  }

  private async loadDefsClosure(typeId: string): Promise<void> {
    const seen = new Set<string>();
    let frontier = [typeId];
    for (let depth = 0; depth < 4 && frontier.length > 0; depth++) {
      const batch = frontier.filter((id) => !seen.has(id));
      batch.forEach((id) => seen.add(id));
      await Promise.all(batch.map((id) => this.structure.loadProperties(id)));
      const next = new Set<string>();
      for (const id of batch) {
        for (const def of this.structure.defsOf(id)) {
          const target = def.kind === 'relation' ? (def.config as { targetTypeId?: string | null }).targetTypeId : null;
          if (typeof target === 'string' && !seen.has(target)) next.add(target);
        }
      }
      frontier = [...next];
    }
    // A reverse rollup reads the type that holds the relation, which no relation of these types leads to: load them all.
    const reverse = (def: SaveSpherePropertyDef): boolean => def.kind === 'rollup' && (def.config as { reverse?: boolean }).reverse === true;
    if ([...seen].some((id) => this.structure.defsOf(id).some(reverse))) await this.structure.loadAllProperties();
  }

  /** The item ids held by relation values now. */
  private relatedIds(): string[] {
    const ids = new Set<string>();
    for (const def of this.defs()) {
      if (def.kind !== 'relation') continue;
      const value = this.effectiveValue(def.id);
      if (Array.isArray(value)) (value as readonly string[]).forEach((id) => ids.add(id));
    }
    return [...ids];
  }

  // ---- Reading a field -------------------------------------------------------------------------------------------------------------------------------

  /** The value the editor shows: the unsaved or in-flight edit when there is one, else the confirmed value. */
  effectiveValue(propertyId: string): StoredValue | null {
    const pending = this.fieldsState()[propertyId]?.pending;
    return pending !== null && pending !== undefined ? pending.value : (this.valuesState()[propertyId]?.value ?? null);
  }

  fieldState(propertyId: string): FieldState {
    return this.fieldsState()[propertyId] ?? IDLE_FIELD;
  }

  private patchField(propertyId: string, patch: Partial<FieldState>): void {
    this.fieldsState.update((all) => ({ ...all, [propertyId]: { ...(all[propertyId] ?? IDLE_FIELD), ...patch } }));
  }

  private defOf(propertyId: string): SaveSpherePropertyDef | undefined {
    return this.defs().find((def) => def.id === propertyId);
  }

  // ---- Writing ---------------------------------------------------------------------------------------------------------------------------------------

  /**
   * An editor committed raw input (text from a box, a boolean, a list): validate it with the portable validator, then write. A refusal is a fixed sentence beside the field and nothing is sent.
   * Returns that sentence, or null when the edit was accepted for writing (or changed nothing).
   */
  async commit(propertyId: string, raw: unknown): Promise<string | null> {
    const def = this.defOf(propertyId);
    if (def === undefined) return 'That property no longer exists on this type.';
    const checked = commitValue(def, raw);
    if (!checked.ok) return checked.message;
    await this.write(propertyId, checked.value);
    return null;
  }

  /** Writes `value` (`null` clears) at the revision the Hub last confirmed, optimistically. One write per property is in flight; a newer edit replaces any waiting one. */
  async write(propertyId: string, value: StoredValue | null): Promise<void> {
    const itemId = this.itemIdState();
    if (itemId === null) return;
    const field = this.fieldState(propertyId);
    if (field.status === 'saving') {
      this.queued.set(propertyId, value);
      this.patchField(propertyId, { pending: { value } });
      return;
    }
    const held = this.valuesState()[propertyId];
    if (sameValue(held?.value ?? null, value) && field.pending === null) return;
    this.patchField(propertyId, { status: 'saving', pending: { value }, error: null, outcome: null });
    const base = held?.value ?? null;
    try {
      const response = await this.port.updateItemProperties(itemId, { changes: [{ propertyId, value, basedOnRevision: held?.revision ?? 0, base }] });
      if (this.itemIdState() !== itemId) return;
      const result = response.results.find((candidate) => candidate.propertyId === propertyId);
      if (result === undefined) {
        this.patchField(propertyId, { status: 'failed', error: 'Not saved. The Hub did not answer for this property. Your edit is kept in the field.' });
        return;
      }
      this.valuesState.update((all) => {
        const next = { ...all };
        if (result.value === null) delete next[propertyId];
        else next[propertyId] = { value: result.value as StoredValue, revision: result.revision };
        return next;
      });
      const def = this.defOf(propertyId);
      if (def?.kind === 'relation') this.resolveTitles(this.relatedIds());
      const waiting = this.queued.get(propertyId);
      this.queued.delete(propertyId);
      const outcome = def === undefined ? null : describeWrite(def, { attempted: value, base }, result, this.titleOf);
      this.patchField(propertyId, { status: 'idle', error: null, pending: null, outcome: outcome !== null && (outcome.tone === 'merged' || outcome.tone === 'conflict') ? outcome : null });
      void this.recompute();
      if (waiting !== undefined) await this.write(propertyId, waiting);
    } catch (error) {
      if (this.itemIdState() !== itemId) return;
      this.queued.delete(propertyId);
      this.patchField(propertyId, { status: 'failed', error: describeFailure(error) });
    }
  }

  /** Sends a failed edit again (at the revision the Hub last confirmed, so a change made meanwhile is merged, not overwritten). */
  async retry(propertyId: string): Promise<void> {
    const pending = this.fieldState(propertyId).pending;
    if (pending === null) return;
    this.patchField(propertyId, { status: 'idle', error: null });
    await this.write(propertyId, pending.value);
  }

  /** Gives up an edit that was not saved: the field shows the confirmed value again. */
  discard(propertyId: string): void {
    this.queued.delete(propertyId);
    this.patchField(propertyId, { status: 'idle', pending: null, error: null, outcome: null });
  }

  dismissOutcome(propertyId: string): void {
    this.patchField(propertyId, { outcome: null });
  }

  /** After a lossy merge: writes the value that did not make it, as a new edit at the current revision (so nothing the owner typed is ever lost). */
  async restoreLost(propertyId: string): Promise<void> {
    const lost = this.fieldState(propertyId).outcome?.restoreValue;
    if (lost === undefined || lost === null) return;
    await this.write(propertyId, lost);
  }

  /** Adds items to a relation (`ids` that are already there or past the 100 limit are left out). Returns how many were added. */
  async addRelated(propertyId: string, ids: readonly string[]): Promise<number> {
    const current = this.effectiveValue(propertyId);
    const have = Array.isArray(current) ? (current as readonly string[]) : [];
    const room = relationRoom(have.length, RELATION_LIMIT);
    const fresh = ids.filter((id, index) => !have.includes(id) && ids.indexOf(id) === index).slice(0, room);
    if (fresh.length === 0) return 0;
    await this.write(propertyId, [...have, ...fresh]);
    return fresh.length;
  }

  async toggleEntry(propertyId: string, entry: string, present: boolean): Promise<void> {
    await this.write(propertyId, toggleEntry(this.effectiveValue(propertyId), entry, present));
  }

  // ---- Related item titles and the relation search ---------------------------------------------------------------------------------------------------

  /** Reads the titles of related items not known yet (best effort: an item that no longer exists is a tombstone, a read that fails leaves the chip as "Item"). */
  resolveTitles(ids: readonly string[]): void {
    const wanted = ids.filter((id) => !(id in this.titlesState()) && !this.loadingTitles.has(id));
    if (wanted.length === 0) return;
    wanted.forEach((id) => this.loadingTitles.add(id));
    void mapLimit(wanted, TITLE_CONCURRENCY, async (id) => {
      try {
        const item = await this.savesphere.getItem(id);
        this.setTitle(id, item.trashedAt === null ? item.title : `${item.title} (in the trash)`);
      } catch (error) {
        if (error instanceof SaveSphereError && error.kind === 'not-found') this.setTitle(id, null);
      } finally {
        this.loadingTitles.delete(id);
      }
    });
  }

  private setTitle(id: string, title: string | null): void {
    this.titlesState.update((all) => ({ ...all, [id]: title }));
  }

  /** Items for the relation picker: recent items for an empty box, else the Hub's search, filtered by the relation's rules. Rejects with a `SaveSphereError` (the picker says it could not search). */
  async findRelatable(text: string, rules: { readonly targetTypeId: string | null; readonly excludeIds: ReadonlySet<string> }): Promise<readonly RelationCandidate[]> {
    const query = text.trim().slice(0, 256);
    const items: readonly SaveSphereItem[] = query === ''
      ? (await this.savesphere.listItems({ limit: SEARCH_LIMIT, sort: 'updated', direction: 'desc' })).items
      : (await this.savesphere.search(query, { limit: SEARCH_LIMIT })).results.map((hit) => hit.item);
    const found = relationCandidates(items, { ...rules, limit: 8 });
    found.forEach((candidate) => this.setTitle(candidate.id, candidate.title));
    return found;
  }

  // ---- Computed values -------------------------------------------------------------------------------------------------------------------------------

  /** Evaluates the formula and rollup properties of the item's type from the values held now (nothing is written or stored). */
  async recompute(): Promise<void> {
    const itemId = this.itemIdState();
    const typeId = this.typeRowState();
    if (itemId === null || typeId === null || this.computedDefs().length === 0) {
      this.computedState.set(new Map());
      return;
    }
    const request = ++this.computeRequest;
    this.computingState.set(true);
    const own = new Map<string, unknown>(Object.entries(this.valuesState()).map(([id, held]) => [id, held.value]));
    // A value being edited is part of what the item holds for a formula (it follows the editor, like the field does).
    for (const [id, field] of Object.entries(this.fieldsState())) {
      if (field.pending === null) continue;
      if (field.pending.value === null) own.delete(id);
      else own.set(id, field.pending.value);
    }
    const views = await computeProperties({
      itemId, typeId, defs: this.structure.allDefs(), own, now: () => Date.now(),
      loadItem: (id) => this.readStored(id),
      ...(this.port.listReferrers === undefined ? {} : { loadReferrers: (propertyId: string, id: string) => this.port.listReferrers!(id, propertyId) }),
    });
    const filled = await this.fillFromHub(itemId, views);
    if (request !== this.computeRequest) return;
    this.computedState.set(filled);
    this.computingState.set(false);
  }

  /** A value past this page's read budget is taken from the Hub, which reads more (saved values only). A failed read keeps "incomplete". */
  private async fillFromHub(itemId: string, views: ReadonlyMap<string, ComputedView>): Promise<ReadonlyMap<string, ComputedView>> {
    if (this.port.getItemComputed === undefined || ![...views.values()].some((view) => view.status === 'incomplete')) return views;
    try {
      const { computed } = await this.port.getItemComputed(itemId);
      return new Map([...views].map(([id, view]) => [id, view.status === 'incomplete' && computed[id] !== undefined ? formatHubValue(computed[id]) : view]));
    } catch {
      return views;
    }
  }

  /** The stored values of another item, for a rollup: `'missing'` when it no longer exists (or is the vault's). */
  private async readStored(itemId: string): Promise<ItemRead> {
    try {
      const response = await this.port.getItemProperties(itemId);
      return new Map(response.values.map((entry) => [entry.propertyId, entry.value as unknown]));
    } catch (error) {
      if (error instanceof SaveSphereError && (error.kind === 'not-found' || error.reason === 'vault-type')) return 'missing';
      throw error;
    }
  }
}
