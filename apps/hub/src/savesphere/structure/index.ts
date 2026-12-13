import type { SaveSphereContext } from '../context.js';
import { seedBuiltinProperties } from './builtin-seed.js';
import { createItemPropertiesService } from './item-properties-service.js';
import type { ItemPropertiesService } from './item-properties-service.js';
import { createPropertiesService } from './properties-service.js';
import type { PropertiesService } from './properties-service.js';
import { createTypesService } from './types-service.js';
import type { TypesService } from './types-service.js';

export * from './builtin-seed.js';
export * from './item-properties-service.js';
export * from './promotion-job.js';
export * from './properties-service.js';
export * from './property-index.js';
export * from './revisions.js';
export * from './types-service.js';

/**
 * The SaveSphere structure services (32-SS5, Milestone 1007, PD-243, PD-244): owner-defined types, property definitions and one item's property values, over the same context as the notes-core services (one
 * clock, one id source, the audit drain). `bindPromotion` is how `run` hands the queue to the services: creating or renaming a property then queues the one-time `source_meta` promotion for its type.
 */
export interface StructureServices {
  types: TypesService;
  properties: PropertiesService;
  itemProperties: ItemPropertiesService;
  /** Binds what runs when a definition is created or renamed (the queue enqueue of `structure.promote-source-meta`); absent, nothing is queued and the per-item promotion of `get` still runs. */
  bindPromotion(queue: (typeId: string) => void): void;
}

export function createStructureServices(ctx: SaveSphereContext): StructureServices {
  let promote: ((typeId: string) => void) | undefined;
  seedBuiltinProperties(ctx);
  const types = createTypesService(ctx);
  const properties = createPropertiesService(ctx, { definitionChanged: (typeId) => { try { promote?.(typeId); } catch { /* a queue that refuses never fails the definition that was already saved */ } } });
  const itemProperties = createItemPropertiesService(ctx);
  return { types, properties, itemProperties, bindPromotion: (queue) => { promote = queue; } };
}
