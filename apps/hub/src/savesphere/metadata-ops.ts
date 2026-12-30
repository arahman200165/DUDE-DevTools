import type { ItemMeta } from '@dude-devtools/savesphere';
import type { SaveSphereCardState, SaveSphereReminder, SaveSphereReplicaPropertyOutcome, SaveSphereTaskState } from '@dude-devtools/contracts/hub';
import { applyOnce } from './change-feed.js';
import type { AppliedOutcome } from './change-feed.js';
import { SaveSphereError } from './context.js';
import type { SaveSphereContext } from './context.js';
import type { CollectionsService } from './collections-service.js';
import type { ItemMetaPatch, ItemsService, UpdateItemStatus } from './items-service.js';
import type { LinksService } from './links-service.js';
import { applyOwnerOp, isOwnerOp } from './owner-ops.js';
import type { OwnerOp, ReplicaOpContext } from './owner-ops.js';
import type { TagsService } from './tags-service.js';
import type { StructureServices } from './structure/index.js';
import { applyStructureOp, isStructureOp } from './structure-ops.js';
import type { StructureOp } from './structure-ops.js';

/**
 * The metadata outbox operations a replica pushes (32-SS2, Milestone 865, PD-158; defined here because `@dude-devtools/savesphere` does not carry an
 * operation shape yet, and the Milestone 866 and 867 route schemas should mirror this union). Each carries ids the replica minted, so a create
 * replays harmlessly, and is applied at most once per `(deviceId, opId)` by `applyOnce`. A refused operation throws a `SaveSphereError` and
 * leaves no `applied_ops` row: the route reports it per operation. Document updates are not metadata operations (they have their own feed).
 */
export type MetadataOp =
  | { type: 'item.create'; id: string; itemType: string; title?: string; pinned?: boolean; archived?: boolean; tags?: string[]; collectionIds?: string[] }
  | { type: 'item.update'; id: string; basedOnRevision: number; patch: ItemMetaPatch; base?: ItemMeta }
  | { type: 'item.trash'; id: string }
  | { type: 'item.restore'; id: string }
  | { type: 'collection.create'; id: string; name: string; parentId?: string | null }
  | { type: 'collection.rename'; id: string; name: string }
  | { type: 'collection.move'; id: string; parentId: string | null }
  | { type: 'collection.trash'; id: string }
  | { type: 'collection.restore'; id: string }
  | { type: 'member.add'; itemId: string; collectionId: string }
  | { type: 'member.remove'; itemId: string; collectionId: string }
  | { type: 'tag.add'; itemId: string; name: string }
  | { type: 'tag.remove'; itemId: string; name: string }
  | { type: 'link.create'; id?: string; fromItemId: string; toItemId: string; kind: 'related' | 'source'; fromBlockId?: string | null; toBlockId?: string | null; label?: string | null }
  | { type: 'link.remove'; id: string };

export interface MetadataOpEnvelope {
  /** Unique per device; with the device id it is the idempotency key. */
  opId: string;
  /** When the edit was made on the device (ISO-8601 UTC). */
  at: string;
  /** A metadata operation, a structure operation (`structure-ops.ts`, Milestone 1021) or an owner operation (`owner-ops.ts`, Milestone 1080). */
  op: MetadataOp | StructureOp | OwnerOp;
}

export interface MetadataOpOutcome {
  type: MetadataOp['type'] | StructureOp['type'] | OwnerOp['type'];
  /** For `link.create`: the link's id. */
  linkId?: string;
  /** Structure operations (Milestone 1021): what the Hub stored, for the replica to adopt (see `SaveSphereReplicaStructureOutcome`). */
  property?: SaveSphereReplicaPropertyOutcome;
  task?: SaveSphereTaskState;
  completionId?: string;
  reminder?: SaveSphereReminder;
  itemId?: string;
  created?: boolean;
  restored?: boolean;
  card?: SaveSphereCardState;
  /** For `item.update`: how the edit landed. */
  status?: UpdateItemStatus;
  conflictCopyId?: string;
  /** For `item.update`: the edit reached an item that is in the trash elsewhere (PD-159). It was applied, the item stays trashed and is flagged for review; never dropped. */
  deletedEdit?: true;
}

export interface MetadataServices {
  items: ItemsService;
  collections: CollectionsService;
  tags: TagsService;
  links: LinksService;
  /** Properties, tasks, reminders and the journal (Milestone 1021). Without it the structure operations are refused. */
  structure?: StructureServices;
}

export interface MetadataOpApplier {
  /**
   * Applies one operation from a device exactly once; a replay answers with the first application's feed position. `context` carries what the structure operations need beyond the services: the owner key of the
   * journal ids, the flashcard service and, for owner operations, the comment service.
   */
  apply(deviceId: string, envelope: MetadataOpEnvelope, context?: ReplicaOpContext): AppliedOutcome<MetadataOpOutcome>;
}

export function createMetadataOpApplier(ctx: SaveSphereContext, services: MetadataServices): MetadataOpApplier {
  return {
    apply(deviceId, envelope, context = {}) {
      if (deviceId.length === 0 || envelope.opId.length === 0 || envelope.opId.length > 128) {
        throw new SaveSphereError('invalid', 'An operation needs a device id and an op id of 1 to 128 characters.');
      }
      const actor = { kind: 'device', id: deviceId } as const;
      const { op } = envelope;
      const run = (): MetadataOpOutcome => {
        if (isStructureOp(op)) {
          if (services.structure === undefined) throw new SaveSphereError('invalid', 'Structure operations are not available.');
          return applyStructureOp(ctx, services.structure, deviceId, op, envelope.at, context);
        }
        if (isOwnerOp(op)) return applyOwnerOp(ctx, services, deviceId, op, envelope.at, context);
        switch (op.type) {
          case 'item.create': {
            // A journal entry has a DETERMINISTIC id (Milestone 1017, PD-249): two replicas that each created today's entry offline send the same id. The second create is an OPEN of the item that exists
            // (a trashed one is restored), never an `exists` refusal and never a `conflict-of` copy; their `date` and `period` property writes are equal values and merge as `unchanged`.
            if (op.itemType === 'journal') {
              const existing = services.items.get(op.id);
              if (existing?.type === 'journal') {
                if (existing.trashedAt !== null) services.items.restore(op.id, actor);
                return { type: op.type };
              }
            }
            const fields = {
              id: op.id,
              ...(op.title === undefined ? {} : { title: op.title }),
              ...(op.pinned === undefined ? {} : { pinned: op.pinned }),
              ...(op.archived === undefined ? {} : { archived: op.archived }),
              ...(op.tags === undefined ? {} : { tags: op.tags }),
              ...(op.collectionIds === undefined ? {} : { collectionIds: op.collectionIds }),
            };
            // A canvas has its own create: it also makes the empty canvas document (Milestone 1080, offline "New canvas").
            if (op.itemType === 'canvas') services.items.createCanvas(fields, actor);
            else services.items.create({ ...fields, type: op.itemType }, actor);
            return { type: op.type };
          }
          case 'item.update': {
            const result = services.items.update(op.id, { basedOnRevision: op.basedOnRevision, patch: op.patch, at: envelope.at, ...(op.base === undefined ? {} : { base: op.base }) }, actor);
            return {
              type: op.type, status: result.status,
              ...(result.conflictCopyId === undefined ? {} : { conflictCopyId: result.conflictCopyId }),
              ...(result.item.deletedEdit ? { deletedEdit: true as const } : {}),
            };
          }
          case 'item.trash': services.items.trash(op.id, actor); return { type: op.type };
          case 'item.restore': services.items.restore(op.id, actor); return { type: op.type };
          case 'collection.create':
            services.collections.create({ id: op.id, name: op.name, ...(op.parentId === undefined ? {} : { parentId: op.parentId }) }, actor);
            return { type: op.type };
          case 'collection.rename': services.collections.rename(op.id, op.name, actor); return { type: op.type };
          case 'collection.move': services.collections.move(op.id, op.parentId, actor); return { type: op.type };
          case 'collection.trash': services.collections.trash(op.id, actor); return { type: op.type };
          case 'collection.restore': services.collections.restore(op.id, actor); return { type: op.type };
          case 'member.add': services.collections.addItem(op.collectionId, op.itemId, actor); return { type: op.type };
          case 'member.remove': services.collections.removeItem(op.collectionId, op.itemId, actor); return { type: op.type };
          case 'tag.add': services.tags.addToItem(op.itemId, op.name, actor); return { type: op.type };
          case 'tag.remove': services.tags.removeFromItem(op.itemId, op.name, actor); return { type: op.type };
          case 'link.create': {
            const link = services.links.create({ ...(op.id === undefined ? {} : { id: op.id }), fromItemId: op.fromItemId, toItemId: op.toItemId, kind: op.kind, fromBlockId: op.fromBlockId ?? null, toBlockId: op.toBlockId ?? null, label: op.label ?? null }, { deviceId });
            return { type: op.type, linkId: link.id };
          }
          case 'link.remove': services.links.remove(op.id, { deviceId }); return { type: op.type };
          default: throw new SaveSphereError('invalid', 'Unknown metadata operation.');
        }
      };
      const outcome = applyOnce(ctx.db, deviceId, envelope.opId, ctx.now(), run);
      ctx.drainAudit?.();
      return outcome;
    },
  };
}
