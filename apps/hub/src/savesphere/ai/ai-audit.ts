import type { AiAuditEvent, AiAuditPayload, AuditPort } from '@dude-devtools/savesphere-ai';
import type { HubAuditEvent } from '@dude-devtools/contracts/hub';
import { auditEvent, commit, SYSTEM_ACTOR } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';

/**
 * The closed AI audit details: ids, counts and closed names only (PD-263). Never a key, a base URL, a prompt, a title or an answer. The Hub's audit writer refuses a detail key that looks like a credential (`token`, `key`,
 * `code`...), so token counts are `unitsIn` and `unitsOut` and a closed error code is `reason`.
 */
export type AiAuditDetail = Record<string, string | number | boolean>;

/**
 * Where the AI layer writes its audit rows. `emit` appends one `savesphere.*` row (and drains); `atomic` runs a settings change and its rows in ONE transaction, so a change and its audit trail commit together.
 * A spec supplies an in-memory one; `createContextAudit` is the production one over the notes context (the `audit_outbox` and its drain into the Hub audit log).
 */
export interface AiAudit {
  emit(event: HubAuditEvent, detail: AiAuditDetail, actor: SaveSphereActor, outcome?: 'success' | 'failure' | 'denied'): void;
  atomic<T>(work: () => T): T;
}

export function createContextAudit(ctx: SaveSphereContext): AiAudit {
  return {
    emit: (event, detail, actor, outcome = 'success') => {
      commit(ctx, () => auditEvent(ctx, { event, actor, at: ctx.now(), dedupeKey: `${event}:${ctx.newId()}`, detail, ...(outcome === 'success' ? {} : { outcome }) }));
    },
    atomic: (work) => commit(ctx, work),
  };
}

const EVENT_OF: Readonly<Record<AiAuditEvent, HubAuditEvent>> = {
  'ai-call': 'savesphere.ai-call',
  'ai-spend-cap-exceeded': 'savesphere.ai-spend-cap-exceeded',
  'ai-provider-failed': 'savesphere.ai-provider-failed',
};
const OUTCOME_OF: Readonly<Record<AiAuditEvent, 'success' | 'failure' | 'denied'>> = { 'ai-call': 'success', 'ai-spend-cap-exceeded': 'denied', 'ai-provider-failed': 'failure' };

/** The broker's `AuditPort` over an `AiAudit`: the call's task, provider id, model, egress class, counts and closed error code, by the system actor. */
export function createAiAuditPort(audit: AiAudit): AuditPort {
  return {
    emit(event: AiAuditEvent, payload: AiAuditPayload) {
      const detail: AiAuditDetail = {
        task: payload.task, providerId: payload.providerId, model: payload.model, egress: payload.egress, items: payload.itemCount,
        unitsIn: payload.inputTokens, unitsOut: payload.outputTokens, costMicroUsd: payload.costMicroUsd,
        ...(payload.code === undefined ? {} : { reason: payload.code }),
      };
      audit.emit(EVENT_OF[event], detail, SYSTEM_ACTOR, OUTCOME_OF[event]);
    },
  };
}
