import { ipcMain, type BrowserWindow } from 'electron';
import { parseHubPublicUrl } from '@dude-devtools/contracts';
import { SAVESPHERE_ID_PATTERN, SAVESPHERE_PURGE_MAX_ITEMS, COLLAB_DOCUMENT_TITLE_MAX, COLLAB_ROOM_NAME_MAX, HUB_NOTIFICATION_MARK_MAX, isCollabHistoryDocKey, isPublicCaDomain, isCollabSnapshotId, isOwnerViewTopic, parseNotificationEvent } from '@dude-devtools/contracts/hub';
import type { AgentHubOwnerStatus, AgentHubStatus, AgentMethod, AgentMethodMap } from '@dude-devtools/contracts';
import type { DesktopHubEnrollment, DesktopHubOwnerStatus, DesktopHubProbe, DesktopHubResult, DesktopHubStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { isUuidShaped, validateDisplayName } from '@dude-devtools/persistence';
import { DeviceStoreError } from './agent-host';
import type { DeviceStoreHost } from './agent-host';
import { getDeviceStoreHost } from './store-client';
import { registerLocalHubHandlers } from './local-hub';
import { registerProvisionHandlers } from './hub-provision';
import type { ProvisionDeps } from './hub-provision';
import { registerHubWebHandlers } from './hub-web-bridge';
import type { HubWebDeps } from './hub-web-bridge';
import type { LocalHubDeps } from './local-hub';
import { requestUserConsent } from './user-consent';
import type { UserConsent } from './user-consent';

/**
 * Hub administration for the renderer: `dude:hub:<method>` (one per `DesktopHubBridge` method) and the
 * `dude:hub:statusChanged` push. Main is the trust boundary: each handler checks the sender is this window's
 * own `webContents`, strictly validates the payload (exact arity, shapes, bounded lengths) and only then calls
 * the Device Agent. Results are mapped to the renderer-facing shapes and deep-scrubbed of credential-like keys,
 * and failures become `{ ok: false, error: { code, message } }`: never a stack trace. Passwords are only ever
 * forwarded to the agent; nothing here logs a payload.
 */

const FORBIDDEN = 'forbidden';
const isPairingString = (value: string): boolean => value.startsWith('dude-pair:v1:') || value.startsWith('dude-pair:v2:');
const BASE64URL = /^[A-Za-z0-9_-]{1,128}$/;
const SESSION_ID = /^[0-9a-f]{16}$/;
const SAVESPHERE_ID = new RegExp(SAVESPHERE_ID_PATTERN);
const HOST = /^[A-Za-z0-9.:_\-[\]]{1,255}$/;

type Fail = { readonly ok: false; readonly code: string; readonly message: string };
type Parsed<P> = { readonly ok: true; readonly params: P } | Fail;
const bad = (message = 'Invalid request.'): Fail => ({ ok: false, code: 'bad-request', message });

const fail = (code: string, message: string): DesktopHubResult<never> => ({ ok: false, error: { code, message } });

const isString = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.length >= min && v.length <= max;
const isPort = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 65535;
const NOTIFICATION_ID_MAX = 64;
const isNotificationId = (v: unknown): v is string => isString(v, 1, NOTIFICATION_ID_MAX);
/** A Hub room or kept-document id. */
const isCollabId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);

/** Keys that must never cross to the renderer, whatever the agent returns. `confirmToken` is deliberately not here: it is the single-use preview/confirm handle the UI must hold. */
const SCRUBBED_KEYS = new Set(['accesstoken', 'refreshtoken', 'sessiontoken', 'token', 'privatekey', 'wrapped', 'wrappedkey', 'password', 'secret']);
const MAX_SCRUB_DEPTH = 16;

export function scrubCredentials<T>(value: T, depth = 0): T {
  if (depth > MAX_SCRUB_DEPTH || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => scrubCredentials(item, depth + 1)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SCRUBBED_KEYS.has(key.toLowerCase())) continue;
    out[key] = scrubCredentials(item, depth + 1);
  }
  return out as T;
}

export function toDesktopStatus(status: AgentHubStatus): DesktopHubStatus {
  const enrollment = status.enrollment;
  return {
    enrollmentState: enrollment ? enrollment.state : 'standalone',
    hubUrl: enrollment?.hubUrl ?? null,
    environmentId: enrollment?.environmentId ?? null,
    hubInstanceId: enrollment?.hubInstanceId ?? null,
    hubVersion: status.hubVersion,
    recoveryTrusted: enrollment ? status.recoveryTrusted : null,
    reachable: enrollment ? (status.state === 'online' ? true : status.state === 'offline' ? false : null) : null,
    ...(enrollment && status.state !== 'standalone' && status.state !== 'revoked' ? { connection: status.state } : {}),
    ...(status.authority ? { authority: status.authority } : {}),
    ...(enrollment ? { trustMode: enrollment.trustMode ?? 'pinned', trustDomain: enrollment.trustDomain ?? null } : {}),
    ...(status.trustOffer ? { trustOffer: status.trustOffer } : {}),
    lastError: status.lastError,
    lastContactAt: status.lastContactAt,
  };
}

const toOwner = (status: AgentHubOwnerStatus): DesktopHubOwnerStatus => ({ signedIn: status.signedIn, ownerDisplayName: status.displayName, expiresAt: status.expiresAt });

interface Definition<M extends AgentMethod, P, R> {
  readonly channel: string;
  readonly method: M;
  readonly parse: (args: readonly unknown[]) => Parsed<AgentMethodMap[M]['params']> & { readonly ctx?: P };
  readonly map?: (result: AgentMethodMap[M]['result'], ctx: P | undefined, host: DeviceStoreHost) => R | Promise<R>;
}

const none = (args: readonly unknown[]): Parsed<Record<string, never>> => (args.length === 0 ? { ok: true, params: {} } : bad());
const uuidArg = (v: unknown): v is string => isUuidShaped(v);
const tokenArg = (v: unknown): v is string => typeof v === 'string' && BASE64URL.test(v);
/** The items of a purge: 1 to 500 distinct Hub ids (`SAVESPHERE_PURGE_MAX_ITEMS`). */
const purgeIdsArg = (v: unknown): v is readonly string[] =>
  Array.isArray(v) && v.length >= 1 && v.length <= SAVESPHERE_PURGE_MAX_ITEMS && v.every((id) => typeof id === 'string' && SAVESPHERE_ID.test(id)) && new Set(v).size === v.length;

export const RECOVERY_CONSENT_MESSAGE = "Confirm it's you to reset the DUDE-DevTools Hub owner password";

/** The window handle as a decimal string: the little-endian pointer-size integer Electron returns. */
export function nativeHandleString(handle: Buffer): string {
  return handle.length >= 8 ? handle.readBigUInt64LE(0).toString() : handle.readUInt32LE(0).toString();
}

export function registerHubHandlers(
  window: BrowserWindow, host: () => DeviceStoreHost | null = getDeviceStoreHost, consent: UserConsent = requestUserConsent, localHub: Partial<LocalHubDeps> = {}, hubWeb: Partial<HubWebDeps> = {}, provision: Partial<ProvisionDeps> = {},
): void {
  const own = (sender: unknown): boolean => sender === window.webContents;

  const define = <M extends AgentMethod, P = undefined, R = AgentMethodMap[M]['result']>(def: Definition<M, P, R>): void => {
    ipcMain.handle(def.channel, async (event, ...args: unknown[]): Promise<DesktopHubResult<R>> => {
      if (!own(event.sender)) return fail(FORBIDDEN, 'forbidden');
      const parsed = def.parse(args);
      if (!parsed.ok) return fail(parsed.code, parsed.message);
      const h = host();
      if (!h) return fail('unavailable', 'The device agent is not running.');
      try {
        const raw = await h.call(def.method, parsed.params);
        const mapped = def.map ? await def.map(raw, (parsed as { ctx?: P }).ctx, h) : (raw as unknown as R);
        return { ok: true, result: scrubCredentials(mapped) };
      } catch (error) {
        if (error instanceof DeviceStoreError) return fail(error.code, error.message);
        return fail('internal', 'The Hub request failed.');
      }
    });
  };

  define({
    channel: 'dude:hub:status', method: 'hub.status', parse: none,
    map: (status): DesktopHubStatus => toDesktopStatus(status),
  });

  define({
    channel: 'dude:hub:probeLocal', method: 'hub.probeLocal',
    parse: (args) => {
      if (args.length > 1) return bad();
      const [port] = args;
      if (port === undefined) return { ok: true, params: {}, ctx: null as number | null };
      return isPort(port) ? { ok: true, params: { port }, ctx: port as number | null } : bad('Invalid port.');
    },
    map: (probe, port): DesktopHubProbe => ({
      found: probe.found, port: probe.found ? (port ?? null) : null, hubInstanceId: probe.hubInstanceId, hubVersion: probe.hubVersion, bootstrapped: probe.bootstrapped,
    }),
  });

  // Device-side reachability probe. The URL rules are re-validated here (the agent validates again) so main never forwards a malformed target.
  define({
    channel: 'dude:hub:reachabilityEcho', method: 'hub.reachabilityEcho',
    parse: (args) => {
      if (args.length !== 1 || typeof args[0] !== 'string') return bad();
      const parsed = parseHubPublicUrl(args[0]);
      return parsed.ok ? { ok: true, params: { publicUrl: parsed.origin } } : bad(parsed.error);
    },
  });

  const enrollmentSummary = async (status: AgentHubStatus, _ctx: unknown, h: DeviceStoreHost): Promise<DesktopHubEnrollment> => {
    const enrollment = status.enrollment;
    if (!enrollment) throw new DeviceStoreError('internal', 'Enrollment did not complete.');
    let deviceId = '';
    try { deviceId = (await h.call('store.hydrate', {})).device?.deviceId ?? ''; } catch { /* the id is informational */ }
    return { deviceId, environmentId: enrollment.environmentId, hubInstanceId: enrollment.hubInstanceId, hubUrl: enrollment.hubUrl };
  };

  define({
    channel: 'dude:hub:enroll', method: 'hub.enroll',
    parse: (args) => {
      if (args.length !== 1) return bad();
      const [pairing] = args;
      if (!isString(pairing, 1, 512) || !isPairingString(pairing)) return bad('That is not a DUDE-DevTools pairing string.');
      return { ok: true, params: { pairingString: pairing } };
    },
    map: enrollmentSummary,
  });

  // Reconnect (PD-073): a re-pairing of an already enrolled device, so the acknowledgement travels with the request and is
  // re-checked here and again in the agent. Exactly one plain object `{ pairingString, acknowledged: true }` plus, only when the pairing
  // string moves the device between trust modes or public domains (Milestone 838), `trustChange: { mode, domain }`; nothing else.
  define({
    channel: 'dude:hub:reconnect', method: 'hub.reconnect',
    parse: (args) => {
      if (args.length !== 1) return bad();
      const [request] = args;
      if (typeof request !== 'object' || request === null || Array.isArray(request)) return bad();
      const keys = Object.keys(request);
      const { pairingString, acknowledged, trustChange } = request as { pairingString?: unknown; acknowledged?: unknown; trustChange?: unknown };
      const hasTrustChange = keys.includes('trustChange');
      if (keys.length !== (hasTrustChange ? 3 : 2) || !keys.includes('pairingString') || !keys.includes('acknowledged')) return bad();
      if (acknowledged !== true) return bad('Confirm that you want to reconnect this device.');
      if (!isString(pairingString, 1, 512) || !isPairingString(pairingString)) return bad('That is not a DUDE-DevTools pairing string.');
      if (!hasTrustChange) return { ok: true, params: { pairingString, acknowledged: true } };
      const change = trustChange as { mode?: unknown; domain?: unknown } | null;
      const validChange = typeof change === 'object' && change !== null && !Array.isArray(change) && Object.keys(change).length === 2
        && ((change.mode === 'pinned' && change.domain === null) || (change.mode === 'public-ca' && typeof change.domain === 'string' && isPublicCaDomain(change.domain)));
      if (!validChange) return bad('The trust change confirmation is malformed.');
      return { ok: true, params: { pairingString, acknowledged: true, trustChange: { mode: change.mode as 'pinned' | 'public-ca', domain: change.domain as string | null } } };
    },
    map: enrollmentSummary,
  });

  define({
    channel: 'dude:hub:unenroll', method: 'hub.unenroll',
    parse: (args) => {
      if (args.length > 1) return bad();
      const [force] = args;
      if (force === undefined) return { ok: true, params: {} };
      return typeof force === 'boolean' ? { ok: true, params: { force } } : bad();
    },
    map: (result) => ({ unenrolled: true, hubNotified: !result.hubStillListsDevice }),
  });

  define({ channel: 'dude:hub:owner:status', method: 'hub.owner.status', parse: none, map: toOwner });

  define({
    channel: 'dude:hub:owner:signIn', method: 'hub.owner.signIn',
    parse: (args) => (args.length === 1 && isString(args[0], 1, 1024) ? { ok: true, params: { password: args[0] } } : bad()),
    map: toOwner,
  });

  define({ channel: 'dude:hub:owner:signOut', method: 'hub.owner.signOut', parse: none });
  define({ channel: 'dude:hub:owner:listDevices', method: 'hub.owner.listDevices', parse: none });
  define({ channel: 'dude:hub:owner:syncSummary', method: 'hub.owner.syncSummary', parse: none });
  define({ channel: 'dude:hub:owner:presence', method: 'hub.owner.presence', parse: none });
  define({ channel: 'dude:hub:owner:diagnostics', method: 'hub.owner.diagnostics', parse: none });
  define({ channel: 'dude:hub:owner:jobs', method: 'hub.owner.jobs', parse: none });

  // The desktop purge of trashed SaveSphere items (32-SS5, Milestone 1044, PD-261): Hub item ids only, a preview token, no path and no flag the renderer could use to widen it.
  define({ channel: 'dude:hub:owner:saveSphereTrashSummary', method: 'hub.owner.saveSphereTrashSummary', parse: none });
  define({
    channel: 'dude:hub:owner:saveSpherePurgePreview', method: 'hub.owner.saveSpherePurgePreview',
    parse: (args) => {
      if (args.length === 0) return { ok: true, params: {} };
      return args.length === 1 && purgeIdsArg(args[0]) ? { ok: true, params: { itemIds: [...args[0]] } } : bad();
    },
  });
  define({
    channel: 'dude:hub:owner:saveSpherePurge', method: 'hub.owner.saveSpherePurge',
    parse: (args) => {
      if (args.length < 1 || args.length > 2 || !isString(args[0], 1, 256) || !tokenArg(args[0])) return bad();
      if (args.length === 1) return { ok: true, params: { confirmToken: args[0] } };
      return purgeIdsArg(args[1]) ? { ok: true, params: { confirmToken: args[0], itemIds: [...args[1]] } } : bad();
    },
  });

  // Notifications (PD-109/PD-110): the agent picks the credential (owner session here, else this device's grant); main only validates the shapes.
  define({ channel: 'dude:hub:notifications:list', method: 'notifications.list', parse: none });
  define({
    channel: 'dude:hub:notifications:markRead', method: 'notifications.markRead',
    parse: (args) => {
      if (args.length !== 1 || typeof args[0] !== 'object' || args[0] === null || Array.isArray(args[0])) return bad();
      const target = args[0] as { ids?: unknown; all?: unknown };
      const keys = Object.keys(target);
      if (keys.length === 1 && keys[0] === 'all') return target.all === true ? { ok: true, params: { all: true } } : bad();
      if (keys.length !== 1 || keys[0] !== 'ids' || !Array.isArray(target.ids)) return bad();
      const ids = target.ids;
      if (ids.length < 1 || ids.length > HUB_NOTIFICATION_MARK_MAX || !ids.every(isNotificationId) || new Set(ids).size !== ids.length) return bad('Invalid notification ids.');
      return { ok: true, params: { ids: [...ids] as string[] } };
    },
  });
  define({
    channel: 'dude:hub:notifications:dismiss', method: 'notifications.dismiss',
    parse: (args) => (args.length === 1 && isNotificationId(args[0]) ? { ok: true, params: { id: args[0] } } : bad()),
  });
  define({ channel: 'dude:hub:agentDiagnostics', method: 'hub.diagnostics', parse: none });

  // Markdown Hub rooms and kept documents (PD-104): the agent always uses this device's token; main validates names, titles and ids.
  define({ channel: 'dude:hub:collab:rooms:list', method: 'collab.rooms.list', parse: none });
  define({
    channel: 'dude:hub:collab:rooms:create', method: 'collab.rooms.create',
    parse: (args) => (args.length === 1 && isString(args[0], 1, COLLAB_ROOM_NAME_MAX) && args[0].trim().length > 0 ? { ok: true, params: { name: args[0] } } : bad()),
  });
  define({
    channel: 'dude:hub:collab:rooms:keep', method: 'collab.rooms.keep',
    parse: (args) => (args.length === 2 && isCollabId(args[0]) && isString(args[1], 1, COLLAB_DOCUMENT_TITLE_MAX) && args[1].trim().length > 0
      ? { ok: true, params: { roomId: args[0], title: args[1] } } : bad()),
  });
  define({ channel: 'dude:hub:collab:documents:list', method: 'collab.documents.list', parse: none });
  define({
    channel: 'dude:hub:collab:documents:delete', method: 'collab.documents.delete',
    parse: (args) => (args.length === 1 && isCollabId(args[0]) ? { ok: true, params: { id: args[0] } } : bad()),
  });
  // Document history (PD-105): the agent uses this device's token; main validates the persisted document key (never a room) and the snapshot id.
  define({
    channel: 'dude:hub:collab:history:list', method: 'collab.history.list',
    parse: (args) => (args.length === 1 && isCollabHistoryDocKey(args[0]) ? { ok: true, params: { doc: args[0] } } : bad()),
  });
  define({
    channel: 'dude:hub:collab:history:get', method: 'collab.history.get',
    parse: (args) => (args.length === 1 && isCollabSnapshotId(args[0]) ? { ok: true, params: { snapshotId: args[0] } } : bad()),
  });
  define({
    channel: 'dude:hub:collab:history:restore', method: 'collab.history.restore',
    parse: (args) => (args.length === 1 && isCollabSnapshotId(args[0]) ? { ok: true, params: { snapshotId: args[0] } } : bad()),
  });

  define({
    channel: 'dude:hub:owner:createPairingCode', method: 'hub.owner.createPairingCode',
    parse: (args) => {
      if (args.length > 2) return bad();
      const [hostName, options] = args;
      if (hostName !== undefined && !(typeof hostName === 'string' && HOST.test(hostName))) return bad('Invalid host.');
      const params: { host?: string; reattachDeviceId?: string } = hostName === undefined ? {} : { host: hostName };
      if (options !== undefined) {
        // Exactly `{ reattachDeviceId: <uuid> }` (PD-072): a re-attach code is bound to one restored device row.
        if (typeof options !== 'object' || options === null || Array.isArray(options)) return bad();
        const keys = Object.keys(options);
        const { reattachDeviceId } = options as { reattachDeviceId?: unknown };
        if (keys.length !== 1 || keys[0] !== 'reattachDeviceId' || !uuidArg(reattachDeviceId)) return bad('Invalid device.');
        params.reattachDeviceId = reattachDeviceId;
      }
      return { ok: true, params };
    },
  });

  define({ channel: 'dude:hub:owner:backupStatus', method: 'hub.owner.backupStatus', parse: none });
  define({ channel: 'dude:hub:owner:provisioningStatus', method: 'hub.owner.provisioningStatus', parse: none });

  define({
    channel: 'dude:hub:owner:renameDevice', method: 'hub.owner.renameDevice',
    parse: (args) => {
      if (args.length !== 2 || !uuidArg(args[0])) return bad();
      const name = validateDisplayName(args[1]);
      return name.ok ? { ok: true, params: { deviceId: args[0], displayName: name.value } } : bad(name.error);
    },
  });

  define({
    channel: 'dude:hub:owner:revokeDevicePreview', method: 'hub.owner.revokeDevicePreview',
    parse: (args) => (args.length === 1 && uuidArg(args[0]) ? { ok: true, params: { deviceId: args[0] } } : bad()),
  });

  define({
    channel: 'dude:hub:owner:revokeDevice', method: 'hub.owner.revokeDevice',
    parse: (args) => (args.length === 2 && uuidArg(args[0]) && tokenArg(args[1]) ? { ok: true, params: { deviceId: args[0], confirmToken: args[1] } } : bad()),
  });

  define({
    channel: 'dude:hub:owner:setRecoveryTrust', method: 'hub.owner.setRecoveryTrust',
    parse: (args) => (args.length === 3 && uuidArg(args[0]) && isString(args[1], 1, 1024) && typeof args[2] === 'boolean'
      ? { ok: true, params: { deviceId: args[0], password: args[1], trusted: args[2] } } : bad()),
  });

  define({
    channel: 'dude:hub:owner:setNotificationsAccess', method: 'hub.owner.setNotificationsAccess',
    parse: (args) => (args.length === 2 && uuidArg(args[0]) && typeof args[1] === 'boolean' ? { ok: true, params: { deviceId: args[0], enabled: args[1] } } : bad()),
  });

  define({ channel: 'dude:hub:owner:listSessions', method: 'hub.owner.listSessions', parse: none });

  define({
    channel: 'dude:hub:owner:revokeSession', method: 'hub.owner.revokeSession',
    parse: (args) => (args.length === 1 && typeof args[0] === 'string' && SESSION_ID.test(args[0]) ? { ok: true, params: { sessionId: args[0] } } : bad()),
  });

  define({ channel: 'dude:hub:owner:revokeAllPreview', method: 'hub.owner.revokeAllPreview', parse: none });

  define({
    channel: 'dude:hub:owner:revokeAll', method: 'hub.owner.revokeAll',
    parse: (args) => (args.length === 1 && tokenArg(args[0]) ? { ok: true, params: { confirmToken: args[0] } } : bad()),
  });

  define({
    channel: 'dude:hub:owner:listAudit', method: 'hub.owner.listAudit',
    parse: (args) => {
      if (args.length > 1) return bad();
      const [before] = args;
      if (before === undefined) return { ok: true, params: {} };
      return typeof before === 'number' && Number.isSafeInteger(before) && before >= 0 ? { ok: true, params: { beforeSeq: before } } : bad();
    },
  });

  define({ channel: 'dude:hub:owner:listSecurityAlerts', method: 'hub.owner.listSecurityAlerts', parse: none });

  define({
    channel: 'dude:hub:owner:markSecurityAlertsSeen', method: 'hub.owner.markSecurityAlertsSeen',
    parse: (args) => (args.length === 1 && typeof args[0] === 'number' && Number.isSafeInteger(args[0]) && args[0] >= 0 ? { ok: true, params: { upToSeq: args[0] } } : bad()),
  });

  define({ channel: 'dude:hub:owner:recoveryCodesPreview', method: 'hub.owner.recoveryCodesPreview', parse: none });

  define({
    channel: 'dude:hub:owner:regenerateRecoveryCodes', method: 'hub.owner.regenerateRecoveryCodes',
    parse: (args) => (args.length === 1 && tokenArg(args[0]) ? { ok: true, params: { confirmToken: args[0] } } : bad()),
  });

  define({
    channel: 'dude:hub:owner:changePassword', method: 'hub.owner.changePassword',
    parse: (args) => (args.length === 2 && isString(args[0], 1, 1024) && isString(args[1], 1, 1024)
      ? { ok: true, params: { currentPassword: args[0], newPassword: args[1] } } : bad()),
  });

  // Device-assisted owner recovery (PD-029): validate, then the user-presence gate (Hello/CredUI, a client-side UI gate the
  // Hub cannot verify), and only a verified person reaches the agent. One prompt at a time.
  let recovering = false;
  ipcMain.handle('dude:hub:recoverOwner', async (event, ...args: unknown[]): Promise<DesktopHubResult<{ readonly ok: true }>> => {
    if (!own(event.sender)) return fail(FORBIDDEN, 'forbidden');
    if (args.length !== 1 || !isString(args[0], 12, 1024)) return fail('bad-request', 'Invalid request.');
    const newPassword = args[0];
    const h = host();
    if (!h) return fail('unavailable', 'The device agent is not running.');
    if (window.isDestroyed()) return fail('unavailable', 'The window is not available.');
    if (recovering) return fail('busy', 'A confirmation is already in progress.');
    recovering = true;
    try {
      let outcome: Awaited<ReturnType<UserConsent>>;
      try {
        outcome = await consent(nativeHandleString(window.getNativeWindowHandle()), RECOVERY_CONSENT_MESSAGE);
      } catch {
        return fail('not-verified', 'Windows could not confirm it was you.');
      }
      if (outcome.status === 'unavailable') return fail('unavailable', 'Confirming your identity is not available on this device.');
      if (outcome.status !== 'verified') return fail('not-verified', `Windows did not confirm it was you (${outcome.reason}).`);
      try {
        await h.call('hub.recoverOwner', { newPassword });
        return { ok: true, result: { ok: true } };
      } catch (error) {
        if (error instanceof DeviceStoreError) return fail(error.code, error.message);
        return fail('internal', 'The Hub request failed.');
      }
    } finally {
      recovering = false;
    }
  });

  registerHubWebHandlers(window, host, hubWeb);
  registerLocalHubHandlers(window, host, localHub, { toStatus: toDesktopStatus, scrub: scrubCredentials });
  registerProvisionHandlers(window, host, { ...localHub, ...provision }, scrubCredentials);

  // Status pushes: the agent reports every Hub connection change; the renderer gets the same shape `status()` returns.
  host()?.onEvent?.((frame) => {
    if (frame.event === 'hub.viewChanged') {
      // Owner admin view changed (PD-113): only a topic from the closed list, never content, goes to this window.
      if (!isOwnerViewTopic(frame.topic) || window.isDestroyed() || window.webContents.isDestroyed()) return;
      window.webContents.send('dude:hub:viewChanged', frame.topic);
      return;
    }
    if (frame.event === 'hub.notification') {
      // A notification this desktop may read (PD-110): id, kind, severity and title only; a malformed payload is dropped.
      const notification = parseNotificationEvent(frame.notification);
      if (notification === null || window.isDestroyed() || window.webContents.isDestroyed()) return;
      window.webContents.send('dude:hub:notification', notification);
      return;
    }
    if (frame.event !== 'hub.status') return;
    if (window.isDestroyed() || window.webContents.isDestroyed()) return;
    window.webContents.send('dude:hub:statusChanged', scrubCredentials(toDesktopStatus(frame.status)));
  });
}
