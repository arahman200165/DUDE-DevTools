import { ORGANIZE_FIELD_KINDS, applyProposal, normalizeTagName, parseProposal, pinForField, pinnedFields } from '@dude-devtools/savesphere';
import type { AppliedField, FieldKind, ItemPatch, ItemPropertyValue, ItemSnapshot, PinField, PriorEvent, Proposal, ProposalFields, SkippedField } from '@dude-devtools/savesphere';
import { SaveSphereError, auditEvent, commit } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import { AI_ACTOR, noteManualChange, readPins } from '../../item-pins.js';
import type { ItemMetaPatch } from '../../items-service.js';
import { loadStructureRevision, markStructureRevisionUndone, recordStructureRevision } from '../../structure/revisions.js';
import type { OrganizeNotes, OrganizeReader } from './organize-reader.js';
import type { PriorStore } from './prior-store.js';
import { suggestedKinds, suggestionCountOf } from './proposal-store.js';
import type { ProposalMode, ProposalStatus, ProposalStore, StoredProposal } from './proposal-store.js';

/**
 * The ONE place a stored proposal becomes a change (32-SS5, Milestone 1032, PD-257, PD-254). It runs the portable allowlist (`applyProposal`: a pure function that can only produce an `ItemPatch`) and then performs
 * that patch ONLY through the existing services (items, tags, collections, links, types, item properties), all in ONE transaction, as the actor "AI" (`AI_ACTOR`): the writes of an applied proposal are attributed to
 * AI in the history (`item_revisions.actor`), never pin a field, never mark the item owner-edited and never take it out of the inbox. One `structure_revisions` row of kind `ai-organize` records what each part replaced,
 * which is what `undo` reads: each part is put back only while it still has the value the apply gave it, so an edit the owner made since is never overwritten.
 *
 * Two entry points, one path. `accept` is the owner's choice (mode `suggest`: any named field, no threshold; the owner may give `edits`, which are validated by the SAME allowlist as a new proposal with confidence 1,
 * and which, being the owner's own value, pin the field). `autoApply` is the pipeline's, right after a proposal is stored: only the field kinds the owner opted into, only at or above the threshold, only an item still in
 * the inbox that the owner has not edited, never a link, never anything that creates a tag or a notebook. A proposal made from content that has changed since is refused (`stale-proposal`).
 */
export interface AiOrganizeLog {
  itemId: string;
  proposalId: string;
  startRevision: number;
  endRevision: number;
  title?: { before: string; after: string };
  typeMove?: { revisionId: string; fromTypeId: string; toTypeId: string };
  /** The tags the apply added to the item (a tag it created is left in place on undo; only the item's membership goes). */
  addedTags: string[];
  createdTags: string[];
  collection?: { id: string; created: boolean };
  /** The ids of the links the apply created. */
  links: string[];
  properties: Array<{ propertyId: string; before: ItemPropertyValue | null; after: ItemPropertyValue }>;
}

export interface ProposalEdits {
  title?: string;
  typeId?: string;
  tags?: readonly string[];
  collectionId?: string;
  newCollectionName?: string;
}

export interface AcceptInput {
  fields?: readonly FieldKind[];
  edits?: ProposalEdits;
}

export interface ApplyOutcome {
  proposalId: string;
  itemId: string;
  mode: ProposalMode;
  applied: AppliedField[];
  skipped: SkippedField[];
  revisionId: string | null;
  status: ProposalStatus;
}

export interface UndoOutcome {
  proposalId: string;
  itemId: string;
  restored: number;
  skipped: number;
  pinned: PinField[];
  status: ProposalStatus;
}

export interface RejectInput {
  fields?: readonly FieldKind[];
  neverSuggestTags?: readonly string[];
}

export interface RejectOutcome {
  proposalId: string;
  itemId: string;
  rejected: FieldKind[];
  pinned: PinField[];
  blockedTags: number;
  status: ProposalStatus;
}

export interface OrganizeAutoSettings {
  organizeAutoFields: readonly FieldKind[];
  autoApplyThreshold: number;
}

export interface OrganizeApplyDeps {
  ctx: SaveSphereContext;
  notes: OrganizeNotes;
  store: ProposalStore;
  prior: PriorStore;
  reader: OrganizeReader;
  settings: () => OrganizeAutoSettings;
}

export interface OrganizeApplyService {
  accept(proposalId: string, input: AcceptInput, actor: SaveSphereActor): Promise<ApplyOutcome>;
  /** The pipeline's automatic apply of a stored proposal; undefined when the owner enabled no field kind or nothing was eligible. */
  autoApply(proposalId: string): Promise<ApplyOutcome | undefined>;
  reject(proposalId: string, input: RejectInput, actor: SaveSphereActor): Promise<RejectOutcome>;
  undo(proposalId: string, actor: SaveSphereActor): UndoOutcome;
}

/** A skip that means "there is nothing left to do for this field" (the item already has it), so the field is settled and no longer a suggestion. */
const SETTLED_SKIPS: ReadonlySet<string> = new Set(['unchanged', 'duplicate', 'already-set']);
const EDIT_REASON = 'Edited by the owner.';

const tagKey = (name: string): string => normalizeTagName(name) ?? name;

export function createOrganizeApplyService(deps: OrganizeApplyDeps): OrganizeApplyService {
  const { ctx, notes, store, prior, reader } = deps;
  const { items, tags, collections, links, structure } = notes;

  function requireOpen(proposalId: string): { row: NonNullable<ReturnType<ProposalStore['row']>> } {
    const row = store.row(proposalId);
    if (row === undefined) throw new SaveSphereError('not-found', 'That suggestion does not exist.');
    return { row };
  }

  async function loadStored(proposalId: string): Promise<StoredProposal> {
    const { row } = requireOpen(proposalId);
    const stored = await store.load(row);
    if (stored === undefined) throw new SaveSphereError('not-found', 'That suggestion can no longer be read.');
    return stored;
  }

  /** The proposal with the owner's own values in place of the suggested ones (confidence 1; the allowlist still validates every one). */
  function withEdits(proposal: Proposal, edits: ProposalEdits): { proposal: Proposal; kinds: FieldKind[] } {
    if (edits.collectionId !== undefined && edits.newCollectionName !== undefined) throw new SaveSphereError('invalid', 'Choose an existing notebook or name a new one, not both.');
    const fields = { ...proposal.fields };
    const kinds: FieldKind[] = [];
    if (edits.title !== undefined) { fields.title = { value: edits.title, confidence: 1, reason: EDIT_REASON }; kinds.push('title'); }
    if (edits.typeId !== undefined) { fields.typeId = { value: edits.typeId, confidence: 1, reason: EDIT_REASON }; kinds.push('type_id'); }
    if (edits.tags !== undefined) {
      const known = new Set(tags.list().map((tag) => tagKey(tag.name)));
      fields.tags = { values: edits.tags.map((name) => ({ name, isNew: !known.has(tagKey(name)), confidence: 1, reason: EDIT_REASON })) };
      kinds.push('tags');
    }
    if (edits.collectionId !== undefined) { fields.notebook = { collectionId: edits.collectionId, confidence: 1, reason: EDIT_REASON }; kinds.push('notebook'); }
    else if (edits.newCollectionName !== undefined) { fields.notebook = { newName: edits.newCollectionName, confidence: 1, reason: EDIT_REASON }; kinds.push('notebook'); }
    // The owner's values go through the SAME strict parser as a model answer (limits, shapes, no unknown key) before the allowlist sees them.
    const owned: ProposalFields = {};
    if (fields.title !== undefined) owned.title = fields.title;
    if (fields.typeId !== undefined) owned.typeId = fields.typeId;
    if (fields.tags !== undefined) owned.tags = fields.tags;
    if (fields.notebook !== undefined) owned.notebook = fields.notebook;
    if (fields.links !== undefined) owned.links = fields.links;
    if (fields.properties !== undefined) owned.properties = fields.properties;
    const parsed = parseProposal(owned, { itemId: proposal.itemId, contentHash: proposal.contentHash, processor: proposal.processor, createdAt: proposal.createdAt });
    if (!parsed.ok) throw new SaveSphereError('invalid', 'One of the edited values is not acceptable.');
    return { proposal: { ...proposal, fields: { ...parsed.proposal.fields, ...(fields.nearDuplicates === undefined ? {} : { nearDuplicates: fields.nearDuplicates }) } }, kinds };
  }

  /** Performs an allowlisted patch through the existing services. Inside the caller's transaction; throws to roll everything back. */
  function perform(snapshot: ItemSnapshot, patch: ItemPatch, proposalId: string): AiOrganizeLog {
    const itemId = snapshot.id;
    const log: AiOrganizeLog = { itemId, proposalId, startRevision: items.get(itemId)!.revision, endRevision: 0, addedTags: [], createdTags: [], links: [], properties: [] };

    // The type first (the properties below belong to the type the item will have).
    if (patch.typeId !== undefined && snapshot.typeRowId !== null && patch.typeId !== snapshot.typeRowId) {
      const selection = { fromTypeId: snapshot.typeRowId, toTypeId: patch.typeId, itemIds: [itemId] };
      const plan = structure.types.planMove(selection);
      const moved = structure.types.applyMove(selection, plan.digest, AI_ACTOR);
      log.typeMove = { revisionId: moved.revisionId, fromTypeId: snapshot.typeRowId, toTypeId: patch.typeId };
    }

    if (patch.setProperties !== undefined && patch.setProperties.length > 0) {
      const stored = new Map(structure.itemProperties.get(itemId).values.map((value) => [value.propertyId, value]));
      const response = structure.itemProperties.write(itemId, patch.setProperties.map((entry) => ({ propertyId: entry.propertyId, value: entry.value, basedOnRevision: stored.get(entry.propertyId)?.revision ?? 0 })), AI_ACTOR);
      for (const result of response.results) {
        if (result.value === null) continue;
        log.properties.push({ propertyId: result.propertyId, before: stored.get(result.propertyId)?.value ?? null, after: result.value });
      }
    }

    // Title, tags and the notebook are ONE edit (one revision) through the items service.
    const current = items.get(itemId)!;
    const meta: ItemMetaPatch = {};
    if (patch.title !== undefined && patch.title !== current.title) { meta.title = patch.title; log.title = { before: current.title, after: patch.title }; }
    const known = new Set(tags.list().map((tag) => tagKey(tag.name)));
    const have = new Set(current.tags.map(tagKey));
    const adding = (patch.addTags ?? []).filter((name) => !have.has(tagKey(name)));
    if (adding.length > 0) {
      meta.tags = [...current.tags, ...adding];
      log.addedTags = adding.map(tagKey);
      log.createdTags = adding.filter((name) => !known.has(tagKey(name))).map(tagKey);
    }
    let collectionId = patch.addToCollectionId;
    let created = false;
    if (collectionId === undefined && patch.createCollection !== undefined) {
      collectionId = collections.create({ name: patch.createCollection.name }, AI_ACTOR).id;
      created = true;
    }
    if (collectionId !== undefined && !current.collectionIds.includes(collectionId)) {
      meta.collectionIds = [...current.collectionIds, collectionId];
      log.collection = { id: collectionId, created };
    }
    if (Object.keys(meta).length > 0) items.update(itemId, { basedOnRevision: current.revision, patch: meta }, AI_ACTOR);

    for (const link of patch.addLinks ?? []) {
      const exists = links.listFrom(itemId).some((existing) => existing.toItemId === link.targetItemId && existing.kind === link.kind);
      if (exists) continue;
      log.links.push(links.create({ fromItemId: itemId, toItemId: link.targetItemId, kind: link.kind }, { deviceId: null }).id);
    }

    log.endRevision = items.get(itemId)!.revision;
    return log;
  }

  const priorEventsOf = (patch: ItemPatch, outcome: 'accepted'): PriorEvent[] => [
    ...(patch.addTags ?? []).map((name): PriorEvent => ({ kind: 'tag', key: tagKey(name), outcome })),
    ...(patch.addToCollectionId === undefined ? [] : [{ kind: 'destination' as const, key: patch.addToCollectionId, outcome }]),
  ];

  /** The shared apply: the allowlist, the writes, the record and the decision, in ONE transaction. */
  function applyStored(
    stored: StoredProposal,
    options: { kinds: readonly FieldKind[]; mode: ProposalMode; threshold?: number; edits?: ProposalEdits; auditActor: SaveSphereActor },
  ): ApplyOutcome {
    const { row } = stored;
    return commit(ctx, () => {
      const snapshot = reader.snapshot(row.itemId);
      if (snapshot === undefined || snapshot.trashed === true) throw new SaveSphereError('not-found', 'That item does not exist.');
      if (snapshot.contentHash !== row.contentHash) throw new SaveSphereError('stale-proposal', 'The item changed since this suggestion was made. Ask for a new one.');
      const edited = options.edits === undefined ? { proposal: stored.proposal, kinds: [] as FieldKind[] } : withEdits(stored.proposal, options.edits);
      const kinds = ORGANIZE_FIELD_KINDS.filter((kind) => options.kinds.includes(kind) && !row.decidedFields.includes(kind));
      const policy = reader.policy(row.itemId, {
        mode: options.mode, acceptFields: kinds, ...(options.threshold === undefined ? {} : { threshold: options.threshold }), proposal: edited.proposal, prior: prior.load(), allowNew: options.mode === 'suggest',
      });
      const result = applyProposal(snapshot, edited.proposal, policy);
      const stale = result.skipped.find((skip) => skip.field === 'proposal' && skip.reason === 'stale');
      if (stale !== undefined) throw new SaveSphereError('stale-proposal', 'The item changed since this suggestion was made. Ask for a new one.');
      const at = ctx.now();
      let revisionId: string | null = null;
      if (result.applied.length > 0) {
        const log = perform(snapshot, result.patch, row.artifactId);
        if (log.endRevision > log.startRevision) {
          ctx.db.prepare("UPDATE item_revisions SET actor = 'ai' WHERE item_id = ? AND revision > ? AND revision <= ?").run(row.itemId, log.startRevision, log.endRevision);
        }
        revisionId = recordStructureRevision(ctx, 'ai-organize', row.itemId, result.applied.length, log, at);
        prior.record(priorEventsOf(result.patch, 'accepted'), at);
        // The owner's own edited value is the owner's decision: pin it (and the item counts as owner-edited). A plain accept pins nothing.
        const pinned = edited.kinds.filter((kind) => result.applied.some((applied) => applied.field === kind)).flatMap((kind) => { const pin = pinForField(kind); return pin === null ? [] : [pin]; });
        if (pinned.length > 0) noteManualChange(ctx, row.itemId, { kind: 'owner' }, pinned, at);
      }
      // A field is settled when it applied, or when there was nothing left to do for it; the rest (pinned, below the threshold, invalid) stays a suggestion.
      const settled = kinds.filter((kind) => result.applied.some((applied) => applied.field === kind) || (result.skipped.some((skip) => skip.field === kind) && result.skipped.filter((skip) => skip.field === kind).every((skip) => SETTLED_SKIPS.has(skip.reason))));
      const remaining = suggestionCountOf(stored.proposal.fields, [...row.decidedFields, ...settled]);
      const decided = settled.length === 0 && revisionId === null ? row : store.decide(row.artifactId, { kinds: settled, accepted: result.applied.length > 0, remaining, mode: options.mode, ...(revisionId === null ? {} : { revisionId }), at });
      if (result.applied.length > 0) {
        auditEvent(ctx, {
          event: 'savesphere.ai-proposal-applied', actor: options.auditActor, at, dedupeKey: `ai.proposal-applied:${row.artifactId}:${revisionId}`,
          detail: { itemId: row.itemId, proposalId: row.artifactId, mode: options.mode, fields: result.applied.length, skipped: result.skipped.length },
        });
      }
      return { proposalId: row.artifactId, itemId: row.itemId, mode: options.mode, applied: result.applied, skipped: result.skipped, revisionId, status: decided.status };
    });
  }

  return {
    async accept(proposalId, input, actor) {
      const stored = await loadStored(proposalId);
      if (stored.row.status !== 'open') throw new SaveSphereError('proposal-decided', 'This suggestion was already decided.');
      const suggested = suggestedKinds(stored.proposal.fields);
      const requested = input.fields ?? suggested;
      const editedKinds = input.edits === undefined ? [] : withEdits(stored.proposal, input.edits).kinds;
      return applyStored(stored, { kinds: [...new Set([...requested, ...editedKinds])], mode: 'suggest', ...(input.edits === undefined ? {} : { edits: input.edits }), auditActor: actor });
    },

    async autoApply(proposalId) {
      const settings = deps.settings();
      const kinds = ORGANIZE_FIELD_KINDS.filter((kind) => kind !== 'links' && settings.organizeAutoFields.includes(kind));
      if (kinds.length === 0) return undefined;
      const stored = await loadStored(proposalId);
      if (stored.row.status !== 'open') return undefined;
      const snapshot = reader.snapshot(stored.row.itemId);
      if (snapshot === undefined || !snapshot.inInbox || snapshot.ownerEdited) return undefined;
      return applyStored(stored, { kinds, mode: 'auto', threshold: settings.autoApplyThreshold, auditActor: AI_ACTOR });
    },

    async reject(proposalId, input, actor) {
      const stored = await loadStored(proposalId);
      const { row } = stored;
      if (row.status !== 'open') throw new SaveSphereError('proposal-decided', 'This suggestion was already decided.');
      const open = suggestedKinds(stored.proposal.fields).filter((kind) => !row.decidedFields.includes(kind));
      const kinds = ORGANIZE_FIELD_KINDS.filter((kind) => open.includes(kind) && (input.fields === undefined || input.fields.includes(kind)));
      return commit(ctx, () => {
        const at = ctx.now();
        const events: PriorEvent[] = [];
        if (kinds.includes('tags')) for (const tag of stored.proposal.fields.tags?.values ?? []) events.push({ kind: 'tag', key: tagKey(tag.name), outcome: 'rejected' });
        const destination = stored.proposal.fields.notebook?.collectionId;
        if (kinds.includes('notebook') && destination !== undefined) events.push({ kind: 'destination', key: destination, outcome: 'rejected' });
        const never = [...new Set((input.neverSuggestTags ?? []).map(tagKey))];
        for (const name of never) events.push({ kind: 'tag', key: name, outcome: 'never' });
        prior.record(events, at);
        const pinned = kinds.flatMap((kind) => { const pin = pinForField(kind); return pin === null ? [] : [pin]; });
        const before = pinnedFields(readPins(ctx, row.itemId));
        if (pinned.length > 0) items.setPins(row.itemId, Object.fromEntries(pinned.map((pin) => [pin, true])), actor);
        const added = pinned.filter((pin) => !before.includes(pin));
        const decided = store.decide(row.artifactId, { kinds, accepted: false, remaining: suggestionCountOf(stored.proposal.fields, [...row.decidedFields, ...kinds]), at });
        auditEvent(ctx, {
          event: 'savesphere.ai-proposal-rejected', actor, at, dedupeKey: `ai.proposal-rejected:${row.artifactId}:${decided.decidedFields.join('+')}`,
          detail: { itemId: row.itemId, proposalId: row.artifactId, fields: kinds.length, pinned: added.length, blocked: never.length },
        });
        return { proposalId: row.artifactId, itemId: row.itemId, rejected: kinds, pinned: added, blockedTags: never.length, status: decided.status };
      });
    },

    undo(proposalId, actor) {
      const { row } = requireOpen(proposalId);
      if (row.revisionId === null) throw new SaveSphereError('not-found', 'There is nothing to undo for this suggestion.');
      return commit(ctx, () => {
        const revision = loadStructureRevision<AiOrganizeLog>(ctx, row.revisionId!, 'ai-organize');
        if (revision.undoneAt !== null) throw new SaveSphereError('invalid', 'That change was already taken back.');
        const log = revision.payload;
        const at = ctx.now();
        let restored = 0;
        let skipped = 0;
        const touched = new Set<FieldKind>();

        for (const id of log.links) {
          if (links.get(id) !== undefined && links.remove(id, { deviceId: null })) { restored += 1; touched.add('links'); } else skipped += 1;
        }
        if (log.properties.length > 0) {
          const stored = new Map(structure.itemProperties.get(log.itemId).values.map((value) => [value.propertyId, value]));
          const changes = log.properties.flatMap((entry) => {
            const now = stored.get(entry.propertyId);
            if (now === undefined || JSON.stringify(now.value) !== JSON.stringify(entry.after)) { skipped += 1; return []; }
            return [{ propertyId: entry.propertyId, value: entry.before, basedOnRevision: now.revision }];
          });
          if (changes.length > 0) { structure.itemProperties.write(log.itemId, changes, AI_ACTOR); restored += changes.length; touched.add('properties'); }
        }
        if (log.typeMove !== undefined) {
          const result = structure.types.undoMove(log.typeMove.revisionId, AI_ACTOR);
          restored += result.restored;
          skipped += result.skipped;
          if (result.restored > 0) touched.add('type_id');
        }
        const current = items.get(log.itemId);
        if (current !== undefined) {
          const meta: ItemMetaPatch = {};
          if (log.title !== undefined) { if (current.title === log.title.after) { meta.title = log.title.before; restored += 1; touched.add('title'); } else skipped += 1; }
          const removing = log.addedTags.filter((name) => current.tags.some((tag) => tagKey(tag) === name));
          skipped += log.addedTags.length - removing.length;
          if (removing.length > 0) { meta.tags = current.tags.filter((tag) => !removing.includes(tagKey(tag))); restored += removing.length; touched.add('tags'); }
          if (log.collection !== undefined) { if (current.collectionIds.includes(log.collection.id)) { meta.collectionIds = current.collectionIds.filter((id) => id !== log.collection!.id); restored += 1; touched.add('notebook'); } else skipped += 1; }
          if (Object.keys(meta).length > 0) items.update(log.itemId, { basedOnRevision: current.revision, patch: meta }, AI_ACTOR);
        }
        markStructureRevisionUndone(ctx, revision.id, at);
        store.markUndone(row.artifactId);

        // Taking an applied change back is the owner's rejection of it: the fields are pinned and counted in the prior.
        const pins = [...touched].flatMap((kind) => { const pin = pinForField(kind); return pin === null ? [] : [pin]; });
        const before = pinnedFields(readPins(ctx, log.itemId));
        if (pins.length > 0) noteManualChange(ctx, log.itemId, actor, pins, at);
        prior.record([
          ...(touched.has('tags') ? log.addedTags.map((name): PriorEvent => ({ kind: 'tag', key: name, outcome: 'rejected' })) : []),
          ...(touched.has('notebook') && log.collection !== undefined ? [{ kind: 'destination' as const, key: log.collection.id, outcome: 'rejected' as const }] : []),
        ], at);
        auditEvent(ctx, { event: 'savesphere.ai-proposal-undone', actor, at, dedupeKey: `ai.proposal-undone:${row.artifactId}:${revision.id}`, detail: { itemId: log.itemId, proposalId: row.artifactId, restored, skipped } });
        return { proposalId: row.artifactId, itemId: log.itemId, restored, skipped, pinned: pins.filter((pin) => !before.includes(pin)), status: store.row(row.artifactId)?.status ?? row.status };
      });
    },
  };
}
