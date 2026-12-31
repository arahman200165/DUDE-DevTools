import { parsePins } from '@dude-devtools/savesphere';
import type { FieldKind, Pins, ProposalFields } from '@dude-devtools/savesphere';
import type {
  SaveSphereNearDuplicate, SaveSphereNearDuplicatesResponse, SaveSphereOrganizeProposal, SaveSphereOrganizeRequestResponse, SaveSphereProposalFields, SaveSphereProposalStatus,
} from '@dude-devtools/contracts/hub';
import { SaveSphereError, auditEvent, commit } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import { readPins } from '../../item-pins.js';
import type { AiPipeline } from '../pipeline/pipeline.js';
import { contentHashOfItem, eligibleItem } from '../pipeline/source.js';
import type { AcceptInput, ApplyOutcome, OrganizeApplyService, RejectInput, RejectOutcome, UndoOutcome } from './apply-service.js';
import type { NearDuplicateFinder } from './near-duplicates.js';
import type { OrganizeNotes } from './organize-reader.js';
import { suggestionCountOf } from './proposal-store.js';
import type { ProposalRow, ProposalStore, StoredProposal } from './proposal-store.js';

/**
 * The read model and the commands behind the organization routes (32-SS5, Milestone 1032, PD-257), over the proposal store and the apply service. The read model carries what the inbox needs to show a suggestion and nothing
 * more: per field the value, the confidence and a one-line reason, display labels looked up here, the near-duplicates with their small diff and the item's pins. It never carries body text, a prompt or a key.
 */
export const MERGE_HINT = {
  flow: 'merge-by-hand',
  copy: 'These look like the same thing. Nothing is merged for you: open both and use the needs-review and conflict-copy tools to combine them yourself.',
} as const;

export interface OrganizeServiceDeps {
  ctx: SaveSphereContext;
  notes: OrganizeNotes;
  store: ProposalStore;
  apply: OrganizeApplyService;
  nearDuplicates: NearDuplicateFinder;
  pipeline: Pick<AiPipeline, 'enqueueTarget' | 'processors' | 'artifacts'>;
  /** Whether the `organization` task is on and the global pause. */
  settings: () => { organizationEnabled: boolean; paused: boolean };
}

export interface OrganizeService {
  list(query: { itemId?: string; status?: SaveSphereProposalStatus | 'all'; limit?: number }): Promise<SaveSphereOrganizeProposal[]>;
  forItem(itemId: string): Promise<SaveSphereOrganizeProposal | null>;
  accept(proposalId: string, input: AcceptInput, actor: SaveSphereActor): Promise<ApplyOutcome>;
  reject(proposalId: string, input: RejectInput, actor: SaveSphereActor): Promise<RejectOutcome>;
  undo(proposalId: string, actor: SaveSphereActor): UndoOutcome;
  setPins(itemId: string, pins: Pins, actor: SaveSphereActor): { itemId: string; pins: Pins; revision: number };
  /** Takes one pin off (Milestone 1088, PD-287). */
  removePin(itemId: string, field: keyof Pins, actor: SaveSphereActor): { itemId: string; pins: Pins; revision: number };
  request(itemId: string): SaveSphereOrganizeRequestResponse;
  nearDuplicates(itemId: string): Promise<SaveSphereNearDuplicatesResponse>;
}

export function createOrganizeService(deps: OrganizeServiceDeps): OrganizeService {
  const { ctx, notes, store, apply, pipeline } = deps;
  const { items, collections, structure } = notes;

  function nearDuplicatesView(fields: ProposalFields): SaveSphereNearDuplicate[] {
    const out: SaveSphereNearDuplicate[] = [];
    for (const duplicate of fields.nearDuplicates ?? []) {
      const other = items.get(duplicate.itemId);
      if (other === undefined || other.trashedAt !== null) continue;
      out.push({ itemId: duplicate.itemId, title: other.title.slice(0, 300), similarity: duplicate.similarity, reason: duplicate.reason, ...(duplicate.diff === undefined ? {} : { diff: duplicate.diff }) });
    }
    return out.slice(0, 3);
  }

  function fieldsView(fields: ProposalFields, itemType: string, itemTypeId: string | null, hide: readonly FieldKind[]): SaveSphereProposalFields {
    const out: SaveSphereProposalFields = {};
    if (fields.title !== undefined && !hide.includes('title')) out.title = { ...fields.title };
    if (fields.typeId !== undefined && !hide.includes('type_id')) {
      const label = structure.types.get(fields.typeId.value)?.type.name;
      out.typeId = { ...fields.typeId, ...(label === undefined ? {} : { label: label.slice(0, 300) }) };
    }
    if (fields.tags !== undefined && fields.tags.values.length > 0 && !hide.includes('tags')) out.tags = { values: fields.tags.values.map((tag) => ({ ...tag })) };
    if (fields.notebook !== undefined && !hide.includes('notebook')) {
      const label = fields.notebook.collectionId === undefined ? undefined : collections.get(fields.notebook.collectionId)?.name;
      out.notebook = { ...fields.notebook, ...(label === undefined ? {} : { label: label.slice(0, 300) }) };
    }
    if (fields.links !== undefined && fields.links.length > 0 && !hide.includes('links')) {
      out.links = fields.links.map((link) => ({ ...link, kind: link.kind ?? 'related', ...(items.get(link.targetItemId) === undefined ? {} : { label: items.get(link.targetItemId)!.title.slice(0, 300) }) }));
    }
    if (fields.properties !== undefined && fields.properties.length > 0 && !hide.includes('properties')) {
      const defs = new Map((structure.types.get(itemTypeId ?? `builtin:${itemType}`)?.properties ?? []).map((def) => [def.id, def.name]));
      out.properties = fields.properties.map((property) => ({ ...property, ...(defs.has(property.propertyId) ? { label: defs.get(property.propertyId)!.slice(0, 300) } : {}) }));
    }
    return out;
  }

  function viewOf(stored: StoredProposal): SaveSphereOrganizeProposal | undefined {
    const { row, proposal } = stored;
    const item = items.get(row.itemId);
    if (item === undefined) return undefined;
    const open = row.status === 'open';
    const duplicates = nearDuplicatesView(proposal.fields);
    return {
      id: row.artifactId, itemId: row.itemId, status: row.status, createdAt: row.createdAt, decidedAt: row.decidedAt, processor: stored.processor, provider: stored.provider, model: stored.model,
      stale: contentHashOfItem(ctx.db, row.itemId) !== row.contentHash, suggestionCount: open ? row.suggestionCount : suggestionCountOf(proposal.fields),
      fields: fieldsView(proposal.fields, item.type, item.typeId ?? null, open ? row.decidedFields : []), nearDuplicates: duplicates, mergeHint: duplicates.length === 0 ? null : { ...MERGE_HINT },
      pins: readPins(ctx, row.itemId), decidedFields: row.decidedFields, revisionId: row.revisionId,
    };
  }

  async function viewsOf(rows: readonly ProposalRow[]): Promise<SaveSphereOrganizeProposal[]> {
    const out: SaveSphereOrganizeProposal[] = [];
    for (const row of rows) {
      const stored = await store.load(row);
      const view = stored === undefined ? undefined : viewOf(stored);
      if (view !== undefined) out.push(view);
    }
    return out;
  }

  return {
    list: (query) => viewsOf(store.list({ ...(query.itemId === undefined ? {} : { itemId: query.itemId }), status: query.status ?? 'open', limit: query.limit ?? 50 })),
    async forItem(itemId) {
      const row = store.latestOpen(itemId);
      return row === undefined ? null : (await viewsOf([row]))[0] ?? null;
    },
    accept: (proposalId, input, actor) => apply.accept(proposalId, input, actor),
    reject: (proposalId, input, actor) => apply.reject(proposalId, input, actor),
    undo: (proposalId, actor) => apply.undo(proposalId, actor),

    setPins(itemId, pins, actor) {
      const wanted = parsePins(pins);
      if (items.get(itemId) === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
      return commit(ctx, () => {
        const result = items.setPins(itemId, wanted, actor);
        const at = ctx.now();
        if (result.changed) {
          auditEvent(ctx, { event: 'savesphere.ai-pin-set', actor, at, dedupeKey: `ai.pin-set:${itemId}:${result.item.revision}`, detail: { itemId, pins: Object.keys(wanted).length } });
        }
        return { itemId, pins: readPins(ctx, itemId), revision: result.item.revision };
      });
    },

    removePin(itemId, field, actor) {
      if (items.get(itemId) === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
      return commit(ctx, () => {
        const result = items.unsetPins(itemId, [field], actor);
        if (result.changed) {
          auditEvent(ctx, { event: 'savesphere.ai-pin-removed', actor, at: ctx.now(), dedupeKey: `ai.pin-removed:${itemId}:${result.item.revision}`, detail: { itemId, field } });
        }
        return { itemId, pins: readPins(ctx, itemId), revision: result.item.revision };
      });
    },

    request(itemId) {
      if (!eligibleItem(ctx.db, itemId)) throw new SaveSphereError('not-found', 'That item does not exist.');
      const state = deps.settings();
      if (state.paused) return { itemId, queued: false, reason: 'paused' };
      if (!state.organizationEnabled) return { itemId, queued: false, reason: 'task-disabled' };
      const processor = pipeline.processors.get('ai.organize');
      if (processor === undefined || processor.stub === true) return { itemId, queued: false, reason: 'engine-missing' };
      // A fresh proposal replaces the open one (and a recorded failure, which would otherwise stop the job as "already done").
      for (const artifactId of store.artifactsOf(itemId)) if (store.row(artifactId)?.status === 'open') pipeline.artifacts.remove(artifactId);
      for (const row of ctx.db.prepare("SELECT id FROM derived_artifacts WHERE item_id = ? AND kind = 'proposal' AND state = 'failed'").all(itemId) as unknown as Array<{ id: string }>) pipeline.artifacts.remove(row.id);
      const outcome = pipeline.enqueueTarget('ai.organize', { itemId, contentHash: contentHashOfItem(ctx.db, itemId) }, { priority: 0 });
      if (outcome.state !== 'queued') return { itemId, queued: false, reason: 'engine-missing' };
      return outcome.created ? { itemId, queued: true } : { itemId, queued: false, reason: 'already-queued' };
    },

    async nearDuplicates(itemId) {
      if (!eligibleItem(ctx.db, itemId)) throw new SaveSphereError('not-found', 'That item does not exist.');
      const found = await deps.nearDuplicates.find(itemId);
      const duplicates: SaveSphereNearDuplicate[] = [];
      for (const duplicate of found.duplicates) {
        const other = items.get(duplicate.itemId);
        if (other === undefined || other.trashedAt !== null) continue;
        duplicates.push({ itemId: duplicate.itemId, title: other.title.slice(0, 300), similarity: duplicate.similarity, reason: duplicate.reason, ...(duplicate.diff === undefined ? {} : { diff: duplicate.diff }) });
      }
      return { itemId, duplicates, ...(found.reason === undefined ? {} : { reason: found.reason }), mergeHint: { ...MERGE_HINT } };
    },
  };
}

