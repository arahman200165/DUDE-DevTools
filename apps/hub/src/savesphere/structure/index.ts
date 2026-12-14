import { createCollectionsService } from '../collections-service.js';
import type { CollectionsService } from '../collections-service.js';
import type { SaveSphereContext } from '../context.js';
import type { ItemsService } from '../items-service.js';
import { seedBuiltinProperties } from './builtin-seed.js';
import { createComputedColumns } from './computed-columns.js';
import type { ComputedColumnsService } from './computed-columns.js';
import { createItemPropertiesService } from './item-properties-service.js';
import type { ItemPropertiesService } from './item-properties-service.js';
import { createJournalService } from './journal-service.js';
import type { JournalService } from './journal-service.js';
import { createPropertiesService } from './properties-service.js';
import type { PropertiesService } from './properties-service.js';
import { createQueryService } from './query-service.js';
import type { QueryService } from './query-service.js';
import { createSavedSearchesService } from './saved-searches-service.js';
import type { SavedSearchesService } from './saved-searches-service.js';
import { createSmartCollectionsService } from './smart-collections-service.js';
import type { SmartCollectionsService } from './smart-collections-service.js';
import { createRemindersService } from './reminders-service.js';
import type { RemindersService } from './reminders-service.js';
import { createTasksService } from './tasks-service.js';
import type { TasksService, TasksServiceHooks } from './tasks-service.js';
import { createTypesService } from './types-service.js';
import type { TypesService } from './types-service.js';
import { createViewsService } from './views-service.js';
import type { ViewsService } from './views-service.js';

export * from './builtin-seed.js';
export * from './computed-columns.js';
export * from './recompute-job.js';
export * from './item-properties-service.js';
export * from './journal-service.js';
export * from './promotion-job.js';
export * from './properties-service.js';
export * from './property-index.js';
export * from './revisions.js';
export * from './query-service.js';
export * from './types-service.js';
export * from './saved-searches-service.js';
export * from './smart-collections-service.js';
export * from './tasks-service.js';
export * from './reminders-service.js';
export * from './reminder-settings.js';
export * from './views-service.js';

/**
 * The SaveSphere structure services (32-SS5, Milestone 1007, PD-243, PD-244): owner-defined types, property definitions and one item's property values, over the same context as the notes-core services (one
 * clock, one id source, the audit drain). `bindPromotion` is how `run` hands the queue to the services: creating or renaming a property then queues the one-time `source_meta` promotion for its type.
 */
export interface StructureServices {
  types: TypesService;
  properties: PropertiesService;
  itemProperties: ItemPropertiesService;
  /** Saved views (Milestone 1011, PD-246). */
  views: ViewsService;
  /** Saved searches (Milestone 1013, PD-246). */
  savedSearches: SavedSearchesService;
  /** Smart collections and the freeze (Milestone 1013, PD-246). */
  smartCollections: SmartCollectionsService;
  /** Task completion, its undo, the append-only completion log and the task count (Milestone 1015, PD-247). */
  tasks: TasksService;
  /** The journal: the deterministic day and week entries, the calendar's entry dates and "On this day" (Milestone 1017, PD-249). */
  journal: JournalService;
  /** Reminders: derived due and before rows, custom ones, snooze and dismiss, reschedule and the owner's reminder settings (Milestone 1016, PD-248). */
  reminders: RemindersService;
  /** Query evaluation: a stored view, a saved search and an ad hoc query (Milestones 1011, 1013). */
  queries: QueryService;
  /** The Hub's materialized computed columns (Milestone 1011, PD-245): the schema state, the maintenance walk, the backfill. */
  computed: ComputedColumnsService;
  /** Binds what runs when a definition is created or renamed (the queue enqueue of `structure.promote-source-meta`); absent, nothing is queued and the per-item promotion of `get` still runs. */
  bindPromotion(queue: (typeId: string) => void): void;
}

export function createStructureServices(ctx: SaveSphereContext, deps: { items: ItemsService; collections?: CollectionsService; tasks?: TasksServiceHooks }): StructureServices {
  let promote: ((typeId: string) => void) | undefined;
  seedBuiltinProperties(ctx);
  const computed = createComputedColumns(ctx);
  const types = createTypesService(ctx);
  const properties = createPropertiesService(ctx, {
    definitionChanged: (typeId) => { try { promote?.(typeId); } catch { /* a queue that refuses never fails the definition that was already saved */ } },
    afterChange: () => { computed.reconcile(); },
  });
  const reminders = createRemindersService(ctx);
  const itemProperties = createItemPropertiesService(ctx, { afterWrite: () => { computed.flush(); }, afterTaskChange: (taskId, at, deviceId) => { reminders.recomputeTask(taskId, at, deviceId); } });
  const tasks = createTasksService(ctx, { itemProperties }, deps.tasks);
  const journal = createJournalService(ctx, { items: deps.items, itemProperties, types });
  const views = createViewsService(ctx, { computed });
  const savedSearches = createSavedSearchesService(ctx, { computed });
  const queries = createQueryService(ctx, { items: deps.items, computed, views, savedSearches });
  const smartCollections = createSmartCollectionsService(ctx, { collections: deps.collections ?? createCollectionsService(ctx), savedSearches, queries, computed });
  return { types, properties, itemProperties, views, savedSearches, smartCollections, tasks, reminders, journal, queries, computed, bindPromotion: (queue) => { promote = queue; } };
}
