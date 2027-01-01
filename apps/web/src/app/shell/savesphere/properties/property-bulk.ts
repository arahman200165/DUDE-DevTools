import type { SaveSphereItem, SaveSphereItemPropertiesResponse, SaveSphereItemPropertiesPatchRequest, SaveSphereItemPropertiesWriteResponse, SaveSpherePropertyBulkSetPreview, SaveSpherePropertyBulkSetPreviewRequest } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { sourceOfSelection, typeRowIdOfItem } from '../types/move-model';
import { mapLimit } from './map-limit';
import { sameValue, type StoredValue } from './property-values';

/**
 * The planner of "Set property..." on a selection (32-SS5, Milestone 1010; PD-244; the Destructive-Action Contract in `docs/architecture/SECURITY_ARCHITECTURE.md`): a bulk write overwrites values, so it is two
 * steps. Step one READS the property of every selected item (the Hub computes it in one request where the host has the route, Milestone 1095; nothing is written) and says how many items change, how many already hold the value, how many existing values it overwrites and which could not be read. Step
 * two writes ONE request per item (the Hub's `PATCH /items/:id/properties`, each at the revision step one saw, so a value changed meanwhile is merged and said so, never overwritten blindly) with bounded
 * concurrency, and ends in a summary that names every item that failed. The two-step state machine is `types/confirm-flow.ts`; this file is the pure part. No signal, no Hub client.
 */

/** Items per run: a bigger selection is refused with a sentence (the Hub takes one request per item, so a run reads and then writes each). */
export const BULK_MAX_ITEMS = 200;
export const BULK_READ_CONCURRENCY = 6;
export const BULK_WRITE_CONCURRENCY = 4;

/** The item types that are the vault's: they carry no properties and are never read or written here (PD-264). */
const VAULT_TYPES: ReadonlySet<string> = new Set(['secure-note', 'credential', 'id-record']);

export interface BulkTarget {
  readonly id: string;
  readonly title: string;
}

export type BulkSelection =
  | { readonly ok: true; readonly typeId: string; readonly targets: readonly BulkTarget[]; readonly skipped: number }
  | { readonly ok: false; readonly text: string };

/** The one type of the selection and the items to edit: trashed items are skipped (and counted), a mix of types, the vault, none and too many are refused with a fixed sentence. */
export function bulkSelection(items: readonly SaveSphereItem[]): BulkSelection {
  const live = items.filter((item) => item.trashedAt === null);
  if (items.length === 0) return { ok: false, text: 'Select items first.' };
  if (live.length === 0) return { ok: false, text: 'The selected items are in the trash. Restore them to edit their properties.' };
  if (live.some((item) => VAULT_TYPES.has(item.type))) return { ok: false, text: 'Vault items carry no properties.' };
  const source = sourceOfSelection(live);
  if (!source.ok) return { ok: false, text: source.text.replace('to move them', 'to set a property') };
  if (live.length > BULK_MAX_ITEMS) return { ok: false, text: `Select at most ${BULK_MAX_ITEMS} items to set a property in one go.` };
  return { ok: true, typeId: typeRowIdOfItem(live[0] as SaveSphereItem), targets: live.map((item) => ({ id: item.id, title: item.title })), skipped: items.length - live.length };
}

/** The request as previewed: the apply sends exactly this (frozen at preview time). `value: null` clears the property. */
export interface BulkRequest {
  readonly typeId: string;
  readonly propertyId: string;
  readonly value: StoredValue | null;
  readonly itemIds: readonly string[];
}

export type BulkReading =
  | { readonly itemId: string; readonly status: 'read'; readonly value: StoredValue | null; readonly revision: number }
  | { readonly itemId: string; readonly status: 'failed'; readonly message: string };

export interface BulkChange {
  readonly itemId: string;
  /** The revision the preview saw (0: the item had no value). */
  readonly basedOnRevision: number;
  /** The value the preview saw, the merge base. */
  readonly base: StoredValue | null;
}

export interface BulkPreview {
  readonly total: number;
  readonly changes: readonly BulkChange[];
  /** Items that already hold the value. */
  readonly unchanged: number;
  /** Changes that replace a value the item has now (or clear it): the part the owner must acknowledge. */
  readonly overwrites: number;
  readonly unreadable: readonly { readonly itemId: string; readonly message: string }[];
}

/** The stored value of one property out of an item's property answer (the revision is 0 when the item has none). */
export function readingOf(itemId: string, propertyId: string, response: SaveSphereItemPropertiesResponse): BulkReading {
  const entry = response.values.find((candidate) => candidate.propertyId === propertyId);
  return { itemId, status: 'read', value: (entry?.value ?? null) as StoredValue | null, revision: entry?.revision ?? 0 };
}

export function planBulk(request: BulkRequest, readings: readonly BulkReading[]): BulkPreview {
  const changes: BulkChange[] = [];
  const unreadable: { itemId: string; message: string }[] = [];
  let unchanged = 0;
  let overwrites = 0;
  for (const reading of readings) {
    if (reading.status === 'failed') {
      unreadable.push({ itemId: reading.itemId, message: reading.message });
      continue;
    }
    if (sameValue(reading.value, request.value)) {
      unchanged += 1;
      continue;
    }
    changes.push({ itemId: reading.itemId, basedOnRevision: reading.revision, base: reading.value });
    if (reading.value !== null) overwrites += 1;
  }
  return { total: readings.length, changes, unchanged, overwrites, unreadable };
}

export const bulkNeedsAcknowledgement = (preview: Pick<BulkPreview, 'overwrites'>): boolean => preview.overwrites > 0;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export interface BulkRow { readonly label: string; readonly value: string }

export function bulkRows(preview: BulkPreview): BulkRow[] {
  const rows: BulkRow[] = [
    { label: 'Items selected', value: String(preview.total) },
    { label: 'Items that change', value: String(preview.changes.length) },
    { label: 'Already hold this value', value: String(preview.unchanged) },
    { label: 'Existing values replaced or cleared', value: String(preview.overwrites) },
  ];
  if (preview.unreadable.length > 0) rows.push({ label: 'Could not be read', value: String(preview.unreadable.length) });
  return rows;
}

export const bulkAcknowledgementText = (preview: Pick<BulkPreview, 'overwrites'>): string =>
  `I understand that ${plural(preview.overwrites, 'existing value', 'existing values')} will be replaced or cleared.`;

export function bulkReadFailure(error: unknown): string {
  return error instanceof SaveSphereError ? error.message : 'The item could not be read.';
}

// ---- The apply ----------------------------------------------------------------------------------------------------------------------------------

export type BulkOutcome = 'applied' | 'merged' | 'unchanged' | 'conflict' | 'failed';

export interface BulkItemResult {
  readonly itemId: string;
  readonly outcome: BulkOutcome;
  /** A fixed sentence for a failure. */
  readonly message: string | null;
}

export interface BulkSummary {
  readonly total: number;
  readonly applied: number;
  readonly merged: number;
  readonly unchanged: number;
  readonly conflicts: number;
  readonly failures: readonly BulkItemResult[];
}

export function summarizeBulk(results: readonly BulkItemResult[]): BulkSummary {
  const count = (outcome: BulkOutcome): number => results.filter((result) => result.outcome === outcome).length;
  return { total: results.length, applied: count('applied'), merged: count('merged'), unchanged: count('unchanged'), conflicts: count('conflict'), failures: results.filter((result) => result.outcome === 'failed') };
}

export function bulkResultText(summary: BulkSummary): string {
  const parts = [`${plural(summary.applied, 'item', 'items')} changed`];
  if (summary.merged > 0) parts.push(`${summary.merged} merged with a change made elsewhere`);
  if (summary.conflicts > 0) parts.push(`${plural(summary.conflicts, 'item', 'items')} where another value was kept (see the item)`);
  if (summary.unchanged > 0) parts.push(`${summary.unchanged} already up to date`);
  if (summary.failures.length > 0) parts.push(`${summary.failures.length} failed`);
  return `${parts.join(', ')}.`;
}

/** The outcome of one item's write answer. */
export function outcomeOf(response: SaveSphereItemPropertiesWriteResponse, propertyId: string): BulkItemResult {
  const result = response.results.find((candidate) => candidate.propertyId === propertyId);
  const itemId = response.itemId;
  if (result === undefined) return { itemId, outcome: 'failed', message: 'The Hub did not answer for this property.' };
  if (result.conflict !== null) return { itemId, outcome: 'conflict', message: null };
  if (result.status === 'merged') return { itemId, outcome: 'merged', message: null };
  if (result.status === 'unchanged') return { itemId, outcome: 'unchanged', message: null };
  return { itemId, outcome: 'applied', message: null };
}

export const bulkPatchBody = (request: BulkRequest, change: BulkChange): SaveSphereItemPropertiesPatchRequest => ({
  changes: [{ propertyId: request.propertyId, value: request.value, basedOnRevision: change.basedOnRevision, base: change.base }],
});

export interface BulkPorts {
  readonly getItemProperties: (itemId: string) => Promise<SaveSphereItemPropertiesResponse>;
  readonly updateItemProperties: (itemId: string, body: SaveSphereItemPropertiesPatchRequest) => Promise<SaveSphereItemPropertiesWriteResponse>;
  readonly previewBulkSet?: (propertyId: string, body: SaveSpherePropertyBulkSetPreviewRequest) => Promise<SaveSpherePropertyBulkSetPreview>;
}

/** Step one: reads the property of every item, with bounded concurrency. Never rejects; an item that cannot be read is a `failed` reading. */
export function readBulk(request: BulkRequest, ports: Pick<BulkPorts, 'getItemProperties'>): Promise<BulkReading[]> {
  return mapLimit(request.itemIds, BULK_READ_CONCURRENCY, async (itemId): Promise<BulkReading> => {
    try {
      return readingOf(itemId, request.propertyId, await ports.getItemProperties(itemId));
    } catch (error) {
      return { itemId, status: 'failed', message: bulkReadFailure(error) };
    }
  });
}

/** Step one, whole: the Hub's preview where there is one (it rejects a value it would not take), else this device reads every item. Writes nothing. */
export async function previewBulk(request: BulkRequest, ports: Pick<BulkPorts, 'getItemProperties' | 'previewBulkSet'>): Promise<BulkPreview> {
  if (ports.previewBulkSet === undefined) return planBulk(request, await readBulk(request, ports));
  const preview = await ports.previewBulkSet(request.propertyId, { value: request.value, itemIds: [...request.itemIds] });
  return { ...preview, changes: preview.changes.map((change) => ({ ...change, base: change.base as StoredValue | null })) };
}

/** Step two: one request per changing item, with bounded concurrency. Never rejects; an item that fails is a `failed` result with the fixed sentence. */
export function applyBulk(request: BulkRequest, preview: BulkPreview, ports: Pick<BulkPorts, 'updateItemProperties'>): Promise<BulkItemResult[]> {
  return mapLimit(preview.changes, BULK_WRITE_CONCURRENCY, async (change): Promise<BulkItemResult> => {
    try {
      return { ...outcomeOf(await ports.updateItemProperties(change.itemId, bulkPatchBody(request, change)), request.propertyId), itemId: change.itemId };
    } catch (error) {
      return { itemId: change.itemId, outcome: 'failed', message: error instanceof SaveSphereError ? error.message : 'The item could not be changed.' };
    }
  });
}
