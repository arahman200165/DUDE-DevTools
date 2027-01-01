import { HubApiError, HubProtocolError } from '@dude-devtools/api-client';
import type { HubClient } from '@dude-devtools/api-client';
import {
  OWNER_AI_REFUSALS, OWNER_BRIDGE_OPS, OWNER_EXPORT_PIECE_BYTES, OWNER_FAILURE_MESSAGES, OWNER_PASSWORD_MAX, OWNER_STRUCTURE_REFUSALS, OWNER_TRANSFER_REFUSALS, ownerResultProblem, ownerRpcCode, parseOwnerCall,
  isDeckExportRequest,
} from '@dude-devtools/contracts';
import type { OwnerAiRefusal, OwnerFailureCode, OwnerOp, OwnerOpDef, OwnerOpParams, OwnerOpResult, OwnerStructureRefusal, OwnerTransferRefusal } from '@dude-devtools/contracts';
import { HubManagerError } from './errors.js';
import type { OwnerSession } from './owner-session.js';
import { isDeckPartialPath, writeDeckPartial } from '../savesphere/write-deck-partial.js';
import { uploadPackagePiece } from '../savesphere/import/stage-import-file.js';
import type { PackagePieceResult } from '../savesphere/import/stage-import-file.js';
import { HubTransportError } from './pinned-transport.js';

/**
 * The Agent's side of the desktop owner bridge (32-SS6, Milestone 1081, PD-279): one runner per entry of `OWNER_BRIDGE_OPS`, each a typed api-client call with the owner bearer the Agent holds in memory.
 * It keeps nothing: parameters, passwords and answers exist only for the call, and a failure is a closed code with a fixed sentence (never the Hub's text).
 */
type Runners = { readonly [O in OwnerOp]: (api: HubClient, token: string, params: OwnerOpParams<O>) => Promise<OwnerOpResult<O>> };

export const OWNER_OP_RUNNERS: Runners = {
  'sharing.state': (api, t) => api.saveSphereSharingState(t),
  'sharing.update': (api, t, p) => api.saveSphereUpdateSharingSettings(t, p.body),
  'sharing.pause': (api, t, p) => api.saveSphereSetSharingPaused(t, p.paused),
  'sharing.overview': (api, t) => api.saveSphereShareOverview(t),
  'sharing.marks': (api, t, p) => api.saveSphereShareMarks(t, p),
  'sharing.treatAsMine': (api, t, p) => api.saveSphereTreatAsMine(t, p.body),
  'sharing.inviteMail': (api, t) => api.saveSphereInviteMail(t),
  'sharing.setInviteMail': (api, t, p) => api.saveSphereSetInviteMail(t, p),
  'shares.list': (api, t, p) => api.saveSphereListShares(t, p),
  'shares.get': (api, t, p) => api.saveSphereGetShare(t, p.shareId),
  'shares.create': (api, t, p) => api.saveSphereCreateShare(t, p.body),
  'shares.update': (api, t, p) => api.saveSphereUpdateShare(t, p.shareId, p.body),
  'shares.revoke': (api, t, p) => api.saveSphereRevokeShare(t, p.shareId),
  'shares.candidates': (api, t, p) => api.saveSphereShareCandidates(t, p),
  'shares.addMembers': (api, t, p) => api.saveSphereAddShareMembers(t, p.shareId, p.guestIds),
  'shares.removeMember': (api, t, p) => api.saveSphereRemoveShareMember(t, p.shareId, p.guestId),
  'shares.addItems': (api, t, p) => api.saveSphereAddShareItems(t, p.shareId, p.itemIds),
  'shares.removeItem': (api, t, p) => api.saveSphereRemoveShareItem(t, p.shareId, p.itemId),
  'presets.list': (api, t) => api.saveSphereListSharePresets(t),
  'presets.create': (api, t, p) => api.saveSphereCreateSharePreset(t, p.body),
  'presets.update': (api, t, p) => api.saveSphereUpdateSharePreset(t, p.presetId, p.body),
  'presets.delete': (api, t, p) => api.saveSphereDeleteSharePreset(t, p.presetId),
  'guests.list': (api, t) => api.saveSphereListGuests(t),
  'guests.invite': (api, t, p) => api.saveSphereInviteGuest(t, p.body),
  'guests.revokeInvite': (api, t, p) => api.saveSphereRevokeGuestInvite(t, p.inviteId),
  'guests.revoke': (api, t, p) => api.saveSphereRevokeGuest(t, p.guestId),
  'guests.sessions': (api, t, p) => api.saveSphereListGuestSessions(t, p.guestId),
  'guests.revokeSessions': (api, t, p) => api.saveSphereRevokeGuestSessions(t, p.guestId),
  'guests.revokeSession': (api, t, p) => api.saveSphereRevokeGuestSession(t, p.guestId, p.sessionId),
  'views.evaluate': (api, t, p) => api.saveSphereEvaluateView(t, p.viewId, p.body),
  'savedSearches.evaluate': (api, t, p) => api.saveSphereEvaluateSavedSearch(t, p.savedSearchId, p.body),
  'links.candidates': (api, t, p) => api.saveSpherePublicLinkCandidates(t, p),
  'links.list': (api, t, p) => api.saveSphereListPublicLinks(t, p),
  'links.get': (api, t, p) => api.saveSphereGetPublicLink(t, p.linkId),
  'links.create': (api, t, p) => api.saveSphereCreatePublicLink(t, p.body),
  'links.update': (api, t, p) => api.saveSphereUpdatePublicLink(t, p.linkId, p.body),
  'links.revoke': (api, t, p) => api.saveSphereRevokePublicLink(t, p.linkId),
  'links.access': (api, t, p) => api.saveSpherePublicLinkAccess(t, p.linkId),
  'comments.threads': (api, t, p) => api.saveSphereCommentThreads(t, p.itemId),
  'comments.create': (api, t, p) => api.saveSphereCreateCommentThread(t, p.itemId, p.body),
  'comments.reply': (api, t, p) => api.saveSphereReplyToCommentThread(t, p.itemId, p.threadId, p.text),
  'comments.setResolved': (api, t, p) => api.saveSphereResolveCommentThread(t, p.itemId, p.threadId, p.resolved),
  'comments.edit': (api, t, p) => api.saveSphereEditComment(t, p.itemId, p.commentId, p.text),
  'comments.delete': (api, t, p) => api.saveSphereDeleteComment(t, p.itemId, p.commentId),
  'export.preview': (api, t, p) => refusable(() => api.saveSphereExportPreview(t, p.body)),
  'export.start': (api, t, p) => refusable(() => api.saveSphereExportStart(t, p.body)),
  'export.jobs': (api, t) => api.saveSphereExportJobs(t),
  'export.job': (api, t, p) => api.saveSphereExportJob(t, p.id),
  'export.delete': (api, t, p) => api.saveSphereExportDelete(t, p.id),
  'import.preview': (api, t, p) => refusable(() => api.saveSphereImportPreview(t, p.body)),
  'import.start': (api, t, p) => refusable(() => api.saveSphereImportStart(t, p.body)),
  'import.jobs': (api, t) => api.saveSphereImportJobs(t),
  'import.job': (api, t, p) => api.saveSphereImportJob(t, p.id),
  'copilot.preview': (api, t, p) => aiRefusable(() => api.saveSphereCopilotPreview(t, p)),
  'copilot.ask': (api, t, p) => aiRefusable(() => api.saveSphereCopilotAsk(t, p)),
  'copilot.threads': (api, t) => api.saveSphereCopilotThreads(t),
  'copilot.thread': (api, t, p) => api.saveSphereCopilotThread(t, p.id),
  'copilot.deleteThread': (api, t, p) => api.saveSphereCopilotDeleteThread(t, p.id),
  'copilot.deleteAllThreads': (api, t, p) => api.saveSphereCopilotDeleteAllThreads(t, p.confirm),
  'summaries.preview': (api, t, p) => aiRefusable(() => api.saveSphereSummaryPreview(t, p)),
  'summaries.create': (api, t, p) => aiRefusable(() => api.saveSphereSummarize(t, p)),
  'summaries.get': (api, t, p) => api.saveSphereGetSummary(t, p),
  'summaries.delete': (api, t, p) => api.saveSphereDeleteSummary(t, p.id),
  'related.list': (api, t, p) => api.saveSphereItemRelated(t, p.id),
  'suggestions.get': (api, t, p) => api.saveSphereItemProposal(t, p.id),
  'suggestions.accept': (api, t, p) => aiRefusable(() => api.saveSphereAcceptProposal(t, p.id, p.body)),
  'suggestions.reject': (api, t, p) => aiRefusable(() => api.saveSphereRejectProposal(t, p.id, p.body)),
  'suggestions.undo': (api, t, p) => aiRefusable(() => api.saveSphereUndoProposal(t, p.id)),
  'suggestions.organize': (api, t, p) => api.saveSphereOrganizeItem(t, p.id),
  'suggestions.duplicates': (api, t, p) => api.saveSphereItemNearDuplicates(t, p.id),
  'pins.set': (api, t, p) => api.saveSphereSetItemPins(t, p.itemId, p.body),
  'pins.remove': (api, t, p) => api.saveSphereRemoveItemPin(t, p.itemId, p.field),
  'tags.rename': (api, t, p) => api.saveSphereRenameTag(t, p.id, p.body.name),
  'tags.merge': (api, t, p) => api.saveSphereMergeTags(t, p.id, p.body.targetId),
  'collections.reorder': (api, t, p) => api.saveSphereReorderCollections(t, p.body),
  'attachments.trash': (api, t, p) => api.saveSphereTrashAttachment(t, p.id, p.attachmentId),
  'attachments.restore': (api, t, p) => api.saveSphereRestoreAttachment(t, p.id, p.attachmentId),
  'types.list': (api, t) => api.saveSphereListTypes(t),
  'types.create': (api, t, p) => structureRefusable(() => api.saveSphereCreateType(t, p.body)),
  'types.update': (api, t, p) => structureRefusable(() => api.saveSphereUpdateType(t, p.id, p.body)),
  'types.delete': (api, t, p) => structureRefusable(() => api.saveSphereDeleteType(t, p.id)),
  'types.reorder': (api, t, p) => structureRefusable(() => api.saveSphereReorderTypes(t, p.body)),
  'types.movePreview': (api, t, p) => structureRefusable(() => api.saveSphereTypeMovePreview(t, p.id, p.body)),
  'types.move': (api, t, p) => structureRefusable(() => api.saveSphereTypeMove(t, p.id, p.body)),
  'properties.list': (api, t, p) => api.saveSphereListProperties(t, p.typeId),
  'properties.create': (api, t, p) => structureRefusable(() => api.saveSphereCreateProperty(t, p.body)),
  'properties.update': (api, t, p) => structureRefusable(() => api.saveSphereUpdateProperty(t, p.id, p.body)),
  'properties.delete': (api, t, p) => structureRefusable(() => api.saveSphereDeleteProperty(t, p.id)),
  'properties.reorder': (api, t, p) => structureRefusable(() => api.saveSphereReorderProperties(t, p.body)),
  'properties.kindChangePreview': (api, t, p) => structureRefusable(() => api.saveSpherePropertyKindChangePreview(t, p.id, p.body)),
  'properties.kindChange': (api, t, p) => structureRefusable(() => api.saveSpherePropertyKindChange(t, p.id, p.body)),
  'views.list': (api, t) => api.saveSphereListViews(t),
  'views.create': (api, t, p) => structureRefusable(() => api.saveSphereCreateView(t, p.body)),
  'views.update': (api, t, p) => structureRefusable(() => api.saveSphereUpdateView(t, p.id, p.body)),
  'views.delete': (api, t, p) => structureRefusable(() => api.saveSphereDeleteView(t, p.id)),
  'views.reorder': (api, t, p) => structureRefusable(() => api.saveSphereReorderViews(t, p.body)),
  'items.create': (api, t, p) => api.saveSphereCreateItem(t, p.body),
  'reminders.settings': (api, t) => api.saveSphereReminderSettings(t),
  'reminders.updateSettings': (api, t, p) => api.saveSphereUpdateReminderSettings(t, p.body),
  'reminders.reschedule': (api, t, p) => api.saveSphereRescheduleReminders(t, p.body),
  'cards.makePreview': (api, t, p) => structureRefusable(() => api.saveSphereCardsMakePreview(t, p.body)),
  'cards.make': (api, t, p) => structureRefusable(() => api.saveSphereCardsMakeConfirm(t, p.body)),
  'cards.resetPreview': (api, t, p) => structureRefusable(() => api.saveSphereCardsResetPreview(t, p.body)),
  'cards.reset': (api, t, p) => structureRefusable(() => api.saveSphereCardsResetConfirm(t, p.body)),
  'cards.resetUndo': (api, t, p) => structureRefusable(() => api.saveSphereUndoCardsReset(t, p.body)),
  'cards.settings': (api, t) => api.saveSphereCardsSettings(t),
  'cards.updateSettings': (api, t, p) => api.saveSphereUpdateCardsSettings(t, p.body),
  'pdfExport.start': (api, t, p) => api.saveSphereExportAnnotatedPdf(t, p.itemId, p.attachmentId, { flatten: p.flatten }),
  'pdfExport.get': (api, t, p) => api.saveSphereGetPdfExport(t, p.id, p.attachmentId, p.jobId),
  'audit.imageLinksUpgraded': (api, t, p) => api.saveSphereNotifyClientEvent(t, { event: 'image-links-upgraded', count: p.count }),
};

/** A refused type, property or view change with a closed reason becomes data, so the screens word it; only the reason crosses. */
async function structureRefusable<T>(work: () => Promise<T>): Promise<T | OwnerStructureRefusal> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HubApiError && error.reason !== undefined && OWNER_STRUCTURE_REFUSALS.includes(error.reason)) return { refused: error.reason };
    throw error;
  }
}

/** A 409 with a closed Copilot, summary or suggestion reason becomes data, so the screens word it; only the reason crosses. */
async function aiRefusable<T>(work: () => Promise<T>): Promise<T | OwnerAiRefusal> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HubApiError && error.status === 409 && error.reason !== undefined && OWNER_AI_REFUSALS.includes(error.reason)) return { refused: error.reason };
    throw error;
  }
}

/** A Hub refusal with a closed reason the screens word becomes data; only the reason crosses, never the Hub's text. An import refusal names its cause as "(reason)" at the end. */
async function refusable<T>(work: () => Promise<T>): Promise<T | OwnerTransferRefusal> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HubApiError && error.status !== 403) {
      const detail = /\(([a-z][a-z-]{1,40})\)\s*$/.exec(error.message)?.[1];
      const reason = [detail, error.reason].find((r): r is string => r !== undefined && OWNER_TRANSFER_REFUSALS.includes(r));
      if (reason !== undefined) return { refused: reason };
    }
    throw error;
  }
}

/** The closed failure of anything that went wrong. `stepUp` marks the one call whose 403 means a wrong password. */
export function ownerFailureOf(error: unknown, stepUp = false): OwnerFailureCode {
  if (error instanceof HubManagerError) {
    switch (error.code) {
      case 'owner-not-signed-in': return 'signed-out';
      case 'owner-session-expired': return 'session-expired';
      case 'not-enrolled':
      case 'enrollment-revoked': return 'not-enrolled';
      case 'hub-unreachable': return 'offline';
      case 'tls-untrusted':
      case 'untrusted-tls':
      case 'authority-changed': return 'untrusted';
      default: return 'unavailable';
    }
  }
  if (error instanceof HubProtocolError) return 'failed';
  if (!(error instanceof HubApiError)) return 'failed';
  const { status, code, reason } = error;
  if (status === 400) return reason === 'limit-exceeded' ? 'limit-exceeded' : 'invalid';
  if (status === 401) return 'session-expired';
  if (status === 403) {
    if (code === 'step-up-required') return 'step-up-required';
    return stepUp ? 'wrong-password' : 'forbidden';
  }
  if (status === 404) return 'not-found';
  if (status === 409) {
    if (reason === 'revision-conflict' || reason === 'limit-exceeded' || reason === 'unavailable') return reason;
    if (reason === 'stale-revision') return 'revision-conflict';
    return 'conflict';
  }
  if (status === 413) return 'too-large';
  if (status === 423) return 'locked-out';
  if (status === 429) return 'rate-limited';
  if (code === 'oidc-unavailable' || reason === 'oidc-unavailable') return 'google-unavailable';
  return status >= 500 ? 'unavailable' : 'failed';
}

/** What the RPC server forwards: the `owner-bridge-<code>` RPC code and its fixed sentence. */
export class OwnerBridgeError extends Error {
  readonly code: string;
  constructor(readonly failure: OwnerFailureCode) {
    super(OWNER_FAILURE_MESSAGES[failure]);
    this.name = 'OwnerBridgeError';
    this.code = ownerRpcCode(failure);
  }
}

const refuse = (code: OwnerFailureCode): OwnerBridgeError => new OwnerBridgeError(code);
const PIECE_TIMEOUT_MS = 60_000;
const DECK_TIMEOUT_MS = 300_000;

export interface OwnerBridge {
  call(params: unknown): Promise<unknown>;
  stepUp(params: unknown): Promise<{ ok: true; until: string }>;
  exportPiece(params: unknown): Promise<{ bytes: Uint8Array; size: number }>;
  importUploadPiece(params: unknown): Promise<PackagePieceResult>;
  deckExport(params: unknown): Promise<{ written: number }>;
}

/** `session` is read per call, so nothing outlives it; a throw from it (no Hub runtime) is `unavailable`. */
export function createOwnerBridge(session: () => Pick<OwnerSession, 'withOwner'>): OwnerBridge {
  const withOwner = async <T>(work: (api: HubClient, token: string) => Promise<T>, stepUp = false, timeoutMs?: number): Promise<T> => {
    // The connection layer reports every transport failure as unreachable; an oversize answer is noted before it gets there.
    let oversize = false;
    try {
      return await session().withOwner(async (api, token) => {
        try {
          return await work(api, token);
        } catch (error) {
          oversize = error instanceof HubTransportError && error.code === 'too-large';
          throw error;
        }
      }, timeoutMs === undefined ? {} : { timeoutMs });
    } catch (error) {
      if (oversize) throw refuse('too-large');
      throw refuse(ownerFailureOf(error, stepUp));
    }
  };

  return {
    async call(raw) {
      const request = (typeof raw === 'object' && raw !== null ? raw : {}) as { op?: unknown; params?: unknown };
      const parsed = parseOwnerCall(request.op, request.params);
      if (!parsed.ok) throw refuse(parsed.code);
      const run = OWNER_OP_RUNNERS[parsed.op] as (api: HubClient, token: string, params: unknown) => Promise<unknown>;
      const result = await withOwner((api, token) => run(api, token, parsed.params), false, (OWNER_BRIDGE_OPS[parsed.op] as OwnerOpDef).hubTimeoutMs);
      const problem = ownerResultProblem(parsed.op, result);
      if (problem !== null) throw refuse(problem);
      return result;
    },
    async stepUp(raw) {
      const password = (raw as { password?: unknown } | null)?.password;
      if (typeof password !== 'string' || password.length < 1 || password.length > OWNER_PASSWORD_MAX) throw refuse('invalid');
      const answer = await withOwner((api, token) => api.stepUp(token, password), true);
      return { ok: true, until: answer.steppedUpUntil };
    },
    async exportPiece(raw) {
      const { id, offset } = (raw ?? {}) as { id?: unknown; offset?: unknown };
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || !Number.isSafeInteger(offset) || (offset as number) < 0) throw refuse('invalid');
      const start = offset as number;
      const piece = await withOwner((api, token) => api.saveSphereExportDownload(token, id, { range: { start, end: start + OWNER_EXPORT_PIECE_BYTES - 1 } }), false, PIECE_TIMEOUT_MS);
      if (piece.start !== start) throw refuse('failed');
      return { bytes: piece.bytes, size: piece.size };
    },
    async deckExport(raw) {
      const { format, deckId, path } = (raw ?? {}) as { format?: unknown; deckId?: unknown; path?: unknown };
      if (!isDeckExportRequest(format, deckId) || !isDeckPartialPath(path)) throw refuse('invalid');
      const file = await withOwner((api, token) => api.saveSphereExportDeck(token, { format, ...(deckId === null ? {} : { deckId: deckId as string }) }), false, DECK_TIMEOUT_MS);
      try { await writeDeckPartial(path, file.bytes); } catch { throw refuse('failed'); }
      return { written: file.bytes.length };
    },
    async importUploadPiece(raw) {
      const { path, uploadId } = (raw ?? {}) as { path?: unknown; uploadId?: unknown };
      if (typeof path !== 'string' || (uploadId !== null && (typeof uploadId !== 'string' || uploadId.length < 1 || uploadId.length > 128))) throw refuse('invalid');
      return withOwner((api, token) => uploadPackagePiece(api, token, path, uploadId), false, PIECE_TIMEOUT_MS);
    },
  };
}
