import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_GUEST_APP_PAGE, HUB_GUEST_INVITE_FRAGMENT, HUB_SAVESPHERE_GUESTS_PATH, HUB_SAVESPHERE_GUEST_INVITES_PATH, HUB_SAVESPHERE_SHARES_PATH, HUB_SAVESPHERE_SHARE_CANDIDATES_PATH,
  HUB_SAVESPHERE_SHARE_PRESETS_PATH, HUB_SAVESPHERE_SHARING_PATH, HUB_SAVESPHERE_SHARING_PAUSE_PATH, HUB_SAVESPHERE_TREAT_AS_MINE_PATH, HUB_SAVESPHERE_SHARING_OVERVIEW_PATH, HUB_SAVESPHERE_SHARE_MARKS_PATH, SaveSphereShareOverviewResponse, SaveSphereShareMarksRequest, SaveSphereShareMarksResponse, OkResponse,
  HUB_SAVESPHERE_INVITE_MAIL_PATH, SaveSphereInviteMailState, SaveSphereInviteMailUpdate, SaveSphereErrorEnvelope, SaveSphereGuestInviteCreateRequest,
  SaveSphereGuestInviteCreateResponse, SaveSphereGuestInviteParams, SaveSphereGuestInviteRevokeResponse, SaveSphereGuestParams, SaveSphereGuestRevokeResponse, SaveSphereGuestSessionParams,
  SaveSphereGuestSessionsResponse, SaveSphereGuestSessionsRevokeResponse, SaveSphereGuestsResponse, SaveSphereShare, SaveSphereShareCandidatesRequest, SaveSphereShareCandidatesResponse,
  SaveSphereShareCreateRequest, SaveSphereShareItemParams, SaveSphereShareItemsAddRequest, SaveSphereShareListQuery, SaveSphereShareMemberParams, SaveSphereShareMembersAddRequest,
  SaveSphereShareParams, SaveSphereSharePreset, SaveSphereSharePresetCreateRequest, SaveSphereSharePresetParams, SaveSphereSharePresetUpdateRequest, SaveSphereSharePresetsResponse,
  SaveSphereShareUpdateRequest, SaveSphereSharesResponse, SaveSphereSharingPauseRequest, SaveSphereSharingPauseResponse, SaveSphereSharingSettingsUpdate, SaveSphereSharingState, SaveSphereTreatAsMineRequest,
} from '@dude-devtools/contracts/hub';
import { shareState } from '@dude-devtools/savesphere';
import type { GuestStore } from '../../auth/guest/guest-store.js';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { afterValidation } from '../../security/auth-order.js';
import { PasswordNeeded, createRequireRecentPassword, passwordConfirmation, refuseWithoutPassword } from '../../auth/step-up.js';
import { SaveSphereError, auditEvent, commit } from '../../savesphere/context.js';
import type { NotesServices } from '../../savesphere/index.js';
import { closeAllPublicVisits } from '../../savesphere/sharing/link-visits.js';
import { treatAsMineAndPurge } from '../../savesphere/sharing/ai-purge.js';
import type { InviteMailer } from '../../savesphere/sharing/invite-mail.js';
import { createSharePresetService } from '../../savesphere/sharing/preset-service.js';
import { createShareCandidates } from '../../savesphere/sharing/share-candidates.js';
import { createShareMarks } from '../../savesphere/sharing/share-marks.js';
import { AI_POLICY_OPENNESS, createShareService } from '../../savesphere/sharing/share-service.js';
import { readSharingSettings, writeSharingSettings } from '../../savesphere/sharing/sharing-settings.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereSharingRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services over `savesphere.db` (the database the guest routes read), supplied by `run`; without them every route answers 409. */
  notes: () => NotesServices | undefined;
  guests: GuestStore;
  /** The origin Google returns a guest to (`oidc.redirectOrigin`), where an invite link must point; undefined while Google sign-in is not set up. */
  inviteOrigin: () => string | undefined;
  /** Whether the managed Cloudflare Tunnel publishes this Hub (PD-284). */
  viaTunnel?: () => boolean;
  /** Emails invites (Milestone 1079); without it a link is only copied. */
  inviteMail?: () => InviteMailer | undefined;
  /** Drops the vectors a guest policy change or "Treat as mine" left ineligible (PD-280). */
  purgeVectors?: (itemIds: readonly string[]) => void;
  now: () => number;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The owner's sharing routes (32-SS6, Milestone 1059, PD-269 to PD-273, PD-278, PD-279; contract `savesphere-sharing.schema.ts`, which lists them): the switch and pause, shares, presets, guests, invites and
 * guest sessions. OWNER credential on every route. Whatever gives anyone more access or loosens a protection needs step-up (a password entry within 5 minutes on every session kind): creating a share or an
 * invite; adding members, included items or capabilities; a later expiry or a looser AI policy (on a share or the default); resuming; switching sharing on; "Treat as mine" where it removes a guest mark; and
 * allowing invite email. It is judged against what is stored. Taking access away and saving what is already so never ask. The routes translate and compose:
 * `share-service.ts`, `preset-service.ts` and `guest-store.ts` own the rules and the audit rows. Every revocation is read by the next guest request. No invite link or token is logged or audited.
 */
export function registerSaveSphereSharingRoutes(app: FastifyInstance, options: SaveSphereSharingRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const requireRecentPassword = createRequireRecentPassword(options.now);
  const store = options.guests;
  const ownerOf = (request: FastifyRequest): OwnerContext => request.owner as OwnerContext;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: ownerOf(request).ownerId });
  const confirmOf = (request: FastifyRequest): (() => void) => passwordConfirmation(request, options.now);
  const by = (request: FastifyRequest): { ownerId: string; ip: string | undefined } => ({ ownerId: ownerOf(request).ownerId, ip: request.ip });

  const servicesOf = (notes: NotesServices) => ({
    ctx: notes.ctx,
    shares: createShareService(notes.ctx, { isLiveGuest: (id) => { const guest = store.getGuest(id); return guest !== null && guest.state !== 'revoked'; }, onAiPurge: (itemIds) => options.purgeVectors?.(itemIds) }),
    presets: createSharePresetService(notes.ctx),
    candidates: createShareCandidates({ db: notes.ctx.db, engine: () => notes.structure }),
    marks: createShareMarks({ db: notes.ctx.db, engine: () => notes.structure, now: options.now }),
  });
  type Services = ReturnType<typeof servicesOf>;

  const run = <T extends FastifyReply | Promise<FastifyReply>>(reply: FastifyReply, work: (services: Services) => T): T | FastifyReply => {
    void reply.header('Cache-Control', 'no-store');
    const notes = options.notes();
    if (notes === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return work(servicesOf(notes));
    } catch (error) {
      if (error instanceof PasswordNeeded) return refuseWithoutPassword(reply);
      if (!(error instanceof SaveSphereError)) throw error;
      const failure = error.code === 'limit-exceeded' ? { status: 409, code: 'conflict' as const } : failureOf(error.code);
      return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
    }
  };

  const guestView = (services: Services, guestId: string) => {
    const guest = store.getGuest(guestId);
    if (guest === null) throw new SaveSphereError('not-found', 'That guest does not exist.');
    return { ...guest, shareIds: services.shares.shareIdsOf(guestId) };
  };

  const stateOf = <S extends object>(state: S): S & { viaTunnel: boolean } => ({ ...state, viaTunnel: options.viaTunnel?.() === true });

  // ---- The switch and pause -----------------------------------------------------------------------------------------------------------------------------

  typed.get(HUB_SAVESPHERE_SHARING_PATH, { preHandler, schema: { response: { 200: SaveSphereSharingState, ...ERRORS } } },
    async (_request, reply) => run(reply, ({ ctx }) => reply.code(200).send(stateOf(readSharingSettings(ctx.db)))));

  typed.patch(HUB_SAVESPHERE_SHARING_PATH, { preHandler, schema: { body: SaveSphereSharingSettingsUpdate, response: { 200: SaveSphereSharingState, ...ERRORS } } },
    async (request, reply) => run(reply, ({ ctx }) => {
      const next = commit(ctx, () => {
        const at = ctx.now();
        const before = readSharingSettings(ctx.db);
        const after = { ...before, enabled: request.body.enabled ?? before.enabled, aiGuestDefault: request.body.aiGuestDefault ?? before.aiGuestDefault };
        if (after.enabled === before.enabled && after.aiGuestDefault === before.aiGuestDefault) return after;
        if ((after.enabled && !before.enabled) || AI_POLICY_OPENNESS[after.aiGuestDefault] > AI_POLICY_OPENNESS[before.aiGuestDefault]) confirmOf(request)();
        writeSharingSettings(ctx.db, after, at);
        const actor = actorOf(request);
        if (after.enabled !== before.enabled) auditEvent(ctx, { event: after.enabled ? 'sharing.enabled' : 'sharing.disabled', actor, at, dedupeKey: `sharing.switch:${ctx.newId()}`, detail: {} });
        if (after.aiGuestDefault !== before.aiGuestDefault) {
          auditEvent(ctx, { event: 'savesphere.settings-changed', actor, at, dedupeKey: `settings.changed:${ctx.newId()}`, detail: { setting: 'sharing', aiGuestDefault: after.aiGuestDefault } });
        }
        return after;
      });
      return reply.code(200).send(stateOf(next));
    }));

  typed.post(HUB_SAVESPHERE_SHARING_PAUSE_PATH, { preHandler, schema: { body: SaveSphereSharingPauseRequest, response: { 200: SaveSphereSharingPauseResponse, ...ERRORS } } },
    async (request, reply) => run(reply, ({ ctx }) => {
      const result = commit(ctx, () => {
        const at = ctx.now();
        const before = readSharingSettings(ctx.db);
        const state = { ...before, paused: request.body.paused };
        if (before.paused && !state.paused) confirmOf(request)();
        if (state.paused !== before.paused) writeSharingSettings(ctx.db, state, at);
        // Pausing closes every guest session, not only refuses it: none comes back when sharing is resumed.
        const closedSessions = state.paused ? store.closeAllSessions() : 0;
        if (state.paused) closeAllPublicVisits(ctx.db);
        if (state.paused !== before.paused || closedSessions > 0) {
          auditEvent(ctx, { event: state.paused ? 'sharing.paused' : 'sharing.resumed', actor: actorOf(request), at, dedupeKey: `sharing.pause:${ctx.newId()}`, detail: { closedSessions } });
        }
        return { state, closedSessions };
      });
      return reply.code(200).send({ ...result, state: stateOf(result.state) });
    }));

  // ---- What is shared, for the Sharing screen and the owner's marks (PD-279): reads only ------------------------------------------------------------------

  typed.get(HUB_SAVESPHERE_SHARING_OVERVIEW_PATH, { preHandler, schema: { response: { 200: SaveSphereShareOverviewResponse, ...ERRORS } } },
    async (_request, reply) => run(reply, ({ marks }) => reply.code(200).send(marks.overview())));

  typed.post(HUB_SAVESPHERE_SHARE_MARKS_PATH, { preHandler, schema: { body: SaveSphereShareMarksRequest, response: { 200: SaveSphereShareMarksResponse, ...ERRORS } } },
    async (request, reply) => run(reply, ({ marks }) => reply.code(200).send(marks.marks(request.body.itemIds))));

  // ---- "Treat as mine" (PD-280) ------------------------------------------------------------------------------------------------------------------------

  typed.post(HUB_SAVESPHERE_TREAT_AS_MINE_PATH, { preHandler, schema: { body: SaveSphereTreatAsMineRequest, response: { 200: OkResponse, ...ERRORS } } },
    async (request, reply) => run(reply, ({ ctx }) => {
      const purged = commit(ctx, () => {
        const at = ctx.now();
        const { kind, ...ids } = request.body;
        const itemIds = treatAsMineAndPurge(ctx, request.body, confirmOf(request));
        if (itemIds === null) throw new SaveSphereError('not-found', 'That does not exist.');
        auditEvent(ctx, { event: 'sharing.treated-as-mine', actor: actorOf(request), at, dedupeKey: `sharing.mine:${ctx.newId()}`, detail: { scope: kind, ...ids } });
        return itemIds;
      });
      options.purgeVectors?.(purged);
      return reply.code(200).send({ ok: true });
    }));

  // ---- Emailing invites (Milestone 1079, PD-269): the owner's own consent, on top of the provider's send grant ------------------------------------------

  typed.get(HUB_SAVESPHERE_INVITE_MAIL_PATH, { preHandler, schema: { response: { 200: SaveSphereInviteMailState, ...ERRORS } } },
    async (_request, reply) => run(reply, () => reply.code(200).send(options.inviteMail?.()?.state() ?? { accountId: null, accounts: [] })));

  typed.put(
    HUB_SAVESPHERE_INVITE_MAIL_PATH,
    {
      // Allowing needs the password again; withdrawing never does.
      preHandler: [preHandler, afterValidation(async (request: FastifyRequest, reply: FastifyReply) => ((request.body as SaveSphereInviteMailUpdate).accountId === null ? undefined : requireRecentPassword(request, reply)))],
      schema: { body: SaveSphereInviteMailUpdate, response: { 200: SaveSphereInviteMailState, ...ERRORS } },
    },
    async (request, reply) => run(reply, () => {
      const mail = options.inviteMail?.();
      if (mail === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
      return reply.code(200).send(mail.allow(request.body.accountId, actorOf(request)));
    }),
  );

  // ---- Shares -------------------------------------------------------------------------------------------------------------------------------------------

  typed.get(HUB_SAVESPHERE_SHARES_PATH, { preHandler, schema: { querystring: SaveSphereShareListQuery, response: { 200: SaveSphereSharesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, ({ shares }) => {
      const { targetKind, targetId, guestId, includeRevoked } = request.query;
      return reply.code(200).send({
        shares: shares.list().filter((share) => (includeRevoked === 'true' || share.revokedAt === null) && (targetKind === undefined || share.target.kind === targetKind)
          && (targetId === undefined || share.target.id === targetId) && (guestId === undefined || share.memberGuestIds.includes(guestId))),
      });
    }));

  typed.post(HUB_SAVESPHERE_SHARE_CANDIDATES_PATH, { preHandler, schema: { body: SaveSphereShareCandidatesRequest, response: { 200: SaveSphereShareCandidatesResponse, ...ERRORS } } },
    async (request, reply) => run(reply, ({ candidates }) => {
      const { target, includedItemIds } = request.body;
      const list = candidates.list({ target, ...(includedItemIds === undefined ? {} : { includedItemIds }) });
      if (list === null) throw new SaveSphereError('not-found', 'That cannot be shared.');
      return reply.code(200).send(list);
    }));

  typed.get(`${HUB_SAVESPHERE_SHARES_PATH}/:shareId`, { preHandler, schema: { params: SaveSphereShareParams, response: { 200: SaveSphereShare, ...ERRORS } } },
    async (request, reply) => run(reply, ({ shares }) => {
      const share = shares.get(request.params.shareId);
      if (share === undefined) throw new SaveSphereError('not-found', 'That share does not exist.');
      return reply.code(200).send(share);
    }));

  typed.post(HUB_SAVESPHERE_SHARES_PATH, { preHandler: [preHandler, requireRecentPassword], schema: { body: SaveSphereShareCreateRequest, response: { 201: SaveSphereShare, ...ERRORS } } },
    async (request, reply) => run(reply, ({ shares }) => reply.code(201).send(shares.create(request.body, actorOf(request)))));

  typed.patch(`${HUB_SAVESPHERE_SHARES_PATH}/:shareId`, { preHandler, schema: { params: SaveSphereShareParams, body: SaveSphereShareUpdateRequest, response: { 200: SaveSphereShare, ...ERRORS } } },
    async (request, reply) => run(reply, ({ shares }) => reply.code(200).send(shares.update(request.params.shareId, request.body, actorOf(request), confirmOf(request)))));

  typed.post(`${HUB_SAVESPHERE_SHARES_PATH}/:shareId/revoke`, { preHandler, schema: { params: SaveSphereShareParams, response: { 200: SaveSphereShare, ...ERRORS } } },
    async (request, reply) => run(reply, ({ shares }) => reply.code(200).send(shares.revoke(request.params.shareId, actorOf(request)))));

  typed.post(`${HUB_SAVESPHERE_SHARES_PATH}/:shareId/members`, { preHandler, schema: { params: SaveSphereShareParams, body: SaveSphereShareMembersAddRequest, response: { 200: SaveSphereShare, ...ERRORS } } },
    async (request, reply) => run(reply, ({ shares }) => reply.code(200).send(shares.addMembers(request.params.shareId, request.body.guestIds, actorOf(request), confirmOf(request)))));

  typed.delete(`${HUB_SAVESPHERE_SHARES_PATH}/:shareId/members/:guestId`, { preHandler, schema: { params: SaveSphereShareMemberParams, response: { 200: SaveSphereShare, ...ERRORS } } },
    async (request, reply) => run(reply, ({ shares }) => reply.code(200).send(shares.removeMembers(request.params.shareId, [request.params.guestId], actorOf(request)))));

  typed.post(`${HUB_SAVESPHERE_SHARES_PATH}/:shareId/items`, { preHandler, schema: { params: SaveSphereShareParams, body: SaveSphereShareItemsAddRequest, response: { 200: SaveSphereShare, ...ERRORS } } },
    async (request, reply) => run(reply, ({ shares }) => reply.code(200).send(shares.addIncludedItems(request.params.shareId, request.body.itemIds, actorOf(request), confirmOf(request)))));

  typed.delete(`${HUB_SAVESPHERE_SHARES_PATH}/:shareId/items/:itemId`, { preHandler, schema: { params: SaveSphereShareItemParams, response: { 200: SaveSphereShare, ...ERRORS } } },
    async (request, reply) => run(reply, ({ shares }) => reply.code(200).send(shares.removeIncludedItems(request.params.shareId, [request.params.itemId], actorOf(request)))));

  // ---- Presets ------------------------------------------------------------------------------------------------------------------------------------------

  typed.get(HUB_SAVESPHERE_SHARE_PRESETS_PATH, { preHandler, schema: { response: { 200: SaveSphereSharePresetsResponse, ...ERRORS } } },
    async (_request, reply) => run(reply, ({ presets }) => reply.code(200).send({ presets: presets.list() })));

  typed.post(HUB_SAVESPHERE_SHARE_PRESETS_PATH, { preHandler, schema: { body: SaveSphereSharePresetCreateRequest, response: { 201: SaveSphereSharePreset, ...ERRORS } } },
    async (request, reply) => run(reply, ({ presets }) => reply.code(201).send(presets.create(request.body, actorOf(request)))));

  typed.patch(`${HUB_SAVESPHERE_SHARE_PRESETS_PATH}/:presetId`, { preHandler, schema: { params: SaveSphereSharePresetParams, body: SaveSphereSharePresetUpdateRequest, response: { 200: SaveSphereSharePreset, ...ERRORS } } },
    async (request, reply) => run(reply, ({ presets }) => reply.code(200).send(presets.update(request.params.presetId, request.body, actorOf(request)))));

  typed.delete(`${HUB_SAVESPHERE_SHARE_PRESETS_PATH}/:presetId`, { preHandler, schema: { params: SaveSphereSharePresetParams, response: { 200: OkResponse, ...ERRORS } } },
    async (request, reply) => run(reply, ({ presets }) => { presets.remove(request.params.presetId, actorOf(request)); return reply.code(200).send({ ok: true }); }));

  // ---- Guests, invites and their sessions ---------------------------------------------------------------------------------------------------------------

  typed.get(HUB_SAVESPHERE_GUESTS_PATH, { preHandler, schema: { response: { 200: SaveSphereGuestsResponse, ...ERRORS } } },
    async (_request, reply) => run(reply, ({ shares }) => reply.code(200).send({
      guests: store.listGuests().map((guest) => ({ ...guest, shareIds: shares.shareIdsOf(guest.guestId) })),
      invites: store.listInvites(),
    })));

  typed.post(
    HUB_SAVESPHERE_GUEST_INVITES_PATH,
    { preHandler: [preHandler, requireRecentPassword], schema: { body: SaveSphereGuestInviteCreateRequest, response: { 201: SaveSphereGuestInviteCreateResponse, ...ERRORS, 503: SaveSphereErrorEnvelope } } },
    async (request, reply) => run(reply, (services): FastifyReply | Promise<FastifyReply> => {
      const origin = options.inviteOrigin();
      if (origin === undefined) return saveSphereFail(reply, 503, 'oidc-unavailable', 'Set up Google sign-in on this Hub before inviting guests.');
      const { email, shareId, displayName } = request.body;
      const share = services.shares.get(shareId);
      if (share === undefined) throw new SaveSphereError('not-found', 'That share does not exist.');
      if (shareState(share, options.now()) !== 'live') return saveSphereFail(reply, 409, 'conflict', 'That share has ended.');
      const created = store.createInvite({ email, shareId, ...(displayName === undefined ? {} : { displayName }), ...by(request) });
      if (created.status !== 'ok') {
        throw created.status === 'invalid-email' ? new SaveSphereError('invalid', 'That email address is not valid.') : new SaveSphereError('limit-exceeded', 'The guest limit is reached; remove a guest first.');
      }
      // Only a guest who has already signed in is added now. Anyone else joins when they redeem, so an invite that expires or is revoked leaves nothing behind for a later one to grant.
      if (created.guest.state === 'bound') {
        try {
          services.shares.addMembers(shareId, [created.guest.guestId], actorOf(request));
        } catch (error) {
          store.revokeInvite(created.invite.inviteId, by(request));
          throw error;
        }
      }
      const link = `${origin}${HUB_GUEST_APP_PAGE}#${HUB_GUEST_INVITE_FRAGMENT}=${created.token}`;
      const guest = guestView(services, created.guest.guestId);
      // Sent now, from memory: the token is never written to a queue, a log or the database. A failed send changes nothing about the invite.
      const send = options.inviteMail?.()?.send({ inviteId: created.invite.inviteId, to: created.invite.email, link }, actorOf(request));
      return (send ?? Promise.resolve({ status: 'not-configured' as const, code: null }))
        .then((mail) => reply.code(201).send({ guest, invite: created.invite, link, email: mail }));
    }),
  );

  typed.post(`${HUB_SAVESPHERE_GUEST_INVITES_PATH}/:inviteId/revoke`, { preHandler, schema: { params: SaveSphereGuestInviteParams, response: { 200: SaveSphereGuestInviteRevokeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, ({ shares }) => {
      const result = store.revokeInvite(request.params.inviteId, by(request));
      if (result.status !== 'ok') {
        if (result.status === 'not-found') throw new SaveSphereError('not-found', 'That invite does not exist.');
        return saveSphereFail(reply, 409, 'conflict', 'That invite was already used; remove the guest from the share instead.');
      }
      // Someone who never signed in may still have been added to the share by hand; taking the invite back takes that back too.
      if (result.changed && !result.bound && shares.get(result.invite.shareId)?.revokedAt === null) shares.removeMembers(result.invite.shareId, [result.invite.guestId], actorOf(request));
      return reply.code(200).send({ invite: result.invite });
    }));

  typed.post(`${HUB_SAVESPHERE_GUESTS_PATH}/:guestId/revoke`, { preHandler, schema: { params: SaveSphereGuestParams, response: { 200: SaveSphereGuestRevokeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (services) => {
      const { guestId } = request.params;
      guestView(services, guestId);
      // The guest row first: once it is revoked every session is refused, whatever happens to the memberships.
      const ended = store.revokeGuest(guestId, by(request));
      services.shares.removeGuest(guestId, actorOf(request));
      return reply.code(200).send({ guest: guestView(services, guestId), closedSessions: ended?.sessions ?? 0, revokedInvites: ended?.invites ?? 0 });
    }));

  typed.get(`${HUB_SAVESPHERE_GUESTS_PATH}/:guestId/sessions`, { preHandler, schema: { params: SaveSphereGuestParams, response: { 200: SaveSphereGuestSessionsResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (services) => {
      guestView(services, request.params.guestId);
      return reply.code(200).send({ sessions: store.listSessions(request.params.guestId) });
    }));

  typed.post(`${HUB_SAVESPHERE_GUESTS_PATH}/:guestId/sessions/revoke`, { preHandler, schema: { params: SaveSphereGuestParams, response: { 200: SaveSphereGuestSessionsRevokeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (services) => {
      guestView(services, request.params.guestId);
      return reply.code(200).send({ closedSessions: store.revokeAllSessions(request.params.guestId, by(request)) });
    }));

  typed.delete(`${HUB_SAVESPHERE_GUESTS_PATH}/:guestId/sessions/:sessionId`, { preHandler, schema: { params: SaveSphereGuestSessionParams, response: { 200: SaveSphereGuestSessionsRevokeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, () => {
      const { guestId, sessionId } = request.params;
      if (!store.revokeSession(guestId, sessionId, { kind: 'owner', id: ownerOf(request).ownerId, ip: request.ip })) throw new SaveSphereError('not-found', 'That session does not exist.');
      return reply.code(200).send({ closedSessions: 1 });
    }));
}
