import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  HUB_SAVESPHERE_CARDS_MAKE_CONFIRM_PATH, HUB_SAVESPHERE_CARDS_MAKE_PREVIEW_PATH, HUB_SAVESPHERE_CARDS_PATH, HUB_SAVESPHERE_CARDS_RESET_CONFIRM_PATH, HUB_SAVESPHERE_CARDS_RESET_PREVIEW_PATH,
  HUB_SAVESPHERE_CARDS_RESET_UNDO_PATH, HUB_SAVESPHERE_CARDS_SETTINGS_PATH, HUB_SAVESPHERE_DECKS_PATH, SAVESPHERE_CARDS_MAKE_ACTION, SAVESPHERE_CARDS_MAKE_CONSEQUENCE_CLASS,
  SAVESPHERE_CARDS_PLAN_MAX, SAVESPHERE_CARDS_RESET_ACTION, SAVESPHERE_CARDS_RESET_CONSEQUENCE_CLASS, SAVESPHERE_CARDS_RESET_REVIEWS_MAX, SaveSphereCardParams, SaveSphereCardReviewRequest,
  SaveSphereCardReviewResponse, SaveSphereCardReviewUndoRequest, SaveSphereCardsMakeConfirmRequest, SaveSphereCardsMakePreview, SaveSphereCardsMakeRequest, SaveSphereCardsMakeResponse,
  SaveSphereCardsResetConfirmRequest, SaveSphereCardsResetPreview, SaveSphereCardsResetRequest, SaveSphereCardsResetResponse, SaveSphereCardsResetUndoRequest, SaveSphereCardsResetUndoResponse,
  SaveSphereDeckParams, SaveSphereDecksResponse, SaveSphereErrorEnvelope, SaveSphereQueueQuery, SaveSphereQueueResponse, SaveSphereSrsSettings, SaveSphereSrsSettingsUpdate,
} from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { SaveSphereError } from '../../savesphere/context.js';
import type { DocStore } from '../../savesphere/docs/doc-store.js';
import type { NotesServices } from '../../savesphere/index.js';
import { cardsServiceOf } from '../../savesphere/srs/index.js';
import type { CardsService, ResetTarget } from '../../savesphere/srs/index.js';
import { ConfirmationStore } from '../../security/confirmation-store.js';
import { SAVESPHERE_UNAVAILABLE_MESSAGE, failureOf, saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

export interface SaveSphereSrsRouteOptions {
  requireOwner: Preparer;
  /** The notes-core services, supplied by `run` once `savesphere.db` is open; without them (or without the document store) every route answers 409. */
  notes: () => NotesServices | undefined;
  /** The document store: a card's body is a note document, written when cards are made and read for the review queue. */
  docs: () => DocStore | undefined;
  /** The Hub's single-use confirmation store: the two previews issue a token over their plan's digest, the confirmations spend it. */
  confirmations: ConfirmationStore;
  now: () => number;
}

const ERRORS = { 400: SaveSphereErrorEnvelope, 401: SaveSphereErrorEnvelope, 403: SaveSphereErrorEnvelope, 404: SaveSphereErrorEnvelope, 409: SaveSphereErrorEnvelope } as const;

/**
 * The SaveSphere flashcard routes (32-SS5, Milestone 1018, PD-250; contract `@dude-devtools/contracts/hub` `savesphere-srs-routes.schema.ts`, which lists them): Make flashcards from a note, the decks, the daily queue, one
 * rating and its undo, Reset scheduling and the daily limits.
 *
 * Credential type: OWNER on every route (owner cookie plus CSRF in the browser, owner bearer on the desktop); a device token is 403, an ingest token or anything else 401, an anonymous request 401, and none of these
 * routes is in the gating allowlist. A replica schedules and rates on its own store and syncs the append-only review log through the change feed; it never calls them. The routes only translate: `cards-service.ts`
 * owns the rules and commits each change in one transaction with its feed rows and its closed `savesphere.*` audit row (ids and counts only: never a card text, a title or a deck name); a read audits nothing.
 *
 * Make flashcards and Reset scheduling follow the Destructive-Action Contract's two steps (consequence class `database-write`): the preview changes and audits nothing and answers a single-use, 60-second token bound to
 * the SESSION, the action and the digest of the exact plan; the confirmation re-plans, spends the token on EVERY attempt and applies only when the digest still matches. A missing, expired, used, foreign or
 * other-action token is 403 (`confirmation-required`); a plan that moved since the preview is 409 (`stale-plan`); nothing changes in either case. The reset's undo is a third, token-less route: it only re-appends
 * what the reset cancelled and refuses (409 `stale-plan`) when a card was reviewed since.
 */
export function registerSaveSphereSrsRoutes(app: FastifyInstance, options: SaveSphereSrsRouteOptions): void {
  const typed = app.withTypeProvider<TypeBoxTypeProvider>();
  const preHandler = options.requireOwner;
  const actorOf = (request: FastifyRequest): { kind: 'owner'; id: string } => ({ kind: 'owner', id: (request.owner as OwnerContext).ownerId });
  const sessionOf = (request: FastifyRequest): string => (request.owner as OwnerContext).sessionHash;

  const run = (reply: FastifyReply, work: (cards: CardsService) => FastifyReply): FastifyReply => {
    void reply.header('Cache-Control', 'no-store');
    const notes = options.notes();
    const docs = options.docs();
    if (notes === undefined || docs === undefined) return saveSphereFail(reply, 409, 'conflict', SAVESPHERE_UNAVAILABLE_MESSAGE, 'unavailable');
    try {
      return work(cardsServiceOf(notes, docs));
    } catch (error) {
      if (!(error instanceof SaveSphereError)) throw error;
      const failure = error.code === 'limit-exceeded' ? { status: 409, code: 'conflict' as const } : failureOf(error.code);
      return saveSphereFail(reply, failure.status, failure.code, error.message, error.code);
    }
  };

  const consume = (request: FastifyRequest, reply: FastifyReply, token: string, action: string, digest: string | undefined, moved: string): FastifyReply | undefined => {
    const verdict = options.confirmations.consumeDetailed({ token, action, digest: digest ?? 'none', bindingId: sessionOf(request), now: options.now() });
    if (verdict === 'invalid') return saveSphereFail(reply, 403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another action or session.', 'confirmation-required');
    if (verdict === 'digest-mismatch' || digest === undefined) return saveSphereFail(reply, 409, 'conflict', moved, 'stale-plan');
    return undefined;
  };

  const targetOf = (body: { deckId: string } | { itemId: string }): ResetTarget => ('deckId' in body ? { deckId: body.deckId } : { itemId: body.itemId });
  /** The digest of a plan that can be made at all; a target that cannot be planned any more (gone, trashed) never matches a token. */
  const tryPlan = <T extends { digest: string }>(plan: () => T): T | undefined => {
    try { return plan(); } catch (error) { if (!(error instanceof SaveSphereError)) throw error; return undefined; }
  };

  // ---- Settings (registered before the :itemId routes so `settings` is never read as an id) -----------------------------------------------------------

  typed.get(HUB_SAVESPHERE_CARDS_SETTINGS_PATH, { preHandler, schema: { response: { 200: SaveSphereSrsSettings, ...ERRORS } } },
    async (_request, reply) => run(reply, (cards) => reply.code(200).send(cards.settings())));

  typed.put(HUB_SAVESPHERE_CARDS_SETTINGS_PATH, { preHandler, schema: { body: SaveSphereSrsSettingsUpdate, response: { 200: SaveSphereSrsSettings, ...ERRORS } } },
    async (request, reply) => run(reply, (cards) => reply.code(200).send(cards.updateSettings(request.body, actorOf(request)))));

  // ---- Make flashcards (two steps) ------------------------------------------------------------------------------------------------------------------

  typed.post(HUB_SAVESPHERE_CARDS_MAKE_PREVIEW_PATH, { preHandler, schema: { body: SaveSphereCardsMakeRequest, response: { 200: SaveSphereCardsMakePreview, ...ERRORS } } },
    async (request, reply) => run(reply, (cards) => {
      const made = cards.planMake(request.body.noteId, request.body.deckId);
      const at = options.now();
      const confirmToken = options.confirmations.issue({ action: SAVESPHERE_CARDS_MAKE_ACTION, digest: made.digest, bindingId: sessionOf(request), now: at });
      return reply.code(200).send({
        confirmToken, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...SAVESPHERE_CARDS_MAKE_CONSEQUENCE_CLASS],
        summary: {
          action: SAVESPHERE_CARDS_MAKE_ACTION, noteId: made.noteId, deckId: made.deckId, deckIsNew: made.deckIsNew, items: made.items, cards: made.plan.cards.length,
          skipped: made.plan.skipped.slice(0, 500), limit: SAVESPHERE_CARDS_PLAN_MAX,
        },
        cards: made.plan.cards.map((card) => ({ cardKey: card.cardKey, kind: card.kind, ordinal: card.ordinal, front: card.front, back: card.back, blockId: card.source.blockId })),
      });
    }));

  typed.post(HUB_SAVESPHERE_CARDS_MAKE_CONFIRM_PATH, { preHandler, schema: { body: SaveSphereCardsMakeConfirmRequest, response: { 200: SaveSphereCardsMakeResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (cards) => {
      const { noteId, deckId, confirmToken } = request.body;
      // The token is spent on every attempt. A note or deck that cannot be planned any more never matches the digest.
      const plan = tryPlan(() => cards.planMake(noteId, deckId));
      const refused = consume(request, reply, confirmToken, SAVESPHERE_CARDS_MAKE_ACTION, plan?.digest, 'The note changed since the preview. Preview the cards again.');
      if (refused !== undefined) return refused;
      return reply.code(200).send(cards.applyMake(noteId, deckId, (plan as { digest: string }).digest, actorOf(request)));
    }));

  // ---- Decks and the queue --------------------------------------------------------------------------------------------------------------------------

  typed.get(HUB_SAVESPHERE_DECKS_PATH, { preHandler, schema: { response: { 200: SaveSphereDecksResponse, ...ERRORS } } },
    async (_request, reply) => run(reply, (cards) => reply.code(200).send({ decks: cards.listDecks() })));

  typed.get(`${HUB_SAVESPHERE_DECKS_PATH}/:id/queue`, { preHandler, schema: { params: SaveSphereDeckParams, querystring: SaveSphereQueueQuery, response: { 200: SaveSphereQueueResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (cards) => {
      const limit = request.query.limit === undefined ? undefined : Number(request.query.limit);
      return reply.code(200).send(cards.queue(request.params.id, limit === undefined ? {} : { limit }));
    }));

  // ---- Rating and its undo --------------------------------------------------------------------------------------------------------------------------

  typed.post(`${HUB_SAVESPHERE_CARDS_PATH}/:itemId/:ordinal/review`, { preHandler, schema: { params: SaveSphereCardParams, body: SaveSphereCardReviewRequest, response: { 200: SaveSphereCardReviewResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (cards) => {
      const { id, rating, at, durationMs } = request.body;
      return reply.code(200).send(cards.rate(request.params.itemId, Number(request.params.ordinal), rating, { id, ...(at === undefined ? {} : { at }), ...(durationMs === undefined ? {} : { durationMs }) }, actorOf(request)));
    }));

  typed.post(`${HUB_SAVESPHERE_CARDS_PATH}/:itemId/:ordinal/review/undo`, { preHandler, schema: { params: SaveSphereCardParams, body: SaveSphereCardReviewUndoRequest, response: { 200: SaveSphereCardReviewResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (cards) => {
      const { id, at } = request.body;
      return reply.code(200).send(cards.undoLast(request.params.itemId, Number(request.params.ordinal), { id, ...(at === undefined ? {} : { at }) }, actorOf(request)));
    }));

  // ---- Reset scheduling (two steps) -----------------------------------------------------------------------------------------------------------------

  typed.post(HUB_SAVESPHERE_CARDS_RESET_PREVIEW_PATH, { preHandler, schema: { body: SaveSphereCardsResetRequest, response: { 200: SaveSphereCardsResetPreview, ...ERRORS } } },
    async (request, reply) => run(reply, (cards) => {
      const target = targetOf(request.body);
      const plan = cards.planReset(target);
      const at = options.now();
      const confirmToken = options.confirmations.issue({ action: SAVESPHERE_CARDS_RESET_ACTION, digest: plan.digest, bindingId: sessionOf(request), now: at });
      return reply.code(200).send({
        confirmToken, expiresAt: ConfirmationStore.expiresAt(at), consequenceClass: [...SAVESPHERE_CARDS_RESET_CONSEQUENCE_CLASS],
        summary: {
          action: SAVESPHERE_CARDS_RESET_ACTION, deckId: 'deckId' in target ? target.deckId : null, itemId: 'itemId' in target ? target.itemId : null, cards: plan.cards, reviews: plan.reviews,
          limit: SAVESPHERE_CARDS_RESET_REVIEWS_MAX,
        },
      });
    }));

  typed.post(HUB_SAVESPHERE_CARDS_RESET_CONFIRM_PATH, { preHandler, schema: { body: SaveSphereCardsResetConfirmRequest, response: { 200: SaveSphereCardsResetResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (cards) => {
      const target = targetOf(request.body);
      const plan = tryPlan(() => cards.planReset(target));
      const refused = consume(request, reply, request.body.confirmToken, SAVESPHERE_CARDS_RESET_ACTION, plan?.digest, 'The reviews changed since the preview. Preview the reset again.');
      if (refused !== undefined) return refused;
      return reply.code(200).send(cards.applyReset(target, (plan as { digest: string }).digest, actorOf(request)));
    }));

  typed.post(HUB_SAVESPHERE_CARDS_RESET_UNDO_PATH, { preHandler, schema: { body: SaveSphereCardsResetUndoRequest, response: { 200: SaveSphereCardsResetUndoResponse, ...ERRORS } } },
    async (request, reply) => run(reply, (cards) => reply.code(200).send(cards.undoReset(request.body.revisionId, actorOf(request)))));
}
