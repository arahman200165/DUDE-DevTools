import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import Type from 'typebox';
import {
  HUB_SAVESPHERE_PROPERTIES_PATH, HUB_SAVESPHERE_PROPERTIES_REORDER_PATH, HUB_SAVESPHERE_TYPES_PATH, HUB_SAVESPHERE_TYPES_REORDER_PATH, SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION,
  SAVESPHERE_PROPERTY_KIND_CHANGE_CONSEQUENCE_CLASS, SAVESPHERE_STRUCTURE_ID_PATTERN, SAVESPHERE_TYPE_MOVE_ACTION, SAVESPHERE_TYPE_MOVE_CONSEQUENCE_CLASS, SaveSphereErrorEnvelope,
  SaveSphereItemPropertiesPatchRequest, SaveSphereItemComputedResponse, SaveSphereItemPropertiesResponse, SaveSphereItemPropertiesWriteResponse, SaveSphereItemPropertyPutRequest, SaveSphereItemTypeEntry,
  SaveSpherePropertyCreateRequest, SaveSpherePropertyDef, SaveSpherePropertyDeleteResponse, SaveSpherePropertyKindChangePreview, SaveSpherePropertyKindChangePreviewRequest,
  SaveSpherePropertyKindChangeRequest, SaveSpherePropertyKindChangeResponse, SaveSpherePropertyListQuery, SaveSpherePropertyReorderRequest, SaveSpherePropertyUpdateRequest,
  SaveSpherePropertiesResponse, SaveSpherePropertyBulkSetPreview, SaveSpherePropertyBulkSetPreviewRequest, SaveSphereTypeCreateRequest, SaveSphereTypeDetailResponse, SaveSphereTypeListQuery, SaveSphereTypeMovePreview, SaveSphereTypeMovePreviewRequest,
  SaveSphereTypeMoveRequest, SaveSphereTypeMoveResponse, SaveSphereTypeReorderRequest, SaveSphereTypeUpdateRequest, SaveSphereTypesResponse, HUB_SAVESPHERE_PATHS,
} from '@dude-devtools/contracts/hub';
import type { SaveSphereQueryComputedValue } from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { NotesServices } from '../../savesphere/index.js';
import type { KindChangePlan } from '../../savesphere/structure/properties-service.js';
import type { MovePlan } from '../../savesphere/structure/types-service.js';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';
import { DocError } from '../../savesphere/docs/doc-store.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereStructureRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services (they carry the structure services), supplied by `run` once `savesphere.db` is open; without them every route answers 409. */
  notes: () => NotesServices | undefined;
  /** The Hub's single-use confirmation store: the two previews issue a token over the plan's digest, the two applies spend it. */
  confirmations: ConfirmationStore;
  now: () => number;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;
const StructureParams = Type.Object({ id: Type.String({ pattern: SAVESPHERE_STRUCTURE_ID_PATTERN }) });
const ItemParams = Type.Object({ id: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }) });
const ItemPropertyParams = Type.Object({ id: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }), propertyId: Type.String({ pattern: SAVESPHERE_STRUCTURE_ID_PATTERN }) });

/**
 * The SaveSphere structure routes (32-SS5, Milestone 1007, PD-243, PD-244; contract `@dude-devtools/contracts/hub` `savesphere-structure-routes.schema.ts`, which lists them): owner-defined types, property
 * definitions, the previewed and confirmed kind change and move of items, and one item's property values.
 *
 * Credential type: OWNER on every route (owner cookie plus CSRF in the browser, owner bearer on the desktop); a device token is 403, an ingest token or anything else 401, an anonymous request 401, and none of
 * these routes is in the gating allowlist. No step-up: the plan asks for a preview and a confirmation, not a password. The routes only translate: the services own every rule and commit each change in one
 * transaction with its feed rows and its closed `savesphere.*` audit row (ids, kinds and counts only: a name, a value or a template is never audited or logged).
 *
 * The two bulk operations follow the Destructive-Action Contract's two steps (consequence class `database-write`): the preview changes and audits nothing and answers a single-use, 60-second token bound to the
 * SESSION and to the digest of the exact plan; the confirmation re-plans, spends the token on every attempt and applies only when the digest still matches. A missing, expired, used or foreign token is 403
 * (`confirmation-required`), a plan that moved since the preview is 409 (`stale-plan`); nothing changes in either case.
 *
 * Errors are the SaveSphere envelope with a `reason`. A vault item is not in `items`, so every item route answers it with the generic `not-found`.
 */
export function registerSaveSphereStructureRoutes(app: FastifyInstance, options: SaveSphereStructureRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });
  const sessionOf = (request: FastifyRequest): string => (request.owner as OwnerContext).sessionHash;

  const refuse = (reply: FastifyReply, error: unknown): FastifyReply => {
    if (error instanceof SaveSphereError) {
      // The structure routes answer a limit as a conflict with the state of the data (a 100th type, a 65th property), as the contract says.
      const failure = error.code === 'limit-exceeded' ? { status: 409, code: 'conflict' as const } : failureOf(error.code);
      return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
    }
    if (error instanceof DocError) return saveSphereFail(reply, 409, 'conflict', error.message, error.code);
    throw error;
  };

  const run = (reply: FastifyReply, work: (notes: NotesServices) => FastifyReply): FastifyReply => {
    void reply.header('Cache-Control', 'no-store');
    const notes = options.notes();
    if (notes === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try { return work(notes); } catch (error) { return refuse(reply, error); }
  };

  const ITEM_PROPERTIES = `${HUB_SAVESPHERE_PATHS.items}/:id/properties`;
  const bool = (value: 'true' | 'false' | undefined): boolean => value === 'true';

  // ---- Types ----------------------------------------------------------------------------------------------------------------------------------

  typed.get(HUB_SAVESPHERE_TYPES_PATH, { preHandler, schema: { querystring: SaveSphereTypeListQuery, response: { 200: SaveSphereTypesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ types: notes.structure.types.list({ includeDeleted: bool(request.query.includeDeleted) }) })));

  typed.get(`${HUB_SAVESPHERE_TYPES_PATH}/:id`, { preHandler, schema: { params: StructureParams, response: { 200: SaveSphereTypeDetailResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const found = notes.structure.types.get(request.params.id);
      if (found === undefined) throw new SaveSphereError('not-found', 'That type does not exist.');
      return reply.code(200).send(found);
    }));

  typed.post(HUB_SAVESPHERE_TYPES_PATH, { preHandler, schema: { body: SaveSphereTypeCreateRequest, response: { 200: SaveSphereItemTypeEntry, 201: SaveSphereItemTypeEntry, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { id, name, icon, bodyTemplate, defaultNotebookId } = request.body;
      const created = notes.structure.types.create({
        name, ...(id === undefined ? {} : { id }), ...(icon === undefined ? {} : { icon }), ...(bodyTemplate === undefined ? {} : { bodyTemplate }), ...(defaultNotebookId === undefined ? {} : { defaultNotebookId }),
      }, actorOf(request));
      return reply.code(201).send(created);
    }));

  typed.post(HUB_SAVESPHERE_TYPES_REORDER_PATH, { preHandler, schema: { body: SaveSphereTypeReorderRequest, response: { 200: SaveSphereTypesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ types: notes.structure.types.reorder(request.body.orderedIds, actorOf(request)) })));

  typed.patch(`${HUB_SAVESPHERE_TYPES_PATH}/:id`, { preHandler, schema: { params: StructureParams, body: SaveSphereTypeUpdateRequest, response: { 200: SaveSphereItemTypeEntry, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { name, icon, bodyTemplate, defaultNotebookId, baseKind, basedOnRevision } = request.body;
      const updated = notes.structure.types.update(request.params.id, {
        ...(name === undefined ? {} : { name }), ...(icon === undefined ? {} : { icon }), ...(bodyTemplate === undefined ? {} : { bodyTemplate }),
        ...(defaultNotebookId === undefined ? {} : { defaultNotebookId }), ...(baseKind === undefined ? {} : { baseKind }), ...(basedOnRevision === undefined ? {} : { basedOnRevision }),
      }, actorOf(request));
      return reply.code(200).send(updated);
    }));

  typed.delete(`${HUB_SAVESPHERE_TYPES_PATH}/:id`, { preHandler, schema: { params: StructureParams, response: { 200: SaveSphereItemTypeEntry, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.types.delete(request.params.id, actorOf(request)))));

  // ---- Moving items between types (two steps) -------------------------------------------------------------------------------------------------

  const moveSelection = (fromTypeId: string, body: { toTypeId: string; itemIds?: string[] | undefined }): { fromTypeId: string; toTypeId: string; itemIds?: string[] } =>
    ({ fromTypeId, toTypeId: body.toTypeId, ...(body.itemIds === undefined ? {} : { itemIds: body.itemIds }) });

  typed.post(`${HUB_SAVESPHERE_TYPES_PATH}/:id/move-items/preview`, { preHandler, schema: { params: StructureParams, body: SaveSphereTypeMovePreviewRequest, response: { 200: SaveSphereTypeMovePreview, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const plan = notes.structure.types.planMove(moveSelection(request.params.id, request.body));
      const at = options.now();
      const confirmToken = options.confirmations.issue({ action: SAVESPHERE_TYPE_MOVE_ACTION, digest: plan.digest, bindingId: sessionOf(request), now: at });
      return reply.code(200).send({ confirmToken, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...SAVESPHERE_TYPE_MOVE_CONSEQUENCE_CLASS], summary: { action: SAVESPHERE_TYPE_MOVE_ACTION, ...plan.summary } });
    }));

  typed.post(`${HUB_SAVESPHERE_TYPES_PATH}/:id/move-items`, { preHandler, schema: { params: StructureParams, body: SaveSphereTypeMoveRequest, response: { 200: SaveSphereTypeMoveResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const selection = moveSelection(request.params.id, request.body);
      // The token is spent on every attempt. A selection that cannot be planned any more (a type deleted, an item moved) never matches the digest.
      let plan: MovePlan | undefined;
      try { plan = notes.structure.types.planMove(selection); } catch (error) { if (!(error instanceof SaveSphereError)) throw error; }
      const verdict = options.confirmations.consumeDetailed({ token: request.body.confirmToken, action: SAVESPHERE_TYPE_MOVE_ACTION, digest: plan?.digest ?? 'none', bindingId: sessionOf(request), now: options.now() });
      if (verdict === 'invalid') return saveSphereFail(reply, 403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another selection or session.', 'confirmation-required');
      if (verdict === 'digest-mismatch' || plan === undefined) return saveSphereFail(reply, 409, 'conflict', 'The items changed since the preview. Preview the move again.', 'stale-plan');
      const { moved, valuesKept, valuesDropped, remaining } = notes.structure.types.applyMove(selection, plan.digest, actorOf(request));
      return reply.code(200).send({ moved, valuesKept, valuesDropped, remaining });
    }));

  // ---- Property definitions -------------------------------------------------------------------------------------------------------------------

  typed.get(HUB_SAVESPHERE_PROPERTIES_PATH, { preHandler, schema: { querystring: SaveSpherePropertyListQuery, response: { 200: SaveSpherePropertiesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ properties: notes.structure.properties.list(request.query.typeId, { includeDeleted: bool(request.query.includeDeleted) }) })));

  typed.post(HUB_SAVESPHERE_PROPERTIES_PATH, { preHandler, schema: { body: SaveSpherePropertyCreateRequest, response: { 201: SaveSpherePropertyDef, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { id, typeId, name, kind, config } = request.body;
      return reply.code(201).send(notes.structure.properties.create({ typeId, name, kind, ...(id === undefined ? {} : { id }), ...(config === undefined ? {} : { config }) }, actorOf(request)));
    }));

  typed.post(HUB_SAVESPHERE_PROPERTIES_REORDER_PATH, { preHandler, schema: { body: SaveSpherePropertyReorderRequest, response: { 200: SaveSpherePropertiesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send({ properties: notes.structure.properties.reorder(request.body.typeId, request.body.orderedIds, actorOf(request)) })));

  typed.patch(`${HUB_SAVESPHERE_PROPERTIES_PATH}/:id`, { preHandler, schema: { params: StructureParams, body: SaveSpherePropertyUpdateRequest, response: { 200: SaveSpherePropertyDef, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const { name, config, kind, basedOnRevision } = request.body;
      return reply.code(200).send(notes.structure.properties.update(request.params.id, {
        ...(name === undefined ? {} : { name }), ...(config === undefined ? {} : { config }), ...(kind === undefined ? {} : { kind }), ...(basedOnRevision === undefined ? {} : { basedOnRevision }),
      }, actorOf(request)));
    }));

  typed.delete(`${HUB_SAVESPHERE_PROPERTIES_PATH}/:id`, { preHandler, schema: { params: StructureParams, response: { 200: SaveSpherePropertyDeleteResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.properties.delete(request.params.id, actorOf(request)))));

  // ---- The kind change (two steps) --------------------------------------------------------------------------------------------------------------

  typed.post(`${HUB_SAVESPHERE_PROPERTIES_PATH}/:id/kind-change/preview`, { preHandler, schema: { params: StructureParams, body: SaveSpherePropertyKindChangePreviewRequest, response: { 200: SaveSpherePropertyKindChangePreview, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      const plan = notes.structure.properties.planKindChange(request.params.id, request.body.kind, request.body.config);
      const at = options.now();
      const confirmToken = options.confirmations.issue({ action: SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION, digest: plan.digest, bindingId: sessionOf(request), now: at });
      return reply.code(200).send({ confirmToken, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...SAVESPHERE_PROPERTY_KIND_CHANGE_CONSEQUENCE_CLASS], summary: plan.summary });
    }));

  typed.post(`${HUB_SAVESPHERE_PROPERTIES_PATH}/:id/kind-change`, { preHandler, schema: { params: StructureParams, body: SaveSpherePropertyKindChangeRequest, response: { 200: SaveSpherePropertyKindChangeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      let plan: KindChangePlan | undefined;
      try { plan = notes.structure.properties.planKindChange(request.params.id, request.body.kind, request.body.config); } catch (error) { if (!(error instanceof SaveSphereError)) throw error; }
      const verdict = options.confirmations.consumeDetailed({ token: request.body.confirmToken, action: SAVESPHERE_PROPERTY_KIND_CHANGE_ACTION, digest: plan?.digest ?? 'none', bindingId: sessionOf(request), now: options.now() });
      if (verdict === 'invalid') return saveSphereFail(reply, 403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another change or session.', 'confirmation-required');
      if (verdict === 'digest-mismatch' || plan === undefined) return saveSphereFail(reply, 409, 'conflict', 'The values changed since the preview. Preview the change again.', 'stale-plan');
      const { property, total, converted, lossy, dropped } = notes.structure.properties.applyKindChange(request.params.id, request.body.kind, request.body.config, plan.digest, actorOf(request));
      return reply.code(200).send({ property, total, converted, lossy, dropped });
    }));

  // ---- One value on a selection: the preview (reads only; the writes are the per-item PATCH) ------------------------------------------------------

  typed.post(`${HUB_SAVESPHERE_PROPERTIES_PATH}/:id/bulk-set/preview`, { preHandler, schema: { params: StructureParams, body: SaveSpherePropertyBulkSetPreviewRequest, response: { 200: SaveSpherePropertyBulkSetPreview, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.itemProperties.previewBulkSet(request.params.id, request.body.value, request.body.itemIds))));

  typed.get(`${HUB_SAVESPHERE_PATHS.items}/:id/computed`, { preHandler, schema: { params: ItemParams, response: { 200: SaveSphereItemComputedResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => {
      // The read refuses a vault or unknown item before anything is evaluated.
      const { typeId } = notes.structure.itemProperties.get(request.params.id);
      const evaluator = notes.structure.computed.evaluator(options.now());
      const computed: Record<string, SaveSphereQueryComputedValue> = {};
      for (const def of notes.structure.computed.schemaState().defs) {
        if (def.typeId === typeId && evaluator.appliesTo(request.params.id, def.id)) computed[def.id] = evaluator.computedValue(request.params.id, def.id) as SaveSphereQueryComputedValue;
      }
      return reply.code(200).send({ computed });
    }));

  // ---- One item's property values --------------------------------------------------------------------------------------------------------------

  typed.get(ITEM_PROPERTIES, { preHandler, schema: { params: ItemParams, response: { 200: SaveSphereItemPropertiesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.itemProperties.get(request.params.id))));

  typed.patch(ITEM_PROPERTIES, { preHandler, schema: { params: ItemParams, body: SaveSphereItemPropertiesPatchRequest, response: { 200: SaveSphereItemPropertiesWriteResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.itemProperties.write(request.params.id, request.body.changes, actorOf(request)))));

  typed.put(`${ITEM_PROPERTIES}/:propertyId`, { preHandler, schema: { params: ItemPropertyParams, body: SaveSphereItemPropertyPutRequest, response: { 200: SaveSphereItemPropertiesWriteResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (notes) => reply.code(200).send(notes.structure.itemProperties.write(request.params.id, [{ propertyId: request.params.propertyId, ...request.body }], actorOf(request)))));
}
