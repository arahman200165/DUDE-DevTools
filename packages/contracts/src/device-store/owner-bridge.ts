import Type from 'typebox';
import type { Static, TObject, TProperties, TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { OkResponse } from '../hub/auth.schema.js';
import { SaveSphereAttachment, SaveSphereAttachmentParams } from '../hub/savesphere-attachments.schema.js';
import { SaveSphereCollectionReorderRequest, SaveSphereCollectionsResponse, SaveSphereTag, SaveSphereTagMergeRequest, SaveSphereTagMergeResponse, SaveSphereTagNameRequest } from '../hub/savesphere-notes.schema.js';
import {
  SAVESPHERE_COPILOT_REFUSAL_REASONS, SaveSphereCopilotAskRequest, SaveSphereCopilotAskResponse, SaveSphereCopilotDeleteAllRequest, SaveSphereCopilotDeleteResponse, SaveSphereCopilotPreviewRequest,
  SaveSphereCopilotPreviewResponse, SaveSphereCopilotThread, SaveSphereCopilotThreadParams, SaveSphereCopilotThreadsResponse,
} from '../hub/savesphere-copilot.schema.js';
import {
  SaveSphereAcceptProposalRequest, SaveSphereAcceptProposalResponse, SaveSphereItemProposalResponse, SaveSphereNearDuplicatesResponse, SaveSphereOrganizeItemParams, SaveSphereOrganizeRequestResponse,
  SaveSpherePinParams, SaveSpherePinsRequest, SaveSpherePinsResponse, SaveSphereProposalParams, SaveSphereRejectProposalRequest, SaveSphereRejectProposalResponse, SaveSphereUndoProposalResponse,
} from '../hub/savesphere-organize.schema.js';
import {
  SaveSphereRelatedParams, SaveSphereRelatedResponse, SaveSphereSummarizeResponse, SaveSphereSummaryDeleteResponse, SaveSphereSummaryGetResponse, SaveSphereSummaryParams,
  SaveSphereSummaryPreviewResponse, SaveSphereSummaryTarget,
} from '../hub/savesphere-summaries.schema.js';
import {
  SaveSphereExportDeleteResponse, SaveSphereExportJob, SaveSphereExportJobParams, SaveSphereExportJobsResponse, SaveSphereExportPreview, SaveSphereExportPreviewRequest, SaveSphereExportRequest,
} from '../hub/savesphere-export.schema.js';
import { SaveSphereItem } from '../hub/savesphere-notes.schema.js';
import { SaveSpherePdfExportJobParams, SaveSpherePdfExportStatus } from '../hub/savesphere-pdf-export.schema.js';
import { SaveSphereNotifyClientEventResponse } from '../hub/savesphere-notify.schema.js';
import {
  SaveSphereReminderSettings, SaveSphereReminderSettingsUpdate, SaveSphereRemindersRescheduleRequest, SaveSphereRemindersRescheduleResponse,
} from '../hub/savesphere-reminders-routes.schema.js';
import {
  SAVESPHERE_DECK_EXPORT_FORMATS, SaveSphereCardsMakeConfirmRequest, SaveSphereCardsMakePreview, SaveSphereCardsMakeRequest, SaveSphereCardsMakeResponse, SaveSphereCardsResetConfirmRequest,
  SaveSphereCardsResetPreview, SaveSphereCardsResetRequest, SaveSphereCardsResetResponse, SaveSphereCardsResetUndoRequest, SaveSphereCardsResetUndoResponse, SaveSphereSrsSettings, SaveSphereSrsSettingsUpdate,
} from '../hub/savesphere-srs-routes.schema.js';
import type { SaveSphereDeckExportFormat } from '../hub/savesphere-srs-routes.schema.js';
import {
  SAVESPHERE_IMPORT_REFUSALS, SaveSphereImportJob, SaveSphereImportJobParams, SaveSphereImportJobsResponse, SaveSphereImportPreview, SaveSphereImportPreviewRequest, SaveSphereImportRequest,
} from '../hub/savesphere-import.schema.js';
import {
  SaveSphereCommentBodyRequest, SaveSphereCommentCreateRequest, SaveSphereCommentDeleteResponse, SaveSphereCommentItemParams, SaveSphereCommentParams, SaveSphereCommentThreadParams,
  SaveSphereCommentThreadResponse, SaveSphereCommentThreadsResponse,
} from '../hub/savesphere-comments.schema.js';
import {
  SaveSpherePublicLink, SaveSpherePublicLinkAccessResponse, SaveSpherePublicLinkCreateRequest, SaveSpherePublicLinkCreateResponse, SaveSpherePublicLinkListQuery, SaveSpherePublicLinkParams,
  SaveSpherePublicLinksResponse, SaveSpherePublicLinkUpdateRequest,
} from '../hub/savesphere-links.schema.js';
import {
  SaveSphereGuestInviteCreateRequest, SaveSphereGuestInviteCreateResponse, SaveSphereGuestInviteParams, SaveSphereGuestInviteRevokeResponse, SaveSphereGuestParams, SaveSphereGuestRevokeResponse,
  SaveSphereGuestSessionParams, SaveSphereGuestSessionsResponse, SaveSphereGuestSessionsRevokeResponse, SaveSphereGuestsResponse, SaveSphereInviteMailState, SaveSphereInviteMailUpdate, SaveSphereShare,
  SaveSphereShareCandidatesRequest, SaveSphereShareCandidatesResponse, SaveSphereShareCreateRequest, SaveSphereShareItemParams, SaveSphereShareItemsAddRequest, SaveSphereShareListQuery,
  SaveSphereShareMarksRequest, SaveSphereShareMarksResponse, SaveSphereShareMemberParams, SaveSphereShareMembersAddRequest, SaveSphereShareOverviewResponse, SaveSphereShareParams,
  SaveSphereSharePreset, SaveSphereSharePresetCreateRequest, SaveSphereSharePresetParams, SaveSphereSharePresetsResponse, SaveSphereSharePresetUpdateRequest, SaveSphereSharesResponse,
  SaveSphereShareUpdateRequest, SaveSphereSharingPauseRequest, SaveSphereSharingPauseResponse, SaveSphereSharingSettingsUpdate, SaveSphereSharingState, SaveSphereTreatAsMineRequest,
} from '../hub/savesphere-sharing.schema.js';
import {
  SaveSphereQueryResult, SaveSphereViewCreateRequest, SaveSphereViewEvaluateRequest, SaveSphereViewReorderRequest, SaveSphereViewsResponse, SaveSphereViewUpdateRequest,
} from '../hub/savesphere-views-routes.schema.js';
import {
  SAVESPHERE_STRUCTURE_ERROR_REASONS, SaveSphereItemTypeEntry, SaveSpherePropertiesResponse, SaveSpherePropertyCreateRequest, SaveSpherePropertyDeleteResponse, SaveSpherePropertyKindChangePreview,
  SaveSpherePropertyKindChangePreviewRequest, SaveSpherePropertyKindChangeRequest, SaveSpherePropertyKindChangeResponse, SaveSpherePropertyReorderRequest, SaveSpherePropertyUpdateRequest,
  SaveSphereTypeCreateRequest, SaveSphereTypeMovePreview, SaveSphereTypeMovePreviewRequest, SaveSphereTypeMoveRequest, SaveSphereTypeMoveResponse, SaveSphereTypeReorderRequest,
  SaveSphereTypesResponse, SaveSphereTypeUpdateRequest,
} from '../hub/savesphere-structure-routes.schema.js';
import { SAVESPHERE_STRUCTURE_ID_PATTERN, SaveSpherePropertyDef, SaveSphereView } from '../hub/savesphere-structure.schema.js';

/**
 * The desktop owner bridge (32-SS6, Milestone 1081, PD-279; spike 1053): the closed table of Hub OWNER calls the desktop may make. The renderer names an entry and gives its parameters; Electron main checks
 * both, the Device Agent checks them again and calls the Hub with the signed-in owner's bearer, and both check the answer. There is no path, method or passthrough: anything not in this table cannot be asked.
 *
 * **Adding an owner area is an entry here plus its runner** in `apps/device-agent/src/hub/owner-bridge.ts` (the runner table is typed by this one, so a missing runner does not compile) and the op name in
 * `owner-bridge.spec.ts`. No channel, preload line or bridge method changes.
 *
 * The bridge needs the Hub and an owner signed in on this Agent; both absences are their own error codes. The owner password is a parameter of sign-in and step-up only. `guests.invite` and `links.create`
 * answer the one-time link, which is what the owner copies; no session token is ever answered.
 */

const closed = { additionalProperties: false } as const;
const object = <P extends TProperties>(properties: P): TObject<P> => Type.Object(properties, closed);
const none = object({});

export interface OwnerOpDef<P extends TSchema = TSchema, R extends TSchema = TSchema> {
  readonly params: P;
  readonly result: R;
  /** How long main waits for the Agent; the default is `OWNER_CALL_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** How long the Agent waits for the Hub, when its ordinary 15 s is too short. Below `timeoutMs`, so the answer reaches main. */
  readonly hubTimeoutMs?: number;
  /** A call that waits on a model: the Agent answers it out of order, so it holds up nothing else on the desktop's connection. */
  readonly concurrent?: boolean;
}
const op = <P extends TSchema, R extends TSchema>(params: P, result: R, limits?: { readonly timeoutMs: number; readonly hubTimeoutMs: number; readonly concurrent?: boolean }): OwnerOpDef<P, R> => ({ params, result, ...limits });

/** The closed Hub refusal reasons of export and import that the desktop screens word; answered as data, never as the Hub's text. */
export const OWNER_TRANSFER_REFUSALS: readonly string[] = [
  ...new Set([
    'export-in-progress', 'export-limit', 'confirmation-required', 'stale-plan', 'weak-passphrase', 'passphrase-required', 'vault-locked', 'import-in-progress', 'library-not-empty', 'upload-not-complete',
    ...SAVESPHERE_IMPORT_REFUSALS,
  ]),
];
export const OwnerTransferRefusal = Type.Object({ refused: Type.String({ enum: [...OWNER_TRANSFER_REFUSALS] }) }, { additionalProperties: false });
export type OwnerTransferRefusal = Static<typeof OwnerTransferRefusal>;
const orRefused = <R extends TSchema>(result: R) => Type.Union([result, OwnerTransferRefusal]);
/** The closed reasons of a refused Ask, summary or accepted suggestion (32-SS6, Milestone 1099); answered as data, never as the Hub's text. */
export const OWNER_AI_REFUSALS: readonly string[] = [...SAVESPHERE_COPILOT_REFUSAL_REASONS, 'stale-proposal', 'proposal-decided'];
export const OwnerAiRefusal = Type.Object({ refused: Type.String({ enum: [...OWNER_AI_REFUSALS] }) }, { additionalProperties: false });
export type OwnerAiRefusal = Static<typeof OwnerAiRefusal>;
const orAiRefused = <R extends TSchema>(result: R) => Type.Union([result, OwnerAiRefusal]);
/** The closed reasons of a refused type, property or view change (32-SS6, Milestone 1101); answered as data, never as the Hub's text. */
export const OWNER_STRUCTURE_REFUSALS: readonly string[] = [
  ...new Set([
    ...SAVESPHERE_STRUCTURE_ERROR_REASONS, 'limit-exceeded', 'cycle', 'type-immutable', 'stale-plan', 'confirmation-required', 'stale-revision', 'revision-conflict', 'vault-type', 'exists', 'invalid-query',
  ]),
];
export const OwnerStructureRefusal = Type.Object({ refused: Type.String({ enum: [...OWNER_STRUCTURE_REFUSALS] }) }, { additionalProperties: false });
export type OwnerStructureRefusal = Static<typeof OwnerStructureRefusal>;
const orStructureRefused = <R extends TSchema>(result: R) => Type.Union([result, OwnerStructureRefusal]);
/** A provider answer may take a minute or more (the broker's chat timeout is 60 s and includes the queue wait). */
const MODEL_CALL = { timeoutMs: 130_000, hubTimeoutMs: 120_000, concurrent: true } as const;
/** An import preview verifies the whole package inside the request. */
const SLOW_TRANSFER = { timeoutMs: 310_000, hubTimeoutMs: 300_000 } as const;

const itemId = SaveSphereCommentItemParams.properties.itemId;
const queryId = Type.String({ pattern: '^[A-Za-z0-9_:-]{1,64}$' });
const commentText = SaveSphereCommentBodyRequest.properties.body;
const threadParams = SaveSphereCommentThreadParams.properties;
const commentParams = SaveSphereCommentParams.properties;
const shareId = SaveSphereShareParams.properties.shareId;
const structureId = Type.String({ pattern: SAVESPHERE_STRUCTURE_ID_PATTERN });
const linkId = SaveSpherePublicLinkParams.properties.linkId;
const guestParams = SaveSphereGuestParams.properties;

/** The built-in kinds a desktop replica cannot create, so the Hub does (32-SS6, Milestone 1102). */
export const OWNER_CREATE_ITEM_TYPES = ['journal', 'flashcard', 'person', 'event'] as const;

export const OWNER_BRIDGE_OPS = {
  // Sharing: the switch, pause, the Sharing screen (which carries guest activity), share marks, "Treat as mine" and the invite mail account.
  'sharing.state': op(none, SaveSphereSharingState),
  'sharing.update': op(object({ body: SaveSphereSharingSettingsUpdate }), SaveSphereSharingState),
  'sharing.pause': op(SaveSphereSharingPauseRequest, SaveSphereSharingPauseResponse),
  'sharing.overview': op(none, SaveSphereShareOverviewResponse),
  'sharing.marks': op(SaveSphereShareMarksRequest, SaveSphereShareMarksResponse),
  'sharing.treatAsMine': op(object({ body: SaveSphereTreatAsMineRequest }), OkResponse),
  'sharing.inviteMail': op(none, SaveSphereInviteMailState),
  'sharing.setInviteMail': op(SaveSphereInviteMailUpdate, SaveSphereInviteMailState),
  // Shares.
  'shares.list': op(SaveSphereShareListQuery, SaveSphereSharesResponse),
  'shares.get': op(SaveSphereShareParams, SaveSphereShare),
  'shares.create': op(object({ body: SaveSphereShareCreateRequest }), SaveSphereShare),
  'shares.update': op(object({ shareId, body: SaveSphereShareUpdateRequest }), SaveSphereShare),
  'shares.revoke': op(SaveSphereShareParams, SaveSphereShare),
  'shares.candidates': op(SaveSphereShareCandidatesRequest, SaveSphereShareCandidatesResponse),
  'shares.addMembers': op(object({ shareId, guestIds: SaveSphereShareMembersAddRequest.properties.guestIds }), SaveSphereShare),
  'shares.removeMember': op(SaveSphereShareMemberParams, SaveSphereShare),
  'shares.addItems': op(object({ shareId, itemIds: SaveSphereShareItemsAddRequest.properties.itemIds }), SaveSphereShare),
  'shares.removeItem': op(SaveSphereShareItemParams, SaveSphereShare),
  // Presets.
  'presets.list': op(none, SaveSphereSharePresetsResponse),
  'presets.create': op(object({ body: SaveSphereSharePresetCreateRequest }), SaveSphereSharePreset),
  'presets.update': op(object({ presetId: SaveSphereSharePresetParams.properties.presetId, body: SaveSphereSharePresetUpdateRequest }), SaveSphereSharePreset),
  'presets.delete': op(SaveSphereSharePresetParams, OkResponse),
  // Guests, invites and their sessions. An invite may send mail inside the request (a token refresh and up to two sends of 30 s each), and its link is answered once.
  'guests.list': op(none, SaveSphereGuestsResponse),
  'guests.invite': op(object({ body: SaveSphereGuestInviteCreateRequest }), SaveSphereGuestInviteCreateResponse, { timeoutMs: 100_000, hubTimeoutMs: 90_000 }),
  'guests.revokeInvite': op(SaveSphereGuestInviteParams, SaveSphereGuestInviteRevokeResponse),
  'guests.revoke': op(SaveSphereGuestParams, SaveSphereGuestRevokeResponse),
  'guests.sessions': op(SaveSphereGuestParams, SaveSphereGuestSessionsResponse),
  'guests.revokeSessions': op(object(guestParams), SaveSphereGuestSessionsRevokeResponse),
  'guests.revokeSession': op(SaveSphereGuestSessionParams, SaveSphereGuestSessionsRevokeResponse),
  // What a view or saved search matches now, for the preview in the Share dialog.
  'views.evaluate': op(object({ viewId: queryId, body: SaveSphereViewEvaluateRequest }), SaveSphereQueryResult),
  'savedSearches.evaluate': op(object({ savedSearchId: queryId, body: SaveSphereViewEvaluateRequest }), SaveSphereQueryResult),
  // Public links.
  'links.candidates': op(SaveSphereShareCandidatesRequest, SaveSphereShareCandidatesResponse),
  'links.list': op(SaveSpherePublicLinkListQuery, SaveSpherePublicLinksResponse),
  'links.get': op(SaveSpherePublicLinkParams, SaveSpherePublicLink),
  'links.create': op(object({ body: SaveSpherePublicLinkCreateRequest }), SaveSpherePublicLinkCreateResponse),
  'links.update': op(object({ linkId, body: SaveSpherePublicLinkUpdateRequest }), SaveSpherePublicLink),
  'links.revoke': op(SaveSpherePublicLinkParams, SaveSpherePublicLink),
  'links.access': op(SaveSpherePublicLinkParams, SaveSpherePublicLinkAccessResponse),
  // Comments.
  'comments.threads': op(SaveSphereCommentItemParams, SaveSphereCommentThreadsResponse),
  'comments.create': op(object({ itemId, body: SaveSphereCommentCreateRequest }), SaveSphereCommentThreadResponse),
  'comments.reply': op(object({ ...threadParams, text: commentText }), SaveSphereCommentThreadResponse),
  'comments.setResolved': op(object({ ...threadParams, resolved: Type.Boolean() }), SaveSphereCommentThreadResponse),
  'comments.edit': op(object({ ...commentParams, text: commentText }), SaveSphereCommentThreadResponse),
  'comments.delete': op(SaveSphereCommentParams, SaveSphereCommentDeleteResponse),
  // The complete export and import (32-SS6, Milestone 1087, PD-286). The files themselves travel by `hub.owner.exportPiece` and `hub.owner.importUploadPiece`, which only main can call.
  'export.preview': op(object({ body: SaveSphereExportPreviewRequest }), orRefused(SaveSphereExportPreview), SLOW_TRANSFER),
  'export.start': op(object({ body: SaveSphereExportRequest }), orRefused(SaveSphereExportJob), SLOW_TRANSFER),
  'export.jobs': op(none, SaveSphereExportJobsResponse),
  'export.job': op(SaveSphereExportJobParams, SaveSphereExportJob),
  'export.delete': op(SaveSphereExportJobParams, SaveSphereExportDeleteResponse),
  'import.preview': op(object({ body: SaveSphereImportPreviewRequest }), orRefused(SaveSphereImportPreview), SLOW_TRANSFER),
  'import.start': op(object({ body: SaveSphereImportRequest }), orRefused(SaveSphereImportJob), SLOW_TRANSFER),
  'import.jobs': op(none, SaveSphereImportJobsResponse),
  'import.job': op(SaveSphereImportJobParams, SaveSphereImportJob),
  // The Copilot, summaries, related items and suggestion review (32-SS6, Milestone 1099, PD-288). The Hub keeps the vault out of all of them; what they answer is untrusted text.
  'copilot.preview': op(SaveSphereCopilotPreviewRequest, orAiRefused(SaveSphereCopilotPreviewResponse), MODEL_CALL),
  'copilot.ask': op(SaveSphereCopilotAskRequest, orAiRefused(SaveSphereCopilotAskResponse), MODEL_CALL),
  'copilot.threads': op(none, SaveSphereCopilotThreadsResponse),
  'copilot.thread': op(SaveSphereCopilotThreadParams, SaveSphereCopilotThread),
  'copilot.deleteThread': op(SaveSphereCopilotThreadParams, SaveSphereCopilotDeleteResponse),
  'copilot.deleteAllThreads': op(SaveSphereCopilotDeleteAllRequest, SaveSphereCopilotDeleteResponse),
  'summaries.preview': op(SaveSphereSummaryTarget, orAiRefused(SaveSphereSummaryPreviewResponse), MODEL_CALL),
  'summaries.create': op(SaveSphereSummaryTarget, orAiRefused(SaveSphereSummarizeResponse), MODEL_CALL),
  'summaries.get': op(SaveSphereSummaryTarget, SaveSphereSummaryGetResponse),
  'summaries.delete': op(SaveSphereSummaryParams, SaveSphereSummaryDeleteResponse),
  'related.list': op(SaveSphereRelatedParams, SaveSphereRelatedResponse),
  'suggestions.get': op(SaveSphereProposalParams, SaveSphereItemProposalResponse),
  'suggestions.accept': op(object({ id: SaveSphereProposalParams.properties.id, body: SaveSphereAcceptProposalRequest }), orAiRefused(SaveSphereAcceptProposalResponse)),
  'suggestions.reject': op(object({ id: SaveSphereProposalParams.properties.id, body: SaveSphereRejectProposalRequest }), orAiRefused(SaveSphereRejectProposalResponse)),
  'suggestions.undo': op(SaveSphereProposalParams, orAiRefused(SaveSphereUndoProposalResponse)),
  'suggestions.organize': op(SaveSphereOrganizeItemParams, SaveSphereOrganizeRequestResponse),
  'suggestions.duplicates': op(SaveSphereProposalParams, SaveSphereNearDuplicatesResponse),
  'pins.set': op(object({ itemId, body: SaveSpherePinsRequest }), SaveSpherePinsResponse),
  'pins.remove': op(object({ itemId, field: SaveSpherePinParams.properties.field }), SaveSpherePinsResponse),
  // Library authoring that has no replica operation (32-SS6, Milestone 1100, PD-289): tag rename and merge, sibling order, and removing or restoring an attachment. A merge cannot be undone, so it names its intent.
  'tags.rename': op(object({ id: itemId, body: SaveSphereTagNameRequest }), SaveSphereTag),
  'tags.merge': op(object({ id: itemId, body: SaveSphereTagMergeRequest, confirm: Type.Literal(true) }), SaveSphereTagMergeResponse),
  'collections.reorder': op(object({ body: SaveSphereCollectionReorderRequest }), SaveSphereCollectionsResponse),
  'attachments.trash': op(object(SaveSphereAttachmentParams.properties), SaveSphereAttachment),
  'attachments.restore': op(object(SaveSphereAttachmentParams.properties), SaveSphereAttachment),
  // Types, properties and views (32-SS6, Milestone 1101, PD-289). A kind change and a move between types are the Hub's two steps: the apply needs the preview's single-use token.
  'types.list': op(none, SaveSphereTypesResponse),
  'types.create': op(object({ body: SaveSphereTypeCreateRequest }), orStructureRefused(SaveSphereItemTypeEntry)),
  'types.update': op(object({ id: structureId, body: SaveSphereTypeUpdateRequest }), orStructureRefused(SaveSphereItemTypeEntry)),
  'types.delete': op(object({ id: structureId }), orStructureRefused(SaveSphereItemTypeEntry)),
  'types.reorder': op(object({ body: SaveSphereTypeReorderRequest }), orStructureRefused(SaveSphereTypesResponse)),
  'types.movePreview': op(object({ id: structureId, body: SaveSphereTypeMovePreviewRequest }), orStructureRefused(SaveSphereTypeMovePreview)),
  'types.move': op(object({ id: structureId, body: SaveSphereTypeMoveRequest }), orStructureRefused(SaveSphereTypeMoveResponse)),
  'properties.list': op(object({ typeId: structureId }), SaveSpherePropertiesResponse),
  'properties.create': op(object({ body: SaveSpherePropertyCreateRequest }), orStructureRefused(SaveSpherePropertyDef)),
  'properties.update': op(object({ id: structureId, body: SaveSpherePropertyUpdateRequest }), orStructureRefused(SaveSpherePropertyDef)),
  'properties.delete': op(object({ id: structureId }), orStructureRefused(SaveSpherePropertyDeleteResponse)),
  'properties.reorder': op(object({ body: SaveSpherePropertyReorderRequest }), orStructureRefused(SaveSpherePropertiesResponse)),
  'properties.kindChangePreview': op(object({ id: structureId, body: SaveSpherePropertyKindChangePreviewRequest }), orStructureRefused(SaveSpherePropertyKindChangePreview)),
  'properties.kindChange': op(object({ id: structureId, body: SaveSpherePropertyKindChangeRequest }), orStructureRefused(SaveSpherePropertyKindChangeResponse)),
  'views.list': op(none, SaveSphereViewsResponse),
  'views.create': op(object({ body: SaveSphereViewCreateRequest }), orStructureRefused(SaveSphereView)),
  'views.update': op(object({ id: structureId, body: SaveSphereViewUpdateRequest }), orStructureRefused(SaveSphereView)),
  'views.delete': op(object({ id: structureId }), orStructureRefused(SaveSphereView)),
  'views.reorder': op(object({ body: SaveSphereViewReorderRequest }), orStructureRefused(SaveSphereViewsResponse)),
  // Study and reminders (Milestone 1102): an item of a kind only the Hub creates, the reminder settings, flashcard making and reset (each a preview then a confirm token) and the daily limits.
  'items.create': op(object({ body: object({ type: Type.String({ enum: [...OWNER_CREATE_ITEM_TYPES] }), collectionIds: Type.Optional(Type.Array(structureId, { maxItems: 50 })) }) }), SaveSphereItem),
  'reminders.settings': op(none, SaveSphereReminderSettings),
  'reminders.updateSettings': op(object({ body: SaveSphereReminderSettingsUpdate }), SaveSphereReminderSettings),
  'reminders.reschedule': op(object({ body: SaveSphereRemindersRescheduleRequest }), SaveSphereRemindersRescheduleResponse),
  'cards.makePreview': op(object({ body: SaveSphereCardsMakeRequest }), orStructureRefused(SaveSphereCardsMakePreview)),
  'cards.make': op(object({ body: SaveSphereCardsMakeConfirmRequest }), orStructureRefused(SaveSphereCardsMakeResponse)),
  'cards.resetPreview': op(object({ body: SaveSphereCardsResetRequest }), orStructureRefused(SaveSphereCardsResetPreview)),
  'cards.reset': op(object({ body: SaveSphereCardsResetConfirmRequest }), orStructureRefused(SaveSphereCardsResetResponse)),
  'cards.resetUndo': op(object({ body: SaveSphereCardsResetUndoRequest }), orStructureRefused(SaveSphereCardsResetUndoResponse)),
  'cards.settings': op(none, SaveSphereSrsSettings),
  'cards.updateSettings': op(object({ body: SaveSphereSrsSettingsUpdate }), SaveSphereSrsSettings),
  // "Export annotated copy" of a PDF (Milestone 1104): the Hub builds the new item; this device receives it by sync.
  'pdfExport.start': op(object({ itemId, attachmentId: itemId, flatten: Type.Boolean() }), SaveSpherePdfExportStatus),
  'pdfExport.get': op(object(SaveSpherePdfExportJobParams.properties), SaveSpherePdfExportStatus),
  // The audit of "Show linked images inline" (Milestone 1113): a count only.
  'audit.imageLinksUpgraded': op(object({ count: Type.Integer({ minimum: 1, maximum: 100000 }) }), SaveSphereNotifyClientEventResponse),
};

/** One piece of an export package or of an import upload: small enough for the pipe and the Hub transport, and short enough not to hold up other calls. */
export const OWNER_EXPORT_PIECE_BYTES = 768 * 1024;
export const OWNER_UPLOAD_PIECE_BYTES = 16 * 1024 * 1024;

export type OwnerOp = keyof typeof OWNER_BRIDGE_OPS;
export type OwnerOpParams<O extends OwnerOp> = Static<(typeof OWNER_BRIDGE_OPS)[O]['params']>;
export type OwnerOpResult<O extends OwnerOp> = Static<(typeof OWNER_BRIDGE_OPS)[O]['result']>;

export const OWNER_CALL_TIMEOUT_MS = 25_000;
/** The serialized parameters of one call. The largest real request (1,000 included items) is well under it. */
export const OWNER_PARAMS_MAX_BYTES = 256 * 1024;
/** The serialized answer of one call: the Agent's transport already refuses a larger Hub response. */
export const OWNER_RESULT_MAX_BYTES = 1024 * 1024;
export const OWNER_PASSWORD_MAX = 1024;
const MAX_DEPTH = 10;

export const OWNER_FAILURE_CODES = [
  'signed-out', 'session-expired', 'offline', 'not-enrolled', 'untrusted', 'step-up-required', 'wrong-password', 'locked-out', 'rate-limited', 'invalid', 'forbidden', 'not-found', 'conflict',
  'revision-conflict', 'limit-exceeded', 'google-unavailable', 'too-large', 'unavailable', 'failed',
] as const;
export type OwnerFailureCode = (typeof OWNER_FAILURE_CODES)[number];
/** The fixed sentence for a failure code: nothing from the Hub and nothing from a value. */
export const OWNER_FAILURE_MESSAGES: Readonly<Record<OwnerFailureCode, string>> = {
  'signed-out': 'Sign in as the Hub owner to do this.',
  'session-expired': 'The owner session expired. Sign in again.',
  offline: 'The Hub could not be reached. If you were changing something, check it before trying again.',
  'not-enrolled': 'This device is not connected to a Hub.',
  untrusted: 'This device cannot trust the Hub right now. Check the Hub connection in Settings.',
  'step-up-required': 'Confirm your password to continue.',
  'wrong-password': 'The password is incorrect.',
  'locked-out': 'Too many wrong passwords. Wait a while before trying again.',
  'rate-limited': 'Too many requests. Wait a moment and try again.',
  invalid: 'The Hub did not accept that.',
  forbidden: 'That is not allowed.',
  'not-found': 'That no longer exists.',
  conflict: 'That cannot be done now.',
  'revision-conflict': 'This changed elsewhere. Reload and try again.',
  'limit-exceeded': 'A limit is reached. Remove something first.',
  'google-unavailable': 'Set up Google sign-in on the Hub before inviting guests.',
  'too-large': 'That is too large to show here. Use the Hub in a browser.',
  unavailable: 'The Hub cannot do this right now.',
  failed: 'The Hub request failed.',
};
export const isOwnerFailureCode = (value: unknown): value is OwnerFailureCode => typeof value === 'string' && (OWNER_FAILURE_CODES as readonly string[]).includes(value);
const RPC_PREFIX = 'owner-bridge-';
/** The Agent's RPC error code for a bridge failure. */
export const ownerRpcCode = (code: OwnerFailureCode): string => `${RPC_PREFIX}${code}`;
export const ownerFailureOfRpcCode = (code: string): OwnerFailureCode | null => {
  const rest = code.startsWith(RPC_PREFIX) ? code.slice(RPC_PREFIX.length) : null;
  return isOwnerFailureCode(rest) ? rest : null;
};

export const isOwnerOp = (value: unknown): value is OwnerOp => typeof value === 'string' && Object.prototype.hasOwnProperty.call(OWNER_BRIDGE_OPS, value);

/** Whether an RPC frame is a `hub.owner.call` for a `concurrent` op. */
export function isConcurrentOwnerCall(message: unknown): boolean {
  const frame = message as { method?: unknown; params?: { op?: unknown } } | null;
  // A piece of a file upload is as slow as the network, so it holds up nothing either.
  if (frame?.method === 'savesphere.attach.piece' || frame?.method === 'hub.owner.deckExport') return true;
  const name = frame?.method === 'hub.owner.call' ? frame.params?.op : undefined;
  return isOwnerOp(name) && (OWNER_BRIDGE_OPS[name] as OwnerOpDef).concurrent === true;
}

/** A copy of plain JSON data with `undefined` members dropped, or `undefined` for anything else (a class instance, a function, a prototype name, too deep). */
function plain(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'object' || depth >= MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    const items = value.map((item) => plain(item, depth + 1));
    return items.includes(undefined) ? undefined : items;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return undefined;
    if (member === undefined) continue;
    const copy = plain(member, depth + 1);
    if (copy === undefined) return undefined;
    out[key] = copy;
  }
  return out;
}

const encoder = new TextEncoder();
const bytesOf = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;

export type OwnerCallParsed =
  | { readonly ok: true; readonly op: OwnerOp; readonly params: Record<string, unknown> }
  | { readonly ok: false; readonly code: 'invalid' | 'too-large' };

/** The strict grammar of one call: a known op, plain data within the size limit, matching the op's closed schema. Never throws. */
export function parseOwnerCall(name: unknown, params: unknown): OwnerCallParsed {
  if (!isOwnerOp(name)) return { ok: false, code: 'invalid' };
  const copy = plain(params, 0);
  if (typeof copy !== 'object' || copy === null || Array.isArray(copy)) return { ok: false, code: 'invalid' };
  if (bytesOf(copy) > OWNER_PARAMS_MAX_BYTES) return { ok: false, code: 'too-large' };
  if (!Value.Check(OWNER_BRIDGE_OPS[name].params, copy)) return { ok: false, code: 'invalid' };
  return { ok: true, op: name, params: copy as Record<string, unknown> };
}

/** Why an answer may not cross, or null when it matches the op's schema and size limit. */
export function ownerResultProblem(name: OwnerOp, result: unknown): 'too-large' | 'failed' | null {
  if (typeof result !== 'object' || result === null || !Value.Check(OWNER_BRIDGE_OPS[name].result, result)) return 'failed';
  return bytesOf(result) > OWNER_RESULT_MAX_BYTES ? 'too-large' : null;
}

/** The longest a deck export may take: the Hub builds the whole file inside the request. */
export const OWNER_DECK_EXPORT_TIMEOUT_MS = SLOW_TRANSFER.timeoutMs;
/** The partial file name main gives the Agent for a deck export; nothing else is written. */
export const OWNER_DECK_PARTIAL = /^\.dude-deck-[0-9a-f]{16}\.partial$/;
/** The closed shape of one deck save asked of main or the Agent. */
export const isDeckExportRequest = (format: unknown, deckId: unknown): format is SaveSphereDeckExportFormat =>
  (SAVESPHERE_DECK_EXPORT_FORMATS as readonly unknown[]).includes(format) && (deckId === null || (typeof deckId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(deckId)));

export interface OwnerAgentMethodMap {
  /** One allowlisted owner call with the owner bearer held on this Agent. */
  'hub.owner.call': { params: { op: OwnerOp; params: unknown }; result: unknown };
  /** A fresh password entry on the owner session, for the actions that need one in the last 5 minutes. The password is only a parameter. */
  'hub.owner.stepUp': { params: { password: string }; result: { ok: true; until: string } };
  /** Main only (32-SS6, Milestone 1087): the bytes of a finished export from `offset`; main writes them to the file the owner chose. */
  'hub.owner.exportPiece': { params: { id: string; offset: number }; result: { bytes: Uint8Array; size: number } };
  /** Main only: sends the next part of the package at `path` (a file the owner picked) through the resumable upload; `uploadId` resumes. */
  /** Main only (Milestone 1102): downloads a deck (every deck with `deckId` null) into `path`, a new partial file main named beside the file the owner picked. */
  'hub.owner.deckExport': { params: { format: SaveSphereDeckExportFormat; deckId: string | null; path: string }; result: { written: number } };
  'hub.owner.importUploadPiece': { params: { path: string; uploadId: string | null }; result: { uploadId: string; receivedBytes: number; totalBytes: number; done: boolean } };
}
export const OWNER_AGENT_METHODS = ['hub.owner.call', 'hub.owner.stepUp', 'hub.owner.exportPiece', 'hub.owner.importUploadPiece', 'hub.owner.deckExport'] as const satisfies readonly (keyof OwnerAgentMethodMap)[];
