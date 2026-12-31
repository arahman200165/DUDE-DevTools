import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '@dude-devtools/sqlite-store';
import { SAVESPHERE_REPLICA_CATEGORY } from '@dude-devtools/contracts/hub';
import type { OwnerContext } from '../../auth/owner-auth.js';
import { deviceConsents } from '../../collab/collab-consent.js';
import { DEVICE_TOKEN_PREFIX } from '../../devices/device-tokens.js';
import { audit } from '../../security/audit.js';
import { classifyCredential } from '../../security/request-guard.js';
import { saveSphereFail } from './savesphere-route-support.js';

type Preparer = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

/** Who is calling a route that takes the owner session OR a device (the capture routes and the upload routes, Milestone 895, PD-184). */
export interface SaveSphereCaller {
  kind: 'owner' | 'device';
  /** The owner id, or the device id: the principal id of an upload and the actor id of a change. */
  id: string;
}

export const callerOf = (request: FastifyRequest): SaveSphereCaller =>
  request.device !== undefined ? { kind: 'device', id: request.device.deviceId } : { kind: 'owner', id: (request.owner as OwnerContext).ownerId };

/** `savesphere.capture-refused` for a device without the category: at most once per device and surface per hour (memory, bounded), like `savesphere.replica-refused`. */
export const SAVESPHERE_CALLER_REFUSED_AUDIT_INTERVAL_MS = 3600_000;
const AUDIT_MEMORY_MAX = 1024;

export interface SaveSphereCallerOptions {
  /** `dude-devtools.db`: the device's own state report (category consent) and the audit log. */
  db: Db;
  now: () => number;
  requireOwner: Preparer;
  /** The device-token resolver with its per-device rate-limit bucket. */
  requireDevice: Preparer;
}

/**
 * The preHandler of a route that serves the OWNER session (cookie plus CSRF, or an owner bearer) or a DEVICE TOKEN (`ddt_`) on the same path. The credential decides which resolver
 * runs: a `ddt_` bearer goes to `requireDevice` and then to the SaveSphere gate (the device's own last state report must carry `categories.savesphere: true`, else 403
 * `category-disabled`, re-read on every request); everything else goes to `requireOwner`, whose refusals are unchanged (an anonymous request 401, an ingest token or a vault token
 * not accepted). A device credential alone never grants more than this route family: nothing else accepts it as an owner.
 */
export function createRequireSaveSphereCaller(options: SaveSphereCallerOptions, surface: 'capture' | 'upload' | 'notify'): Preparer {
  const { db, now } = options;
  const refusedAt = new Map<string, number>();

  function noteRefusal(request: FastifyRequest): void {
    const deviceId = request.device!.deviceId;
    const key = `${deviceId}:${surface}`;
    const at = now();
    const last = refusedAt.get(key);
    if (last !== undefined && at - last < SAVESPHERE_CALLER_REFUSED_AUDIT_INTERVAL_MS) return;
    refusedAt.delete(key);
    if (refusedAt.size >= AUDIT_MEMORY_MAX) {
      const oldest = refusedAt.keys().next().value;
      if (oldest !== undefined) refusedAt.delete(oldest);
    }
    refusedAt.set(key, at);
    audit(db, { event: 'savesphere.capture-refused', outcome: 'denied', actorKind: 'device', actorId: deviceId, ip: request.ip || 'unknown', detail: { reason: 'category-disabled', surface }, now: at });
  }

  return async function requireSaveSphereCaller(request, reply) {
    const credential = classifyCredential(request);
    if (!credential.conflict && credential.kind === 'bearer' && credential.bearerToken?.startsWith(DEVICE_TOKEN_PREFIX) === true) {
      const denied = await options.requireDevice(request, reply);
      if (denied !== undefined) return denied;
      if (!deviceConsents(db, request.device!.deviceId, SAVESPHERE_REPLICA_CATEGORY, { requireFirstSync: false })) {
        noteRefusal(request);
        return saveSphereFail(reply.header('Cache-Control', 'no-store'), 403, 'forbidden', 'This device has not turned on the SaveSphere sync category.', 'category-disabled');
      }
      return undefined;
    }
    return options.requireOwner(request, reply);
  };
}
