import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const mock = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => unknown>() }));
vi.mock('electron', () => ({
  app: { getPath: () => 'C:/ud', isPackaged: false },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => unknown) => mock.handlers.set(channel, handler) },
}));

import type { AgentEvent, AgentHubStatus } from '@dude-devtools/contracts';
import type { DesktopHubBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { DeviceStoreError } from './agent-host';
import type { DeviceStoreHost } from './agent-host';
import type { LocalHubDeps } from './local-hub';
import { nativeHandleString, registerHubHandlers, scrubCredentials, toDesktopStatus } from './hub-bridge';
import type { ConsentOutcome } from './user-consent';

const own = { id: 'own', send: vi.fn(), isDestroyed: () => false };
const foreign = { id: 'foreign' };
const window = { webContents: own, isDestroyed: () => false, getNativeWindowHandle: () => { const b = Buffer.alloc(8); b.writeBigUInt64LE(0x1234n); return b; } } as any;

const UUID = '0190aaaa-0000-7000-8000-000000000001';
const TOKEN = 'abcDEF_-123';
const PAIRING = 'dude-pair:v1:hub.local:47600:ABCD2345:AAAA';

const ENROLLED: AgentHubStatus = {
  state: 'online', lastError: null, lastContactAt: null, ownerSignedIn: false, hubVersion: '0.1.0', recoveryTrusted: true, pendingOps: 0,
  enrollment: {
    state: 'enrolled', hubInstanceId: 'hub-1', environmentId: 'env-1', hubUrl: 'https://hub.local:47600', protocolVersion: 1,
    spkiActive: 'x', spkiNext: null, enrolledAt: '2026-01-01T00:00:00.000Z', lastContactAt: null, revokedAt: null,
  },
};

type Handler = (event: { sender: unknown }, ...args: unknown[]) => Promise<any>;
const call = (channel: string, sender: unknown, ...args: unknown[]) => (mock.handlers.get(channel) as Handler)({ sender }, ...args);

// Every bridge method with a valid argument list; `satisfies` makes tsc fail when the type gains or loses a method.
const VALID: Record<Exclude<keyof DesktopHubBridge, 'onStatusChanged' | 'onViewChanged' | 'onNotification' | 'onOpenNotifications' | 'onProvisionProgress'>, { channel: string; args: unknown[]; invalid: unknown[][] }> = {
  status: { channel: 'dude:hub:status', args: [], invalid: [[1]] },
  probeLocal: { channel: 'dude:hub:probeLocal', args: [47600], invalid: [['47600'], [0], [70000], [1.5], [1, 2]] },
  reachabilityEcho: { channel: 'dude:hub:reachabilityEcho', args: ['https://hub.example.com'], invalid: [[], [1], ['http://hub.example.com'], ['https://u:p@hub.example.com'], ['https://hub.example.com/path'], ['https://hub.example.com?x=1'], ['https://hub.example.com#f'], ['https://hub.example.com:0'], ['https://hub.example.com', 'x']] },
  enroll: { channel: 'dude:hub:enroll', args: [PAIRING], invalid: [[], ['x'], ['https://evil'], ['dude-pair:v1:' + 'a'.repeat(512)], [PAIRING, 1]] },
  reconnect: {
    channel: 'dude:hub:reconnect', args: [{ pairingString: PAIRING, acknowledged: true }],
    invalid: [[], [PAIRING], [{}], [{ pairingString: PAIRING }], [{ pairingString: PAIRING, acknowledged: false }], [{ pairingString: PAIRING, acknowledged: 'true' }], [{ pairingString: PAIRING, acknowledged: 1 }],
      [{ pairingString: 'https://evil', acknowledged: true }], [{ pairingString: 'dude-pair:v1:' + 'a'.repeat(512), acknowledged: true }], [{ pairingString: PAIRING, acknowledged: true, extra: 1 }],
      [{ pairingString: PAIRING, acknowledged: true, trustChange: 'public-ca' }], [{ pairingString: PAIRING, acknowledged: true, trustChange: { mode: 'public-ca', domain: 'localhost' } }],
      [{ pairingString: PAIRING, acknowledged: true, trustChange: { mode: 'public-ca', domain: 'hub.example.com', extra: 1 } }], [{ pairingString: PAIRING, acknowledged: true, trustChange: undefined, extra: 1 }],
      [[PAIRING, true]], [{ pairingString: PAIRING, acknowledged: true }, 1]],
  },
  unenroll: { channel: 'dude:hub:unenroll', args: [true], invalid: [['yes'], [1], [true, true]] },
  ownerStatus: { channel: 'dude:hub:owner:status', args: [], invalid: [[1]] },
  ownerSignIn: { channel: 'dude:hub:owner:signIn', args: ['pw'], invalid: [[], [''], ['a'.repeat(1025)], [1], ['a', 'b']] },
  ownerSignOut: { channel: 'dude:hub:owner:signOut', args: [], invalid: [[1]] },
  listDevices: { channel: 'dude:hub:owner:listDevices', args: [], invalid: [[1]] },
  syncSummary: { channel: 'dude:hub:owner:syncSummary', args: [], invalid: [[1]] },
  presence: { channel: 'dude:hub:owner:presence', args: [], invalid: [[1]] },
  diagnostics: { channel: 'dude:hub:owner:diagnostics', args: [], invalid: [[1]] },
  agentDiagnostics: { channel: 'dude:hub:agentDiagnostics', args: [], invalid: [[1]] },
  createPairingCode: {
    channel: 'dude:hub:owner:createPairingCode', args: ['hub.local'],
    invalid: [[1], ['bad host'], ['a'.repeat(256)], [undefined, {}], [undefined, { reattachDeviceId: 'x' }], [undefined, { reattachDeviceId: UUID, extra: 1 }], [undefined, { other: UUID }], [undefined, [UUID]], [undefined, UUID], [undefined, null], ['hub.local', { reattachDeviceId: 5 }], ['hub.local', { reattachDeviceId: UUID }, 1]],
  },
  backupStatus: { channel: 'dude:hub:owner:backupStatus', args: [], invalid: [[1]] },
  provisioningStatus: { channel: 'dude:hub:owner:provisioningStatus', args: [], invalid: [[1]] },
  renameDevice: { channel: 'dude:hub:owner:renameDevice', args: [UUID, 'Desk'], invalid: [[], ['nope', 'Desk'], [UUID, ''], [UUID, 5], [UUID, 'Desk', 'x']] },
  revokeDevicePreview: { channel: 'dude:hub:owner:revokeDevicePreview', args: [UUID], invalid: [[], ['../x'], [1]] },
  revokeDevice: { channel: 'dude:hub:owner:revokeDevice', args: [UUID, TOKEN], invalid: [[UUID], [UUID, 'a b'], [UUID, 'a'.repeat(129)], ['x', TOKEN]] },
  setRecoveryTrust: { channel: 'dude:hub:owner:setRecoveryTrust', args: [UUID, 'pw', true], invalid: [[UUID, 'pw'], [UUID, 'pw', 'true'], [UUID, '', true], ['x', 'pw', true]] },
  setNotificationsAccess: { channel: 'dude:hub:owner:setNotificationsAccess', args: [UUID, true], invalid: [[UUID], [UUID, 'true'], [UUID, 1], [UUID, true, 'x'], ['x', true], [5, true], [UUID, undefined]] },
  listSessions: { channel: 'dude:hub:owner:listSessions', args: [], invalid: [[1]] },
  revokeSession: { channel: 'dude:hub:owner:revokeSession', args: ['0123456789abcdef'], invalid: [[], ['ZZZZZZZZZZZZZZZZ'], ['abc'], [1]] },
  revokeAllPreview: { channel: 'dude:hub:owner:revokeAllPreview', args: [], invalid: [[1]] },
  revokeAll: { channel: 'dude:hub:owner:revokeAll', args: [TOKEN], invalid: [[], ['a b'], [1]] },
  listAudit: { channel: 'dude:hub:owner:listAudit', args: [10], invalid: [['10'], [-1], [1.5], [1, 2]] },
  listSecurityAlerts: { channel: 'dude:hub:owner:listSecurityAlerts', args: [], invalid: [[1]] },
  markSecurityAlertsSeen: { channel: 'dude:hub:owner:markSecurityAlertsSeen', args: [12], invalid: [[], ['12'], [-1], [1.5], [1, 2]] },
  recoveryCodesPreview: { channel: 'dude:hub:owner:recoveryCodesPreview', args: [], invalid: [[1]] },
  regenerateRecoveryCodes: { channel: 'dude:hub:owner:regenerateRecoveryCodes', args: [TOKEN], invalid: [[], ['a b'], [{}]] },
  recoverOwner: { channel: 'dude:hub:recoverOwner', args: ['a recovered long password'], invalid: [[], [''], ['short'], ['a'.repeat(1025)], [1], ['a recovered long password', 'x']] },
  localHubInfo: { channel: 'dude:hub:localHubInfo', args: [], invalid: [[1]] },
  setupLocalHub: {
    channel: 'dude:hub:setupLocalHub', args: [{ environmentName: 'Home', ownerDisplayName: 'Me', password: 'a long password!' }],
    invalid: [[], ['x'], [{}], [{ environmentName: 'Home', ownerDisplayName: 'Me', password: 'short' }], [{ environmentName: '', ownerDisplayName: 'Me', password: 'a long password!' }],
      [{ environmentName: 'Home', ownerDisplayName: 'Me', password: 'a long password!', token: 'x' }], [{ environmentName: 'Home', ownerDisplayName: 'Me', password: 'a long password!' }, 1]],
  },
  updateLocalHub: { channel: 'dude:hub:updateLocalHub', args: [], invalid: [[1]] },
  // The provisioning wizard (Milestone 853): its behaviour and the full request grammar are pinned in hub-provision.spec.ts; here only the channel, the sender check and arity.
  hubServiceState: { channel: 'dude:hub:hubServiceState', args: [], invalid: [[1]] },
  startHubService: { channel: 'dude:hub:startHubService', args: [], invalid: [[1], ['DudeDevToolsHub']] },
  provisionOpen: { channel: 'dude:hub:provisionOpen', args: [], invalid: [[1], ['x']] },
  provisionStep: {
    channel: 'dude:hub:provisionStep', args: [{ step: 'status' }],
    invalid: [[], [null], ['status'], [{}], [{ step: 'service.uninstall' }], [{ step: 'status', extra: 1 }], [{ step: 'provision', path: 'C:/x' }], [{ step: 'tunnel-preview', hostname: '../x', acceptUnverifiedReachability: false }], [{ step: 'status' }, 1]],
  },
  provisionChooseBackupFolder: { channel: 'dude:hub:provisionChooseBackupFolder', args: [], invalid: [[1], ['C:/Backups']] },
  provisionClose: { channel: 'dude:hub:provisionClose', args: [], invalid: [[1]] },
  openWeb: { channel: 'dude:hub:openWeb', args: [], invalid: [['https://evil.example/'], [1]] },
  rootCertificatePreview: { channel: 'dude:hub:rootCertificate:preview', args: [], invalid: [[1]] },
  installRootCertificate: { channel: 'dude:hub:rootCertificate:install', args: ['abcdefghijklmnop'], invalid: [[], [''], ['short'], ['a b c d e f g h i j k l'], [1], ['abcdefghijklmnop', 'x']] },
  changePassword: { channel: 'dude:hub:owner:changePassword', args: ['old', 'new'], invalid: [['old'], ['', 'new'], ['old', ''], [1, 2]] },
  listJobs: { channel: 'dude:hub:owner:jobs', args: [], invalid: [[1]] },
  saveSphereTrashSummary: { channel: 'dude:hub:owner:saveSphereTrashSummary', args: [], invalid: [[1]] },
  saveSpherePurgePreview: { channel: 'dude:hub:owner:saveSpherePurgePreview', args: [['item_1', 'item_2']], invalid: [[[]], [['a', 'a']], [['a b']], [[1]], ['a'], [{}], [Array.from({ length: 501 }, (_, i) => `i${i}`)], [['a'], 'x'], [null]] },
  saveSpherePurge: { channel: 'dude:hub:owner:saveSpherePurge', args: [TOKEN, ['item_1']], invalid: [[], [1], ['a b'], [TOKEN, []], [TOKEN, ['a', 'a']], [TOKEN, 'item_1'], [TOKEN, ['item_1'], 'x'], [TOKEN, [{}]], ['a'.repeat(129)]] },
  listNotifications: { channel: 'dude:hub:notifications:list', args: [], invalid: [[1]] },
  markNotificationsRead: {
    channel: 'dude:hub:notifications:markRead', args: [{ all: true }],
    invalid: [[], ['all'], [null], [[]], [{}], [{ all: false }], [{ all: 'true' }], [{ ids: [] }], [{ ids: 'n1' }], [{ ids: [1] }], [{ ids: [''] }], [{ ids: ['a'.repeat(65)] }], [{ ids: ['n1', 'n1'] }],
      [{ ids: Array.from({ length: 101 }, (_, i) => `n${i}`) }], [{ all: true, ids: ['n1'] }], [{ ids: ['n1'], extra: 1 }], [{ all: true }, 1]],
  },
  dismissNotification: { channel: 'dude:hub:notifications:dismiss', args: ['n1'], invalid: [[], [''], [1], ['a'.repeat(65)], ['n1', 'n2'], [{ id: 'n1' }]] },
  listCollabRooms: { channel: 'dude:hub:collab:rooms:list', args: [], invalid: [[1]] },
  createCollabRoom: { channel: 'dude:hub:collab:rooms:create', args: ['Notes'], invalid: [[], [''], ['   '], [1], ['a'.repeat(81)], ['Notes', 'x'], [{ name: 'Notes' }]] },
  keepCollabRoom: {
    channel: 'dude:hub:collab:rooms:keep', args: ['room_1', 'Weekly notes'],
    invalid: [[], ['room_1'], ['room/1', 'T'], ['', 'T'], ['a'.repeat(65), 'T'], ['room_1', ''], ['room_1', '  '], ['room_1', 'a'.repeat(201)], ['room_1', 5], ['room_1', 'T', 'x']],
  },
  listCollabDocuments: { channel: 'dude:hub:collab:documents:list', args: [], invalid: [[1]] },
  deleteCollabDocument: { channel: 'dude:hub:collab:documents:delete', args: ['doc_1'], invalid: [[], [''], ['a b'], ['../x'], [1], ['a'.repeat(65)], ['doc_1', 'x']] },
  listCollabHistory: {
    channel: 'dude:hub:collab:history:list', args: ['scratchpad:default'],
    invalid: [[], [''], ['room:abc'], ['scratchpad'], ['scratchpad:a/b'], ['notes:abc'], [`markdown-doc:${'a'.repeat(65)}`], [5], ['scratchpad:default', 'x'], [{ doc: 'scratchpad:default' }]],
  },
  getCollabSnapshot: { channel: 'dude:hub:collab:history:get', args: ['snap_1'], invalid: [[], [''], ['a/b'], ['a b'], ['a'.repeat(65)], [1], ['snap_1', 'x']] },
  restoreCollabSnapshot: { channel: 'dude:hub:collab:history:restore', args: ['snap_1'], invalid: [[], [''], ['../x'], ['a'.repeat(65)], [true], ['snap_1', 'x']] },
};

function fakeHost(handler: (method: string, params: unknown) => unknown = () => ({ ok: true })) {
  const calls: Array<{ method: string; params: unknown }> = [];
  const listeners = new Set<(e: AgentEvent) => void>();
  const host = {
    call: async (method: string, params: unknown) => {
      calls.push({ method, params });
      const out = handler(method, params);
      if (out instanceof Error) throw out;
      return out;
    },
    onEvent: (l: (e: AgentEvent) => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  } as unknown as DeviceStoreHost;
  return { host, calls, push: (status: AgentHubStatus) => listeners.forEach((l) => l({ type: 'event', event: 'hub.status', status })), pushFrame: (frame: unknown) => listeners.forEach((l) => l(frame as AgentEvent)) };
}

const SID = 'S-1-5-21-111-222-333-1001';
const localDeps = (): Partial<LocalHubDeps> => ({
  platform: 'win32', env: { ProgramFiles: 'C:\\Program Files', ProgramData: 'C:\\ProgramData' }, isPackaged: () => true, resourcesPath: () => 'C:\\Program Files\\DUDE-DevTools\\resources', appVersion: () => '0.2.0',
  exists: () => true, randomBytes: (n) => Buffer.alloc(n, 7), updateWaitMs: 0, sleep: async () => undefined,
  exec: async (file) => (file === 'whoami' ? { stdout: `"PC\\me","${SID}"
`, code: 0 } : file === 'reg.exe' ? { stdout: '', code: 1 } : { stdout: '', code: 0 }),
});

describe('hub bridge', () => {
  let ctx: ReturnType<typeof fakeHost>;
  let consentCalls: Array<{ hwnd: string; message: string }> = [];
  let consentOutcome: ConsentOutcome | Error = { status: 'verified', method: 'hello' };
  const setup = (handler?: (method: string, params: unknown) => unknown) => {
    mock.handlers.clear();
    own.send.mockClear();
    ctx = fakeHost(handler);
    consentCalls = [];
    consentOutcome = { status: 'verified', method: 'hello' };
    registerHubHandlers(window, () => ctx.host, async (hwnd, message) => {
      consentCalls.push({ hwnd, message });
      if (consentOutcome instanceof Error) throw consentOutcome;
      return consentOutcome;
    }, localDeps(), { platform: 'win32', openExternal: async () => undefined });
  };
  beforeEach(() => setup());

  it('registers exactly one channel per bridge method', () => {
    expect([...mock.handlers.keys()].sort()).toEqual(Object.values(VALID).map((v) => v.channel).sort());
  });

  it.each(Object.entries(VALID))('%s rejects a foreign sender before the agent', async (_name, v) => {
    const result = await call(v.channel, foreign, ...v.args);
    expect(result).toEqual({ ok: false, error: { code: 'forbidden', message: 'forbidden' } });
    expect(ctx.calls).toEqual([]);
  });

  it.each(Object.entries(VALID))('%s rejects invalid payloads before the agent', async (_name, v) => {
    for (const args of v.invalid) {
      const result = await call(v.channel, own, ...args);
      expect(result, JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'bad-request' } });
    }
    expect(ctx.calls).toEqual([]);
  });

  // The install step needs a token from a preview; its boundary is covered in hub-web-bridge.confirmation-boundary.spec.ts.
  it.each(Object.entries(VALID).filter(([name]) => name !== 'installRootCertificate' && !name.startsWith('provision') && !name.endsWith('HubService') && name !== 'hubServiceState'))('%s forwards valid payloads from this window', async (_name, v) => {
    setup((method) => (method === 'hub.status' || method === 'hub.enroll' || method === 'hub.reconnect' ? ENROLLED : method === 'hub.probeLocal' ? { found: true, bootstrapped: true, hubInstanceId: 'h', spkiSha256: 's', compatibility: 'compatible', hubVersion: '0.1.0' }
      : method === 'hub.bootstrapLocal' ? { recoveryCodes: ['A'], status: ENROLLED }
      : method === 'hub.unenroll' ? { ok: true, hubStillListsDevice: false } : method === 'hub.owner.status' || method === 'hub.owner.signIn' ? { signedIn: true, displayName: 'O', expiresAt: null }
      : method === 'store.hydrate' ? { device: { deviceId: UUID } } : { ok: true }));
    const result = await call(v.channel, own, ...v.args);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(ctx.calls.length).toBeGreaterThan(0);
  });

  describe('recoverOwner (PD-029)', () => {
    const PW = 'a recovered long password';
    it('never reaches the agent when the presence check does not verify', async () => {
      consentOutcome = { status: 'unavailable' };
      expect(await call('dude:hub:recoverOwner', own, PW)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
      consentOutcome = new Error('boom');
      expect(await call('dude:hub:recoverOwner', own, PW)).toMatchObject({ ok: false, error: { code: 'not-verified' } });
      consentOutcome = { status: 'denied', reason: 'canceled' };
      expect(await call('dude:hub:recoverOwner', own, PW)).toMatchObject({ ok: false, error: { code: 'not-verified' } });
      expect(ctx.calls).toEqual([]);
    });

    it('calls the agent exactly once after a verified presence check, with the window handle and the fixed message', async () => {
      const result = await call('dude:hub:recoverOwner', own, PW);
      expect(result).toEqual({ ok: true, result: { ok: true } });
      expect(consentCalls).toEqual([{ hwnd: '4660', message: "Confirm it's you to reset the DUDE-DevTools Hub owner password" }]);
      expect(ctx.calls).toEqual([{ method: 'hub.recoverOwner', params: { newPassword: PW } }]);
    });

    it('maps agent errors and never asks consent for a foreign sender or an invalid payload', async () => {
      setup((method) => (method === 'hub.recoverOwner' ? new DeviceStoreError('not-trusted', 'The Hub does not trust this device for owner recovery.') : { ok: true }));
      expect(await call('dude:hub:recoverOwner', own, PW)).toEqual({ ok: false, error: { code: 'not-trusted', message: 'The Hub does not trust this device for owner recovery.' } });
      await call('dude:hub:recoverOwner', foreign, PW);
      await call('dude:hub:recoverOwner', own, 'short');
      expect(consentCalls).toHaveLength(1);
    });

    it('allows one confirmation at a time', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      mock.handlers.clear();
      ctx = fakeHost();
      registerHubHandlers(window, () => ctx.host, async () => { await gate; return { status: 'verified', method: 'hello' }; });
      const first = call('dude:hub:recoverOwner', own, PW);
      expect(await call('dude:hub:recoverOwner', own, PW)).toMatchObject({ ok: false, error: { code: 'busy' } });
      release();
      expect(await first).toMatchObject({ ok: true });
      expect(ctx.calls).toHaveLength(1);
    });

    it('reads the native handle as a little-endian pointer-size integer', () => {
      const wide = Buffer.alloc(8); wide.writeBigUInt64LE(0x0000_0002_0000_00ffn);
      expect(nativeHandleString(wide)).toBe('8589934847');
      const narrow = Buffer.alloc(4); narrow.writeUInt32LE(0x1234);
      expect(nativeHandleString(narrow)).toBe('4660');
    });
  });

  it('reconnect forwards the pairing string with the acknowledgement and returns the enrollment summary', async () => {
    setup((method) => (method === 'hub.reconnect' ? ENROLLED : method === 'store.hydrate' ? { device: { deviceId: UUID } } : { ok: true }));
    const result = await call('dude:hub:reconnect', own, { pairingString: PAIRING, acknowledged: true });
    expect(result).toEqual({ ok: true, result: { deviceId: UUID, environmentId: 'env-1', hubInstanceId: 'hub-1', hubUrl: 'https://hub.local:47600' } });
    expect(ctx.calls[0]).toEqual({ method: 'hub.reconnect', params: { pairingString: PAIRING, acknowledged: true } });
    // Without the acknowledgement the agent is never reached.
    ctx.calls.length = 0;
    expect(await call('dude:hub:reconnect', own, { pairingString: PAIRING, acknowledged: false })).toMatchObject({ ok: false, error: { code: 'bad-request' } });
    expect(ctx.calls).toEqual([]);
  });

  it('reconnect forwards an exact trust-change confirmation and the public-CA pairing form (Milestone 838)', async () => {
    setup((method) => (method === 'hub.reconnect' ? ENROLLED : method === 'store.hydrate' ? { device: { deviceId: UUID } } : { ok: true }));
    const v2 = 'dude-pair:v2:hub.example.com:443:ABCD2345:public-ca';
    const trustChange = { mode: 'public-ca', domain: 'hub.example.com' };
    expect(await call('dude:hub:reconnect', own, { pairingString: v2, acknowledged: true, trustChange })).toMatchObject({ ok: true });
    expect(ctx.calls[0]).toEqual({ method: 'hub.reconnect', params: { pairingString: v2, acknowledged: true, trustChange } });
  });

  it('reconnect passes the agent error code through', async () => {
    setup(() => new DeviceStoreError('not-reconnectable', 'This device is connected to its Hub as expected.'));
    expect(await call('dude:hub:reconnect', own, { pairingString: PAIRING, acknowledged: true })).toEqual({ ok: false, error: { code: 'not-reconnectable', message: 'This device is connected to its Hub as expected.' } });
  });

  it('createPairingCode forwards the host and the re-attach device id, and nothing is sent without them', async () => {
    setup(() => ({ pairingCode: 'ABCD-EFGH' }));
    await call('dude:hub:owner:createPairingCode', own);
    await call('dude:hub:owner:createPairingCode', own, 'hub.local');
    await call('dude:hub:owner:createPairingCode', own, undefined, { reattachDeviceId: UUID });
    await call('dude:hub:owner:createPairingCode', own, 'hub.local', { reattachDeviceId: UUID });
    expect(ctx.calls).toEqual([
      { method: 'hub.owner.createPairingCode', params: {} },
      { method: 'hub.owner.createPairingCode', params: { host: 'hub.local' } },
      { method: 'hub.owner.createPairingCode', params: { reattachDeviceId: UUID } },
      { method: 'hub.owner.createPairingCode', params: { host: 'hub.local', reattachDeviceId: UUID } },
    ]);
  });

  it('backupStatus returns the Hub state and passes the transferred error code through', async () => {
    const status = { authority: { epoch: 2, state: 'active' }, lastBackup: null, schedule: { configured: false }, defaultFolder: 'C:\ProgramData\DUDE-DevTools\backups', devicesNeedingRePair: 0 };
    setup(() => status);
    expect(await call('dude:hub:owner:backupStatus', own)).toEqual({ ok: true, result: status });
    expect(ctx.calls).toEqual([{ method: 'hub.owner.backupStatus', params: {} }]);
    setup(() => new DeviceStoreError('hub-transferred', 'This Hub was transferred.'));
    expect(await call('dude:hub:owner:backupStatus', own)).toEqual({ ok: false, error: { code: 'hub-transferred', message: 'This Hub was transferred.' } });
  });

  it('forwards the normalized public origin to the agent and rejects bad addresses with a clear message', async () => {
    setup(() => ({ observed: { scope: 'public', viaProxy: false }, host: 'hub.example.com', hostMatchesConfiguredName: true, verified: true, reason: 'ok', at: 'now', rttMs: 12 }));
    expect(await call('dude:hub:reachabilityEcho', own, 'https://Hub.Example.com:443/')).toMatchObject({ ok: true, result: { verified: true, rttMs: 12 } });
    expect(ctx.calls[0]).toEqual({ method: 'hub.reachabilityEcho', params: { publicUrl: 'https://hub.example.com' } });
    const bad = await call('dude:hub:reachabilityEcho', own, 'http://hub.example.com');
    expect(bad).toEqual({ ok: false, error: { code: 'bad-request', message: expect.stringContaining('https://') } });
    expect(ctx.calls).toHaveLength(1);
  });

  it('accepts omitted optionals (undefined trailing argument)', async () => {
    setup(() => ({ found: false, bootstrapped: null, hubInstanceId: null, spkiSha256: null, compatibility: null }));
    expect(await call('dude:hub:probeLocal', own, undefined)).toMatchObject({ ok: true, result: { found: false, port: null } });
    expect(ctx.calls[0]).toEqual({ method: 'hub.probeLocal', params: {} });
  });

  it('maps agent results to the renderer shapes', async () => {
    setup((m) => (m === 'hub.status' ? ENROLLED : { signedIn: true, displayName: 'Owner', expiresAt: 'e' }));
    expect(await call('dude:hub:status', own)).toEqual({ ok: true, result: { enrollmentState: 'enrolled', hubUrl: 'https://hub.local:47600', environmentId: 'env-1', hubInstanceId: 'hub-1', hubVersion: '0.1.0', recoveryTrusted: true, reachable: true, connection: 'online', trustMode: 'pinned', trustDomain: null, lastError: null, lastContactAt: null } });
    expect(await call('dude:hub:owner:status', own)).toEqual({ ok: true, result: { signedIn: true, ownerDisplayName: 'Owner', expiresAt: 'e' } });
    expect(toDesktopStatus({ ...ENROLLED, enrollment: null, state: 'standalone' })).toMatchObject({ enrollmentState: 'standalone', reachable: null });
    expect(toDesktopStatus({ ...ENROLLED, state: 'offline' }).reachable).toBe(false);
    expect(toDesktopStatus({ ...ENROLLED, enrollment: { ...ENROLLED.enrollment!, trustMode: 'public-ca', trustDomain: 'hub.example.com' }, trustOffer: { mode: 'pinned', domain: null } }))
      .toMatchObject({ trustMode: 'public-ca', trustDomain: 'hub.example.com', trustOffer: { mode: 'pinned', domain: null } });
  });

  it('maps agent errors without stack traces and hides unknown failures', async () => {
    setup(() => new DeviceStoreError('tls-pin-mismatch', 'The Hub certificate changed.'));
    expect(await call('dude:hub:enroll', own, PAIRING)).toEqual({ ok: false, error: { code: 'tls-pin-mismatch', message: 'The Hub certificate changed.' } });
    setup(() => new TypeError('boom at C:\\secret\\file.ts:12'));
    const result = await call('dude:hub:status', own);
    expect(result).toEqual({ ok: false, error: { code: 'internal', message: 'The Hub request failed.' } });
    expect(JSON.stringify(result)).not.toMatch(/secret|boom|\.ts/);
  });

  it('reports unavailable when no agent host exists', async () => {
    mock.handlers.clear();
    registerHubHandlers(window, () => null);
    expect(await call('dude:hub:status', own)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  });

  it('never returns credential-like keys, whatever the agent sends', async () => {
    setup(() => ({ items: [{ deviceId: UUID, accessToken: 'a', nested: { privateKey: 'k', wrapped: 'w', token: 't', keep: 1 } }], token: 'x', confirmToken: 'c' }));
    const result = await call('dude:hub:owner:listDevices', own);
    expect(JSON.stringify(result)).not.toMatch(/accessToken|privateKey|wrapped|"token"/);
    expect(result.result).toEqual({ items: [{ deviceId: UUID, nested: { keep: 1 } }], confirmToken: 'c' });
  });

  it('scrubCredentials is case-insensitive and tolerates deep or primitive input', () => {
    expect(scrubCredentials({ AccessToken: 1, a: [{ PrivateKey: 2, ok: 3 }] })).toEqual({ a: [{ ok: 3 }] });
    expect(scrubCredentials('x')).toBe('x');
    expect(scrubCredentials(null)).toBeNull();
  });

  it('pushes status changes to this window only, scrubbed and mapped', () => {
    ctx.push(ENROLLED);
    expect(own.send).toHaveBeenCalledWith('dude:hub:statusChanged', expect.objectContaining({ enrollmentState: 'enrolled', reachable: true }));
    expect(JSON.stringify(own.send.mock.calls)).not.toMatch(/spkiActive|enrollment"/);
  });

  it('pushes an owner-view-changed topic to this window only, and nothing for an unknown one (PD-113)', () => {
    own.send.mockClear();
    ctx.pushFrame({ type: 'event', event: 'hub.viewChanged', topic: 'devices' });
    expect(own.send.mock.calls).toEqual([['dude:hub:viewChanged', 'devices']]);
    own.send.mockClear();
    ctx.pushFrame({ type: 'event', event: 'hub.viewChanged', topic: 'passwords' });
    ctx.pushFrame({ type: 'event', event: 'hub.viewChanged' });
    expect(own.send).not.toHaveBeenCalled();
  });

  it('maps the notification routes to the agent and accepts either mark-read form', async () => {
    setup((method) => (method === 'notifications.list' ? { notifications: [], unread: 0 } : { ok: true }));
    expect(await call('dude:hub:notifications:list', own)).toEqual({ ok: true, result: { notifications: [], unread: 0 } });
    expect(await call('dude:hub:notifications:markRead', own, { ids: ['n1', 'n2'] })).toEqual({ ok: true, result: { ok: true } });
    expect(await call('dude:hub:notifications:markRead', own, { all: true })).toEqual({ ok: true, result: { ok: true } });
    expect(await call('dude:hub:notifications:dismiss', own, 'n1')).toEqual({ ok: true, result: { ok: true } });
    expect(await call('dude:hub:owner:jobs', own)).toEqual({ ok: true, result: { ok: true } });
    expect(ctx.calls).toEqual([
      { method: 'notifications.list', params: {} },
      { method: 'notifications.markRead', params: { ids: ['n1', 'n2'] } },
      { method: 'notifications.markRead', params: { all: true } },
      { method: 'notifications.dismiss', params: { id: 'n1' } },
      { method: 'hub.owner.jobs', params: {} },
    ]);
  });

  it('maps the Markdown room and kept-document routes to the agent (PD-104)', async () => {
    setup((method) => (method === 'collab.rooms.keep' ? { entityId: 'doc_1' } : { ok: true }));
    expect(await call('dude:hub:collab:rooms:list', own)).toMatchObject({ ok: true });
    expect(await call('dude:hub:collab:rooms:create', own, 'Notes')).toMatchObject({ ok: true });
    expect(await call('dude:hub:collab:rooms:keep', own, 'room_1', 'Weekly')).toEqual({ ok: true, result: { entityId: 'doc_1' } });
    expect(await call('dude:hub:collab:documents:list', own)).toMatchObject({ ok: true });
    expect(await call('dude:hub:collab:documents:delete', own, 'doc_1')).toMatchObject({ ok: true });
    expect(ctx.calls).toEqual([
      { method: 'collab.rooms.list', params: {} },
      { method: 'collab.rooms.create', params: { name: 'Notes' } },
      { method: 'collab.rooms.keep', params: { roomId: 'room_1', title: 'Weekly' } },
      { method: 'collab.documents.list', params: {} },
      { method: 'collab.documents.delete', params: { id: 'doc_1' } },
    ]);
    setup(() => new DeviceStoreError('hub-forbidden', 'Kept documents need the Markdown documents sync category enabled.'));
    expect(await call('dude:hub:collab:documents:list', own)).toMatchObject({ ok: false, error: { code: 'hub-forbidden' } });
  });

  it('maps the document history routes to the agent (PD-105)', async () => {
    const payload = { snippets: [] };
    setup((method) => (method === 'collab.history.list' ? { snapshots: [{ id: 'snap_1', takenAt: 't', bytes: 3 }] }
      : method === 'collab.history.get' ? { doc: 'scratchpad:default', takenAt: 't', payload } : { ok: true }));
    expect(await call('dude:hub:collab:history:list', own, 'scratchpad:default')).toEqual({ ok: true, result: { snapshots: [{ id: 'snap_1', takenAt: 't', bytes: 3 }] } });
    expect(await call('dude:hub:collab:history:get', own, 'snap_1')).toEqual({ ok: true, result: { doc: 'scratchpad:default', takenAt: 't', payload } });
    expect(await call('dude:hub:collab:history:restore', own, 'snap_1')).toEqual({ ok: true, result: { ok: true } });
    expect(ctx.calls).toEqual([
      { method: 'collab.history.list', params: { doc: 'scratchpad:default' } },
      { method: 'collab.history.get', params: { snapshotId: 'snap_1' } },
      { method: 'collab.history.restore', params: { snapshotId: 'snap_1' } },
    ]);
    setup(() => new DeviceStoreError('hub-forbidden', 'Document history needs the document\'s sync category enabled.'));
    expect(await call('dude:hub:collab:history:restore', own, 'snap_1')).toMatchObject({ ok: false, error: { code: 'hub-forbidden' } });
  });

  it('passes the agent notifications-unavailable code through as a result, not a throw', async () => {
    setup(() => new DeviceStoreError('notifications-unavailable', 'Notifications are not available on this device.'));
    expect(await call('dude:hub:notifications:list', own)).toEqual({ ok: false, error: { code: 'notifications-unavailable', message: 'Notifications are not available on this device.' } });
  });

  it('pushes a well-formed notification to this window only, rebuilt without extra fields, and drops malformed ones (PD-110)', () => {
    own.send.mockClear();
    ctx.pushFrame({ type: 'event', event: 'hub.notification', notification: { id: 'n1', kind: 'backup-failed', severity: 'error', title: 'Backup failed', body: 'secret body', extra: 1 } });
    expect(own.send.mock.calls).toEqual([['dude:hub:notification', { id: 'n1', kind: 'backup-failed', severity: 'error', title: 'Backup failed' }]]);
    own.send.mockClear();
    ctx.pushFrame({ type: 'event', event: 'hub.notification', notification: { id: 'n1', kind: 'nope', severity: 'error', title: 'x' } });
    ctx.pushFrame({ type: 'event', event: 'hub.notification', notification: { id: 'n1', kind: 'backup-failed', severity: 'fatal', title: 'x' } });
    ctx.pushFrame({ type: 'event', event: 'hub.notification', notification: { id: '', kind: 'backup-failed', severity: 'error', title: 'x' } });
    ctx.pushFrame({ type: 'event', event: 'hub.notification', notification: { id: 'n1', kind: 'backup-failed', severity: 'error', title: 'x'.repeat(121) } });
    ctx.pushFrame({ type: 'event', event: 'hub.notification' });
    expect(own.send).not.toHaveBeenCalled();
  });

  it('never logs payloads', () => {
    const source = readFileSync(resolve(__dirname, 'hub-bridge.ts'), 'utf-8');
    expect(source).not.toMatch(/console\./);
  });
});

describe('preload hub surface', () => {
  const preload = readFileSync(resolve(__dirname, '..', 'preload.ts'), 'utf-8');
  const block = preload.slice(preload.indexOf('  hub: {'), preload.indexOf('  sync: {'));

  it('exposes exactly the DesktopHubBridge methods, each on its own channel, with no generic invoke', () => {
    const keys = [...block.matchAll(/^    (\w+): /gm)].map((m) => m[1]);
    expect(keys.sort()).toEqual([...Object.keys(VALID), 'onStatusChanged', 'onViewChanged', 'onNotification', 'onOpenNotifications', 'onProvisionProgress'].sort());
    const channels = [...block.matchAll(/ipcRenderer\.invoke\('(dude:hub:[\w:]+)'/g)].map((m) => m[1]);
    expect(channels.sort()).toEqual(Object.values(VALID).map((v) => v.channel).sort());
    expect(block).toMatch(/ipcRenderer\.on\('dude:hub:statusChanged'/);
    expect(block).toMatch(/ipcRenderer\.on\('dude:hub:viewChanged'/);
    expect(block).toMatch(/ipcRenderer\.on\('dude:hub:openNotifications'/);
    expect(block).toMatch(/ipcRenderer\.on\('dude:hub:notification'/);
    expect(block).toMatch(/ipcRenderer\.on\('dude:hub:provisionProgress'/);
    expect(block).not.toMatch(/invoke:\s|ipcRenderer\.invoke\([a-z]/);
  });
});
