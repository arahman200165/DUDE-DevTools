import type { DesktopHubBridge, DesktopHubOwnerStatus, DesktopLocalHubInfo, DesktopProvisionProgress, DesktopProvisionStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { BackupStatusResponse, HubProvisioningResponse, CollabDocumentSummary, CollabRoom, DeviceInfo, HubDiagnosticsReport, HubJobStatus, HubNotification, ReachabilityEchoResponse, SessionInfo, SyncSummary } from '@dude-devtools/contracts/hub';
import { HUB_TUNNEL_PHRASE, hubTunnelDashboard, hubTunnelDashboardLines } from '@dude-devtools/contracts/hub';
import type { AgentDiagnostics } from '@dude-devtools/contracts';

export const FAKE_HUB_DEVICE_ID = '0190aaaa-0000-7000-8000-000000000001';
/** The one history snapshot the fake Hub holds (PD-105). */
export const FAKE_HUB_SNAPSHOT = {
  id: 'snap_1', doc: 'scratchpad:default', takenAt: '2026-10-24T01:00:00.000Z',
  payload: { snippets: [{ id: 's1', title: 'Old', body: 'old body', createdAt: '2026-10-24T00:00:00.000Z' }] },
} as const;
export const FAKE_HUB_PAIRING_STRING = 'dude-pair:v1:hub.local:47600:ABCD2345:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/** A synced Hub with one caught-up device, for specs. */
export const FAKE_SYNC_SUMMARY = (deviceId: string): SyncSummary => ({
  floor: 2, headRevision: 42, retentionDays: 90,
  counts: { settings: 3, favorites: 1, pipelines: 0, projects: 2, workspaces: 0, home: 1, usage: 0, 'workspace-layout': 0, scratchpad: 0 },
  devices: [{ deviceId, kind: 'desktop' as const, paused: false, cursor: 42, lag: 0, lastPushAt: '2026-01-01T00:00:00.000Z', lastPullAt: '2026-01-01T00:05:00.000Z', quarantined: 0, conflicts: 0, pending: 0 }],
});

/** Two background jobs as the Hub reports them (one finished and one never run), for specs. */
export const FAKE_HUB_JOBS: readonly HubJobStatus[] = [
  { id: 'backup-schedule', intervalMs: 3_600_000, running: false, lastStartedAt: '2026-10-24T01:00:00.000Z', lastFinishedAt: '2026-10-24T01:00:05.000Z', lastOutcome: 'success', lastSummary: 'Backup written.', nextDueAt: '2026-10-24T02:00:00.000Z' },
  { id: 'audit-prune', intervalMs: 0, running: false, lastStartedAt: null, lastFinishedAt: null, lastOutcome: null, lastSummary: null, nextDueAt: null },
];

/** A reachability echo the Hub could return: from a private address (nothing proven) or from a public one on a configured name (verified). */
export const FAKE_REACHABILITY_PRIVATE: ReachabilityEchoResponse = {
  observed: { scope: 'private', viaProxy: false }, host: 'hub.local:47600', hostMatchesConfiguredName: true, verified: false,
  reason: 'This request came from a private address, so it does not show the Hub is reachable from the Internet.', at: '2026-10-04T00:00:00.000Z',
};
export const FAKE_REACHABILITY_VERIFIED: ReachabilityEchoResponse = {
  observed: { scope: 'public', viaProxy: false }, host: 'hub.example.com', hostMatchesConfiguredName: true, verified: true,
  reason: 'The Hub saw this request arrive from a public Internet address through hub.example.com, so it is reachable from outside.', at: '2026-10-04T00:00:00.000Z',
};

/** A private-mode Hub report with a local-CA certificate, one passing and one failing check, for specs. */
/** A Hub with no backup taken yet and nothing scheduled. */
export const FAKE_BACKUP_STATUS: BackupStatusResponse = {
  authority: { epoch: 1, state: 'active' }, lastBackup: null, schedule: { configured: false }, defaultFolder: 'C:\\ProgramData\\DUDE-DevTools\\Hub\\backups', devicesNeedingRePair: 0,
};

export const FAKE_HUB_DIAGNOSTICS: HubDiagnosticsReport = {
  generatedAt: '2026-10-01T10:00:00.000Z', hubVersion: '0.0.44', protocolVersion: 2, schemaVersion: 7,
  service: { mode: 'service', uptimeSeconds: 3600 },
  exposure: { mode: 'private', bind: 'lan', bindAddress: '0.0.0.0', port: 47600, names: ['hub.local', '192.168.1.20'], canonicalOrigin: 'https://hub.local:47600', proxy: null },
  certificate: {
    source: 'local-ca', subject: 'CN=hub.local', sans: ['hub.local'], missingNames: ['192.168.1.20'], notBefore: '2026-09-01T00:00:00.000Z', notAfter: '2026-12-01T00:00:00.000Z', daysLeft: 59,
    spkiSha256: 'A'.repeat(43), nextSpkiSha256: 'B'.repeat(43), pendingAcks: 1, chainLength: 2,
    ca: { fingerprintSha256: 'C'.repeat(43), notAfter: '2036-09-01T00:00:00.000Z', permitted: { dns: ['hub.local'], ip: ['192.168.1.0/24'] } },
    renewal: { automatic: true, nextCheckAt: null }, hsts: false,
  },
  proxyPins: { active: null, next: null },
  firewall: { applicable: true, ruleName: 'DUDE-DevTools Hub', present: true, profile: 'private' },
  realtime: { available: true, connections: { owner: 1, device: 2 } },
  checks: [
    { id: 'tls-names', label: 'Certificate covers every name', status: 'fail', basis: 'verified', detail: '192.168.1.20 is not in the certificate.', fix: 'dude-devtools-hub tls reissue --name 192.168.1.20' },
    { id: 'firewall', label: 'Firewall rule present', status: 'pass', basis: 'verified', detail: 'Rule "DUDE-DevTools Hub" is enabled.' },
    { id: 'external', label: 'Reachable from outside', status: 'info', basis: 'not-checked', detail: 'Not verified yet. Open the Hub from a device outside your network.' },
  ],
};

export const FAKE_AGENT_DIAGNOSTICS: AgentDiagnostics = {
  state: 'enrolled', hubUrl: 'https://hub.local:47600', pins: { active: 'A'.repeat(43), next: null, proxy: [] }, lastContactAt: '2026-10-01T10:00:00.000Z', latencyMs: 12,
  protocol: { clientProtocol: 2, hubProtocol: 2, compatibility: 'compatible', hubVersion: '0.0.44' }, clockSkewSeconds: 1,
  sync: { cursor: 42, pending: 0, conflicts: 0, quarantined: 0, paused: false }, probeError: null, checkedAt: '2026-10-01T10:00:01.000Z',
};

/** What the provisioning wizard's status step shows for a Hub whose storage exists but whose tunnel, Google sign-in, power policy and backups are not set up yet. */
export const FAKE_PROVISION_STATUS: DesktopProvisionStatus = {
  provisioning: {
    overall: 'needs-attention', checkedAt: '2026-10-29T10:00:00.000Z', lastRun: null,
    components: [
      { id: 'content-store', state: 'ready', detail: 'The content store works.', checkedAt: '2026-10-29T10:00:00.000Z' },
      { id: 'tunnel', state: 'not-configured', detail: 'No managed tunnel is configured.', checkedAt: '2026-10-29T10:00:00.000Z' },
      { id: 'oidc', state: 'not-configured', detail: 'Google sign-in is not configured.', checkedAt: '2026-10-29T10:00:00.000Z' },
      { id: 'power', state: 'needs-attention', detail: 'This computer sleeps on AC power.', checkedAt: '2026-10-29T10:00:00.000Z' },
    ],
    secrets: [], commands: ['dude-devtools-hub provision'],
  } satisfies HubProvisioningResponse,
  tunnel: null, power: null, backup: null, deviceId: FAKE_HUB_DEVICE_ID,
};

/** Where the local Hub starts: nothing installed, installed but not set up, set up, or set up with a newer Hub bundled in the app. */
export type FakeLocalHubScenario = 'not-installed' | 'installed-unbootstrapped' | 'bootstrapped' | 'update-available';

/**
 * In-memory Hub for specs: one owner (default password `correct horse battery`), a device list, sessions and a
 * one-shot confirm-token store, so preview/confirm flows can be driven end to end. `calls` records method names.
 */
export const FAKE_MAINTENANCE_STATUS = {
  service: 'running' as const,
  destinations: [{ id: 'd-1', kind: 'local-folder', label: 'Local folder B', location: 'D:/B', lastSuccessAt: null, lastVerifiedAt: null, lastDrillAt: null, lastDrillOutcome: null, lastError: null }],
  schedule: { intervalHours: 24, lastAt: null, lastOk: null },
  blocks: [{ ip: '203.0.113.9', blockedUntil: '2027-01-02T00:00:00.000Z', reason: 'flood' }],
};

export function fakeHub(options: { password?: string; localHub?: FakeLocalHubScenario } = {}): DesktopHubBridge & { readonly calls: string[]; emitProvisionProgress(progress: DesktopProvisionProgress): void } {
  const password = options.password ?? 'correct horse battery';
  const calls: string[] = [];
  const scenario = options.localHub ?? 'bootstrapped';
  const local = {
    installed: scenario !== 'not-installed',
    bootstrapped: scenario === 'bootstrapped' || scenario === 'update-available',
    hubVersion: scenario === 'update-available' ? '0.0.1' : '0.0.44',
    bundled: scenario === 'update-available' ? '0.0.44' : scenario === 'not-installed' ? null : '0.0.44',
  };
  const localInfo = (): DesktopLocalHubInfo => ({
    installed: local.installed, installDir: local.installed ? 'C:\\Program Files\\DUDE-DevTools Hub' : null,
    found: local.installed, bootstrapped: local.installed ? local.bootstrapped : null, hubVersion: local.installed ? local.hubVersion : null,
    bundledHubVersion: local.bundled, updateAvailable: local.installed && local.bundled !== null && local.bundled !== local.hubVersion,
  });
  let enrolled = false;
  let signedIn = false;
  const tokens = new Set<string>();
  let counter = 0;
  const issue = (action: string) => {
    const confirmToken = `fake-confirm-${++counter}`;
    tokens.add(confirmToken);
    return { confirmToken, expiresAt: '2099-01-01T00:00:00.000Z', summary: { action } };
  };
  const consume = (token: string): boolean => tokens.delete(token);
  const device = (id: string, displayName: string, extra: Partial<DeviceInfo> = {}): DeviceInfo => ({
    deviceId: id, kind: 'desktop', displayName, platform: 'windows', appVersion: '0.0.0', protocolVersion: 1, capabilities: [], registeredAt: '2026-01-01T00:00:00.000Z',
    lastSeenAt: null, revokedAt: null, unenrolledAt: null, recoveryTrusted: false, online: false, current: false, ...extra,
  });
  const devices = new Map<string, DeviceInfo>([[FAKE_HUB_DEVICE_ID, device(FAKE_HUB_DEVICE_ID, 'This PC', { current: true })]]);
  const sessions = new Map<string, SessionInfo>([
    ['aaaaaaaaaaaaaaaa', {
      sessionId: 'aaaaaaaaaaaaaaaa', kind: 'bearer', createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:00:00.000Z',
      idleExpiresAt: '2099-01-01T00:00:00.000Z', absoluteExpiresAt: '2099-01-01T00:00:00.000Z', current: true, userAgent: null, ip: null, deviceId: FAKE_HUB_DEVICE_ID,
    }],
  ]);
  const notifications = new Map<string, HubNotification>([
    ['n1', { id: 'n1', createdAt: '2026-10-24T01:00:00.000Z', kind: 'backup-failed', severity: 'error', title: 'Backup failed', body: 'The scheduled backup could not be written.', readAt: null, dismissedAt: null }],
  ]);
  const provisionListeners = new Set<(progress: DesktopProvisionProgress) => void>();
  const rooms = new Map<string, CollabRoom>();
  const keptDocs = new Map<string, CollabDocumentSummary>();
  const fail = (code: string, message: string) => ({ ok: false as const, error: { code, message } });
  const ok = <T>(result: T) => ({ ok: true as const, result });
  const needOwner = () => (signedIn ? null : fail('unauthorized', 'Sign in as the owner first.'));
  const owner = (): DesktopHubOwnerStatus => ({ signedIn, ownerDisplayName: signedIn ? 'Owner' : null, expiresAt: signedIn ? '2099-01-01T00:00:00.000Z' : null });
  const track = <A extends unknown[], R>(name: string, fn: (...args: A) => R) => (...args: A): R => {
    calls.push(name);
    return fn(...args);
  };
  const badConfirm = () => fail('forbidden', 'The confirmation is missing, expired or already used.');

  return {
    calls,
    onStatusChanged: () => () => undefined,
    onViewChanged: () => () => undefined,
    onNotification: () => () => undefined,
    onOpenNotifications: () => () => undefined,
    listJobs: track('listJobs', async () => needOwner() ?? ok({ jobs: [...FAKE_HUB_JOBS] })),
    // The desktop purge (Milestone 1044) has its own fake Hub in `savesphere-desktop-purge.confirmation-boundary.spec.ts`; here only the owner gate and an empty trash.
    saveSphereTrashSummary: track('saveSphereTrashSummary', async () => needOwner() ?? ok({ trashed: 0, purgeEligible: 0, oldestTrashedAt: null, retentionDays: 30 })),
    saveSpherePurgePreview: track('saveSpherePurgePreview', async () => needOwner() ?? fail('hub-bad-request', 'Nothing to purge.')),
    saveSpherePurge: track('saveSpherePurge', async () => needOwner() ?? badConfirm()),
    listNotifications: track('listNotifications', async () => needOwner() ?? ok({ notifications: [...notifications.values()], unread: [...notifications.values()].filter((n) => n.readAt === null).length })),
    markNotificationsRead: track('markNotificationsRead', async (target: { ids: string[] } | { all: true }) => {
      const denied = needOwner();
      if (denied) return denied;
      for (const n of notifications.values()) if ('all' in target || target.ids.includes(n.id)) notifications.set(n.id, { ...n, readAt: n.readAt ?? '2026-10-24T02:00:00.000Z' });
      return ok({ ok: true as const });
    }),
    dismissNotification: track('dismissNotification', async (id: string) => needOwner() ?? (notifications.delete(id) ? ok({ ok: true as const }) : fail('not-found', 'No such notification.'))),
    // Markdown Hub rooms and kept documents (PD-104): device-token calls, so no owner session is needed.
    listCollabRooms: track('listCollabRooms', async () => ok({ rooms: [...rooms.values()] })),
    createCollabRoom: track('createCollabRoom', async (name: string) => {
      const room = { id: `room${++counter}`, name, participants: 0, createdAt: '2026-10-24T00:00:00.000Z' };
      rooms.set(room.id, room);
      return ok(room);
    }),
    keepCollabRoom: track('keepCollabRoom', async (roomId: string, title: string) => {
      if (!rooms.has(roomId)) return fail('hub-not-found', 'No such room.');
      const id = `doc${++counter}`;
      keptDocs.set(id, { id, title, updatedAt: '2026-10-24T00:00:00.000Z', bytes: 0 });
      return ok({ entityId: id });
    }),
    listCollabDocuments: track('listCollabDocuments', async () => ok({ documents: [...keptDocs.values()] })),
    deleteCollabDocument: track('deleteCollabDocument', async (id: string) => (keptDocs.delete(id) ? ok({ ok: true as const }) : fail('hub-not-found', 'No such document.'))),
    // Document history (PD-105): one snapshot of the default scratchpad.
    listCollabHistory: track('listCollabHistory', async (doc: string) =>
      ok({ snapshots: doc === FAKE_HUB_SNAPSHOT.doc ? [{ id: FAKE_HUB_SNAPSHOT.id, takenAt: FAKE_HUB_SNAPSHOT.takenAt, bytes: 42 }] : [] })),
    getCollabSnapshot: track('getCollabSnapshot', async (snapshotId: string) => (snapshotId === FAKE_HUB_SNAPSHOT.id
      ? ok({ doc: FAKE_HUB_SNAPSHOT.doc, takenAt: FAKE_HUB_SNAPSHOT.takenAt, payload: FAKE_HUB_SNAPSHOT.payload }) : fail('hub-not-found', 'No such snapshot.'))),
    restoreCollabSnapshot: track('restoreCollabSnapshot', async (snapshotId: string) => (snapshotId === FAKE_HUB_SNAPSHOT.id ? ok({ ok: true as const }) : fail('hub-not-found', 'No such snapshot.'))),
    status: track('status', async () =>
      ok({
        enrollmentState: enrolled ? ('enrolled' as const) : ('standalone' as const),
        hubUrl: enrolled ? 'https://hub.local:47600' : null,
        environmentId: enrolled ? 'fake-environment' : null,
        hubInstanceId: enrolled ? 'fake-hub' : null,
        hubVersion: enrolled ? local.hubVersion : null,
        recoveryTrusted: enrolled ? false : null,
        reachable: enrolled ? true : null,
      })),
    probeLocal: track('probeLocal', async (port?: number) =>
      local.installed
        ? ok({ found: true, port: port ?? 47600, hubInstanceId: 'fake-hub', hubVersion: local.hubVersion, bootstrapped: local.bootstrapped })
        : ok({ found: false, port: null, hubInstanceId: null, hubVersion: null, bootstrapped: null })),
    enroll: track('enroll', async (pairingString: string) => {
      if (pairingString !== FAKE_HUB_PAIRING_STRING) return fail('bad-request', 'That pairing string is not valid.');
      enrolled = true;
      return ok({ deviceId: FAKE_HUB_DEVICE_ID, environmentId: 'fake-environment', hubInstanceId: 'fake-hub', hubUrl: 'https://hub.local:47600' });
    }),
    reconnect: track('reconnect', async (request: { pairingString: string; acknowledged: true }) => {
      if (request.acknowledged !== true) return fail('bad-request', 'Confirm that you want to reconnect this device.');
      if (request.pairingString !== FAKE_HUB_PAIRING_STRING) return fail('bad-request', 'That pairing string is not valid.');
      if (!enrolled) return fail('not-enrolled', 'This device is not enrolled with a Hub.');
      return ok({ deviceId: FAKE_HUB_DEVICE_ID, environmentId: 'fake-environment', hubInstanceId: 'fake-hub', hubUrl: 'https://hub.local:47600' });
    }),
    unenroll: track('unenroll', async () => {
      enrolled = false;
      signedIn = false;
      return ok({ unenrolled: true, hubNotified: true });
    }),
    ownerStatus: track('ownerStatus', async () => ok(owner())),
    ownerSignIn: track('ownerSignIn', async (candidate: string) => {
      if (candidate !== password) return fail('unauthorized', 'The password is incorrect.');
      signedIn = true;
      return ok(owner());
    }),
    ownerSignOut: track('ownerSignOut', async () => {
      signedIn = false;
      return ok({ ok: true as const });
    }),
    listDevices: track('listDevices', async () => needOwner() ?? ok([...devices.values()])),
    syncSummary: track('syncSummary', async () =>
      needOwner() ?? ok(FAKE_SYNC_SUMMARY(FAKE_HUB_DEVICE_ID))),
    presence: track('presence', async () => needOwner() ?? ok({ entries: [...devices.values()].map((d) => ({ deviceId: d.deviceId, online: d.online, activity: null })) })),
    diagnostics: track('diagnostics', async () => needOwner() ?? ok(FAKE_HUB_DIAGNOSTICS)),
    reachabilityEcho: track('reachabilityEcho', async (_publicUrl: string) => ok({ ...FAKE_REACHABILITY_VERIFIED, rttMs: 42 })),
    agentDiagnostics: track('agentDiagnostics', async () => ok(FAKE_AGENT_DIAGNOSTICS)),
    createPairingCode: track('createPairingCode', async (_host?: string, options?: { reattachDeviceId?: string }) =>
      needOwner() ?? ok({
        pairingCode: 'ABCD-2345', pairingString: FAKE_HUB_PAIRING_STRING, expiresAt: '2099-01-01T00:00:00.000Z', hubUrl: 'https://hub.local:47600', spkiSha256: 'A'.repeat(43),
        reattachDeviceId: options?.reattachDeviceId ?? null,
      })),
    backupStatus: track('backupStatus', async () => needOwner() ?? ok(FAKE_BACKUP_STATUS)),
    provisioningStatus: track('provisioningStatus', async () => needOwner() ?? ok(FAKE_PROVISION_STATUS.provisioning)),
    renameDevice: track('renameDevice', async (id: string, name: string) => {
      const denied = needOwner();
      if (denied) return denied;
      const found = devices.get(id);
      if (!found) return fail('not-found', 'No such device.');
      const renamed = { ...found, displayName: name };
      devices.set(id, renamed);
      return ok(renamed);
    }),
    revokeDevicePreview: track('revokeDevicePreview', async (id: string) => needOwner() ?? (devices.has(id) ? ok(issue(`revoke-device:${id}`)) : fail('not-found', 'No such device.'))),
    revokeDevice: track('revokeDevice', async (id: string, token: string) => {
      if (!consume(token)) return badConfirm();
      devices.delete(id);
      return ok({ ok: true as const });
    }),
    setRecoveryTrust: track('setRecoveryTrust', async (id: string, candidate: string, trusted: boolean) => {
      if (candidate !== password) return fail('unauthorized', 'The password is incorrect.');
      const found = devices.get(id);
      if (!found) return fail('not-found', 'No such device.');
      const updated = { ...found, recoveryTrusted: trusted };
      devices.set(id, updated);
      return ok(updated);
    }),
    setNotificationsAccess: track('setNotificationsAccess', async (id: string, enabled: boolean) => {
      const denied = needOwner();
      if (denied) return denied;
      const found = devices.get(id);
      if (!found) return fail('not-found', 'No such device.');
      const updated = { ...found, notificationsAccess: enabled };
      devices.set(id, updated);
      return ok(updated);
    }),
    listSessions: track('listSessions', async () => needOwner() ?? ok([...sessions.values()])),
    revokeSession: track('revokeSession', async (id: string) => (sessions.delete(id) ? ok({ ok: true as const }) : fail('not-found', 'No such session.'))),
    revokeAllPreview: track('revokeAllPreview', async () => needOwner() ?? ok(issue('revoke-all-sessions'))),
    revokeAll: track('revokeAll', async (token: string) => {
      if (!consume(token)) return badConfirm();
      sessions.clear();
      return ok({ ok: true as const });
    }),
    listAudit: track('listAudit', async () => needOwner() ?? ok({ events: [], nextBeforeSeq: null })),
    listSecurityAlerts: track('listSecurityAlerts', async () => needOwner() ?? ok({ alerts: [], unseen: 0, seenSeq: 0 })),
    markSecurityAlertsSeen: track('markSecurityAlertsSeen', async (_upToSeq: number) => needOwner() ?? ok({ ok: true as const })),
    recoveryCodesPreview: track('recoveryCodesPreview', async () => needOwner() ?? ok(issue('regenerate-recovery-codes'))),
    regenerateRecoveryCodes: track('regenerateRecoveryCodes', async (token: string) => {
      if (!consume(token)) return badConfirm();
      return ok({ recoveryCodes: Array.from({ length: 10 }, (_, i) => `ABCDE-0000${i}`) });
    }),
    localHubInfo: track('localHubInfo', async () => ok(localInfo())),
    setupLocalHub: track('setupLocalHub', async (request) => {
      if (!local.installed) return fail('not-installed', 'The DUDE-DevTools Hub is not installed on this PC.');
      if (local.bootstrapped) return fail('already-bootstrapped', 'This Hub already has an owner.');
      if (request.password.length < 12) return fail('bad-request', 'Invalid request.');
      local.bootstrapped = true;
      enrolled = true;
      signedIn = true;
      return ok({
        recoveryCodes: Array.from({ length: 10 }, (_, i) => `ABCDE-0000${i}`),
        status: {
          enrollmentState: 'enrolled' as const, hubUrl: 'https://127.0.0.1:47600', environmentId: 'fake-environment', hubInstanceId: 'fake-hub',
          hubVersion: local.hubVersion, recoveryTrusted: false, reachable: true, connection: 'online' as const,
        },
      });
    }),
    updateLocalHub: track('updateLocalHub', async () => {
      const info = localInfo();
      if (!info.updateAvailable) return fail('no-update', 'There is no Hub update to install.');
      const fromVersion = local.hubVersion;
      local.hubVersion = local.bundled!;
      return ok({ fromVersion, toVersion: local.hubVersion });
    }),
    hubServiceState: track('hubServiceState', async () => ok({ state: 'running' as const })),
    startHubService: track('startHubService', async () => ok({ state: 'running' as const })),
    provisionOpen: track('provisionOpen', async () => ok(FAKE_PROVISION_STATUS)),
    provisionStep: track('provisionStep', (async (request: { step: string; confirmToken?: string; acknowledgement?: string; hostname?: string }) => {
      switch (request.step) {
        case 'status': return ok(FAKE_PROVISION_STATUS);
        case 'provision': return ok({ report: FAKE_PROVISION_STATUS.provisioning, created: ['content-store'], restartRequired: false, failed: [] });
        case 'tunnel-preview': {
          const issued = issue('tunnel');
          return ok({
            ...issued, consequenceClass: ['exposure-widening'], hostname: request.hostname ?? '', requiredPhrase: HUB_TUNNEL_PHRASE,
            dashboard: hubTunnelDashboard(request.hostname ?? '', 47600),
            dashboardLines: hubTunnelDashboardLines(hubTunnelDashboard(request.hostname ?? '', 47600)), disclosure: ['Cloudflare can see the traffic to this Hub.'], warnings: [], needsConnectorToken: true,
          });
        }
        case 'tunnel-apply': {
          if (!consume(request.confirmToken ?? '')) return fail('stale-preview', 'The preview expired.');
          return ok({ hostname: request.hostname ?? '', warnings: [], restartRequired: true as const });
        }
        case 'oidc': return ok({ configured: true, redirectOrigin: null, restartRequired: true });
        case 'backup': return ok({ configured: true, intervalHours: 24, destinations: 1, destinationAdded: true });
        case 'power-preview': {
          const issued = issue('power');
          return ok({ ...issued, consequenceClass: ['machine-setting'], summary: { scope: 'ac', before: { sleepAcMinutes: 30, hibernateAcMinutes: 60 }, after: { sleepAcMinutes: 0, hibernateAcMinutes: 0 }, commands: ['powercfg /change standby-timeout-ac 0'], why: 'The Hub must stay awake on AC power.', revertWith: 'dude-devtools-hub power revert' } });
        }
        case 'power-apply': return consume(request.confirmToken ?? '') ? ok({ verdict: 'ok', commands: [] }) : fail('stale-preview', 'The preview expired.');
        case 'standby-preview': {
          const issued = issue('standby');
          return ok({ ...issued, consequenceClass: ['exposure-widening'], summary: { deviceId: FAKE_HUB_DEVICE_ID, displayName: 'This PC', alreadyGranted: false, repositories: 1, serves: 'Encrypted backup files only.' } });
        }
        case 'standby-apply': return consume(request.confirmToken ?? '') ? ok({ granted: true, renewed: false }) : fail('stale-preview', 'The preview expired.');
        case 'tunnel-off-preview': return ok({ ...issue('tunnel-off'), consequenceClass: ['system-config'], hostname: 'hub.example.com', note: 'Also delete it in Cloudflare.', returnsToPrivateMode: false });
        case 'tunnel-off': return consume(request.confirmToken ?? '') ? ok({ restartRequired: false }) : fail('stale-preview', 'The preview expired.');
        case 'standby-revoke-preview': return ok({ ...issue('standby-revoke'), consequenceClass: ['network-config'], summary: { deviceId: FAKE_HUB_DEVICE_ID, displayName: 'This PC', effect: 'It stops pulling.' } });
        case 'standby-revoke': return consume(request.confirmToken ?? '') ? ok({ revoked: true }) : fail('stale-preview', 'The preview expired.');
        case 's3-destination': return ok({ configured: true, intervalHours: 24, destinations: 1, destinationAdded: true });
        case 'restart': return ok({ restarted: true });
        case 'maint-status': return ok(FAKE_MAINTENANCE_STATUS);
        case 'maint-remove-preview': return ok({ ...issue('maint-remove'), consequenceClass: ['system-config'], summary: { label: 'Local folder B', last: true, turnsOffSchedule: true, note: 'Backups already written are NOT deleted.' } });
        case 'maint-remove': return consume(request.confirmToken ?? '') ? ok({ removed: true, scheduleOff: true }) : fail('stale-preview', 'The preview expired.');
        case 'maint-prune-preview': return ok({ ...issue('maint-prune'), consequenceClass: ['data-deletion'], summary: { keep: 7, remove: 3, bytes: 2048 } });
        case 'maint-prune': return consume(request.confirmToken ?? '') ? ok({ manifests: 3, bytes: 2048, kept: 7 }) : fail('stale-preview', 'The preview expired.');
        case 'maint-passphrase-preview': return ok({ ...issue('maint-passphrase'), consequenceClass: ['secret-management'], summary: { destinations: ['Local folder B'], note: 'Backups open with the new passphrase only.', passphraseWarning: 'Losing it makes the backup unrecoverable.' } });
        case 'maint-passphrase': return consume(request.confirmToken ?? '') ? ok({ results: [{ destination: 'd-1', outcome: 'ok', reason: null }] }) : fail('stale-preview', 'The preview expired.');
        case 'maint-cleanup-preview': return ok({ ...issue('maint-cleanup'), consequenceClass: ['data-deletion'], summary: { files: 2, bytes: 4096, unreferencedForDays: 7, moreRemain: false } });
        case 'maint-cleanup': return consume(request.confirmToken ?? '') ? ok({ deleted: 2, bytes: 4096, moreRemain: false }) : fail('stale-preview', 'The preview expired.');
        case 'maint-stop-preview': return ok({ ...issue('maint-stop'), consequenceClass: ['process-management'], summary: {} });
        case 'maint-stop': return consume(request.confirmToken ?? '') ? ok({ stopped: true }) : fail('stale-preview', 'The preview expired.');
        case 'maint-backup-now': case 'maint-drill': return ok({ results: [{ destination: 'd-1', outcome: 'ok', reason: null }] });
        case 'maint-restart': return ok({ restarted: true });
        case 'maint-add-folder': return ok({ added: true, adopted: false });
        case 'maint-verify': return ok({ ok: true, backupId: 'b1' });
        case 'maint-unblock': return ok({ cleared: true });
        case 'maint-schedule': case 'maint-schedule-off': return ok({ intervalHours: 24 });
        default: return fail('bad-request', 'Unknown step.');
      }
    }) as unknown as DesktopHubBridge['provisionStep']),
    provisionChooseBackupFolder: track('provisionChooseBackupFolder', async () => ok({ canceled: false, folder: 'D:/DUDE backups' })),
    provisionClose: track('provisionClose', async () => ok({ closed: true })),
    onProvisionProgress: (callback: (progress: DesktopProvisionProgress) => void) => {
      provisionListeners.add(callback);
      return () => { provisionListeners.delete(callback); };
    },
    emitProvisionProgress: (progress: DesktopProvisionProgress) => provisionListeners.forEach((l) => l(progress)),
    openWeb: track('openWeb', async () => ok({ ok: true as const })),
    rootCertificatePreview: track('rootCertificatePreview', async () => ok({ available: false as const, reason: 'not-local-ca' as const })),
    installRootCertificate: track('installRootCertificate', async () => ok({ installed: true as const })),
    recoverOwner: track('recoverOwner', async (next: string) => {
      if (next.length < 12) return fail('bad-request', 'The new password is too short.');
      return ok({ ok: true as const });
    }),
    changePassword: track('changePassword', async (current: string, next: string) => {
      if (current !== password) return fail('forbidden', 'The current password is incorrect.');
      if (next.length < 12) return fail('bad-request', 'The new password is too short.');
      return ok({ ok: true as const });
    }),
  };
}
