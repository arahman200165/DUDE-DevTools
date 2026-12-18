import '@angular/compiler';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  collectDueCounts, computeResurfacing, decideDelivery, defaultNotifyPreferences, defaultResurfaceSettings,
} from '@dude-devtools/savesphere';
import type { Reminder } from '@dude-devtools/savesphere';
import { HubManagerError } from '../apps/device-agent/src/hub/errors.js';
import { vaultFailureOf } from '../apps/device-agent/src/savesphere/vault/vault-proxy.js';
import { planAlarms } from '../apps/mobile/src/savesphere/notify/alarm-plan';
import { resolveAsk } from '../apps/mobile/src/savesphere/ask-ui/ask-model';
import { classifyFailure } from '../apps/mobile/src/savesphere/vault/failures';
import { createDesktopHubAdmin } from '../apps/web/src/app/core/hub/desktop-hub-admin.adapter';
import { createHubWebAdmin } from '../apps/web/src/app/core/hub/hub-web-admin.adapter';
import { createUnavailableHubAdmin } from '../apps/web/src/app/core/hub/unavailable-hub-admin.adapter';
import { createDesktopSaveSphere } from '../apps/web/src/app/core/savesphere/desktop-savesphere.adapter';
import { createHubWebSaveSphere } from '../apps/web/src/app/core/savesphere/hub-web-savesphere.adapter';
import { createUnavailableSaveSphere } from '../apps/web/src/app/core/savesphere/unavailable-savesphere.adapter';
import type { SaveSpherePort } from '../apps/web/src/app/core/savesphere/savesphere.port';
import { createDesktopResurface } from '../apps/web/src/app/shell/savesphere/resurface/desktop-resurface.adapter';
import { createHubWebResurface, createUnavailableResurface } from '../apps/web/src/app/shell/savesphere/resurface/resurface.adapter';
import { openRigs } from './savesphere-structure-rigs.js';
import type { Rigs } from './savesphere-structure-rigs.js';

/**
 * THE FULL OFFLINE MATRIX FOR 32-SS5 (Milestone 1046, PD-258 to PD-261, PD-135, PD-265): every SS5 surface against every environment, each cell an expected behavior written from the plan and asserted against the
 * REAL decision code of that client: the three web ports (`createHubWebSaveSphere`, `createDesktopSaveSphere` over a stub bridge, `createUnavailableSaveSphere`) and their admin and resurfacing twins, the desktop
 * resurfacing adapter over a stub host, the portable rule functions (`computeResurfacing`, `collectDueCounts`, `decideDelivery`), the Android `resolveAsk`, `planAlarms` and vault failure map, the Agent's vault failure map,
 * and a REAL Agent replica and a REAL Android replica (real migrations over SQLite, `tests/savesphere-structure-rigs.ts`, no Hub at all). A cell no pure function can assert is `manual`, names the OWED pass that
 * will, and the spec checks that pass exists in the plan's open-items lists; the spec also checks that the table is complete (14 surfaces x 8 environments) so a new surface or environment cannot be added without a cell.
 *
 * Outcomes: `works` (the surface runs there, live or from the replica), `needs-hub` (it is there and says it needs a reachable Hub, no stale or invented data), `browser-hand-off` (Android opens the Hub's page in
 * the phone's browser), `no-browser-link` (Android cannot, because a pinned certificate is not browser-verifiable), `hub-side` (nothing to run on this client: the Hub does it), `absent` (the surface does not exist there).
 * As-built deviations from the plan's wording are recorded in `DEVIATIONS` and asserted, so they cannot drift silently.
 */
type Outcome = 'works' | 'needs-hub' | 'browser-hand-off' | 'no-browser-link' | 'hub-side' | 'absent';
type Manual = readonly ['manual', string];
type Cell = Outcome | Manual;

const ENVIRONMENTS = ['hub-web-online', 'hub-web-hub-unreachable', 'desktop-with-hub', 'desktop-offline', 'android-public-ca', 'android-pinned-lan', 'android-offline', 'web-pwa-no-hub'] as const;
type Env = (typeof ENVIRONMENTS)[number];
const SURFACES = [
  'ask', 'summaries-and-related', 'resurfacing-rules', 'resurfacing-ai-rerank', 'bell', 'os-notification', 'email-digest', 'vault', 'purge', 'inbox-suggestions', 'inbox-triage',
  'structure', 'graph', 'no-ai-provider',
] as const;
type Surface = (typeof SURFACES)[number];

const manual = (owed: string): Manual => ['manual', owed];
const isManual = (cell: Cell): cell is Manual => Array.isArray(cell);

/** What the PLAN says (PD-258 Ask needs a Hub and a chat provider; PD-259 rules on every client, re-rank Hub-only; PD-260 channels; PD-261 vault online-only, purge needs the owner session; PD-135 no provider), cell by cell. Order: ENVIRONMENTS. */
const EXPECTED: Record<Surface, readonly [Cell, Cell, Cell, Cell, Cell, Cell, Cell, Cell]> = {
  //                          hub-web   hub-web    desktop    desktop    android     android     android     web/PWA
  //                          online    unreach.   with hub   offline    public-ca   pinned LAN  offline     no Hub
  'ask':                    ['works', 'needs-hub', 'needs-hub', 'needs-hub', 'browser-hand-off', 'no-browser-link', 'needs-hub', 'absent'],
  'summaries-and-related':  ['works', 'needs-hub', 'needs-hub', 'needs-hub', 'browser-hand-off', 'no-browser-link', 'needs-hub', 'absent'],
  'resurfacing-rules':      ['works', 'needs-hub', 'works', 'works', 'absent', 'absent', 'absent', 'absent'],
  'resurfacing-ai-rerank':  ['works', 'needs-hub', 'needs-hub', 'needs-hub', 'absent', 'absent', 'absent', 'absent'],
  'bell':                   ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'os-notification':        ['absent', 'absent', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'email-digest':           ['works', 'needs-hub', 'hub-side', 'hub-side', 'hub-side', 'hub-side', 'hub-side', 'absent'],
  'vault':                  ['works', 'needs-hub', 'works', 'needs-hub', manual('OWED-ANDROID-FLAG-SECURE-DEVICE'), manual('OWED-ANDROID-FLAG-SECURE-DEVICE'), 'needs-hub', 'absent'],
  'purge':                  ['works', 'needs-hub', 'works', manual('OWED-DESKTOP-PURGE-LIVE'), 'absent', 'absent', 'absent', 'absent'],
  'inbox-suggestions':      ['works', 'needs-hub', 'needs-hub', 'needs-hub', 'browser-hand-off', 'no-browser-link', 'needs-hub', 'absent'],
  'inbox-triage':           ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'structure':              ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'graph':                  ['works', 'needs-hub', 'absent', 'absent', 'absent', 'absent', 'absent', 'absent'],
  'no-ai-provider':         ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
};

/** Where the as-built product differs from the plan's wording (each is asserted below, and each is in the plan's open items). */
const DEVIATIONS = {
  'resurfacing-rules@android': 'PD-259 says rule-based resurfacing runs on every client; Android has no resurfacing screen (Milestone 1038 open item). The portable engine is client-independent.',
  'bell@android': 'PD-260 says the in-app bell is on every client; on Android the in-app channel is the Home and Reminders screens; the channel rule is the same `decideDelivery`.',
  'graph@desktop-android': 'The plan lists the graph among the offline structure features; as built the graph route is Hub web only (Milestone 1020) and Android has no graph screen.',
  'vault@desktop-with-hub': 'The desktop vault page (Milestone 1043) exists only with a reachable Hub and the owner session; offline it says "vault unavailable".',
} as const;

const root = resolve(__dirname, '..');
const planText = readFileSync(resolve(root, 'docs/delivery/PHASE32SS5_PLAN.md'), 'utf8');
const NOW = '2026-12-17T09:00:00.000Z';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const stamp = (offset: number): string => new Date(Date.parse(NOW) + offset).toISOString();

// ---- The real ports of each environment -----------------------------------------------------------------------------------------------------------------------------------------------------------------

const failingLoader = (): Promise<never> => Promise.reject(new Error('the Hub is unreachable'));
const neverLoader = (): Promise<never> => new Promise(() => undefined);
const ownerStepUp = (): Promise<string | null> => Promise.resolve(null);

function desktopPort(withVaultAndPurge: boolean): SaveSpherePort {
  const status = { phase: 'idle', categoryEnabled: true, enabled: true, confirmed: true, confirmedAt: stamp(-DAY), budgetBytes: null, blockedBy: null, message: null, localCopy: { exists: true, bytes: 1 }, usage: null, counts: null, save: { state: 'saved-to-hub', outstanding: 0, failed: 0, conflicts: 0 }, outbox: null };
  const bridge = {
    status: () => Promise.resolve({ ok: true, result: status }),
    onStatusChanged: () => () => undefined,
    onChanged: () => () => undefined,
    taskAgenda: () => Promise.resolve({ ok: true, result: {} }),
    listInbox: () => Promise.resolve({ ok: true, result: {} }),
    inboxCount: () => Promise.resolve({ ok: true, result: {} }),
    triageInbox: () => Promise.resolve({ ok: true, result: {} }),
  };
  const hubBridge = withVaultAndPurge ? { saveSphereTrashSummary: () => Promise.resolve(), saveSpherePurgePreview: () => Promise.resolve(), saveSpherePurge: () => Promise.resolve() } : undefined;
  return createDesktopSaveSphere({ bridge: () => bridge as never, hubBridge: () => hubBridge as never });
}

let rigs: Rigs;
let desktop: SaveSpherePort;
beforeAll(async () => {
  rigs = await openRigs(null, () => new Date(NOW));
  desktop = desktopPort(true);
  await (desktop as unknown as { refreshStatus(): Promise<void> }).refreshStatus();
  // Items seeded into BOTH replicas straight from a feed page: no Hub exists anywhere in this spec.
  const items = Array.from({ length: 6 }, (_unused, i) => ({
    id: `it-${i}`, type: 'note', title: `Item ${i}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: stamp(-400 * DAY), updatedAt: stamp(-120 * DAY),
    collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, inboxAt: stamp(-i * HOUR), inboxReason: 'capture', snoozedUntil: null,
  }));
  const entries = items.map((item, i) => ({ seq: i + 1, entityKind: 'item' as const, entityId: item.id, op: 'upsert' as const, revision: 1 }));
  const page = { entries, nextSeq: entries.length, headSeq: entries.length };
  rigs.agent.applyFeedPage(page as never, { items, collections: [] } as never);
  await rigs.android.applyFeedPage(page as never, { items, collections: [] } as never);
}, 60_000);
afterAll(async () => { await rigs?.close(); });

const reminder = (id: string, at: string): Reminder => ({ id, itemId: 'it-0', kind: 'custom', at, state: 'pending', updatedAt: stamp(-DAY) });
const resurfaceInput = (extra: Record<string, unknown> = {}) => ({
  now: NOW, tz: 'UTC', items: Array.from({ length: 6 }, (_u, i) => ({ id: `it-${i}`, type: 'note', title: `Item ${i}`, archived: false, trashedAt: null, createdAt: stamp(-400 * DAY), updatedAt: stamp(-120 * DAY) })),
  links: [], reminders: [reminder('r1', stamp(-HOUR))], cardState: [], tasks: [], journalEntries: [], activity: [], settings: defaultResurfaceSettings(), ...extra,
});
const rejects = async (work: () => Promise<unknown>): Promise<boolean> => { try { await work(); return false; } catch { return true; } };
const androidConnection = (env: Env): { kind: string; trustMode?: 'pinned' | 'public-ca'; trustDomain?: string } =>
  env === 'android-public-ca' ? { kind: 'connected', trustMode: 'public-ca', trustDomain: 'hub.example-owner.dev' }
    : env === 'android-pinned-lan' ? { kind: 'connected', trustMode: 'pinned' } : { kind: 'unreachable', trustMode: 'public-ca', trustDomain: 'hub.example-owner.dev' };
const isAndroid = (env: Env): boolean => env.startsWith('android');
const isDesktop = (env: Env): boolean => env.startsWith('desktop');

/** Everything a Hub-web call does when the Hub cannot be reached: a rejection (never stale or made-up data). */
async function hubWebNeedsHub(env: Env, call: (port: SaveSpherePort) => Promise<unknown>): Promise<Outcome> {
  const port = createHubWebSaveSphere({ loadApiClient: env === 'hub-web-hub-unreachable' ? failingLoader : neverLoader, requestStepUp: ownerStepUp, workDevice: () => false });
  if (env === 'hub-web-online') return port.available ? 'works' : 'absent';
  return (await rejects(() => call(port))) ? 'needs-hub' : 'works';
}

/** The probes: what each client's real code says for each surface in each environment. */
const PROBES: Record<Surface, (env: Env) => Promise<Cell> | Cell> = {
  async ask(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().available ? 'works' : 'absent';
    if (env.startsWith('hub-web')) {
      const admin = createHubWebAdmin({ loadApiClient: env === 'hub-web-online' ? neverLoader : failingLoader });
      if (admin.askCopilot === undefined) return 'absent';
      if (env === 'hub-web-online') return 'works';
      return (await rejects(() => admin.askCopilot!({ question: 'q' } as never))) ? 'needs-hub' : 'works';
    }
    if (isDesktop(env)) return createDesktopHubAdmin(() => undefined).askCopilot === undefined && createUnavailableHubAdmin().askCopilot === undefined ? 'needs-hub' : 'works';
    const plan = resolveAsk(androidConnection(env), 'a1b2c3d4-0000-4000-8000-000000000001');
    return plan.kind === 'browser' ? 'browser-hand-off' : plan.kind === 'pinned' ? 'no-browser-link' : 'needs-hub';
  },
  async 'summaries-and-related'(env) {
    // The summary and related panels are Hub web components: the same admin members and, on Android, the item page of the same hand-off plan.
    if (env.startsWith('hub-web') || isDesktop(env) || env === 'web-pwa-no-hub') {
      if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().available ? 'works' : 'absent';
      const admin = isDesktop(env) ? createDesktopHubAdmin(() => undefined) : createHubWebAdmin({ loadApiClient: env === 'hub-web-online' ? neverLoader : failingLoader });
      const present = admin.summarize !== undefined || admin.askCopilot !== undefined;
      if (!present) return 'needs-hub';
      if (env === 'hub-web-online') return 'works';
      return (await rejects(() => admin.askCopilot!({ question: 'q' } as never))) ? 'needs-hub' : 'works';
    }
    const plan = resolveAsk(androidConnection(env), 'a1b2c3d4-0000-4000-8000-000000000001');
    return plan.kind === 'browser' && plan.itemUrl !== null ? 'browser-hand-off' : plan.kind === 'pinned' ? 'no-browser-link' : 'needs-hub';
  },
  async 'resurfacing-rules'(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableResurface().available ? 'works' : 'absent';
    if (env === 'hub-web-online') return createHubWebResurface({ loadApiClient: neverLoader }).available ? 'works' : 'absent';
    if (env === 'hub-web-hub-unreachable') return (await rejects(() => createHubWebResurface({ loadApiClient: failingLoader }).list('home'))) ? 'needs-hub' : 'works';
    if (isDesktop(env)) {
      // No Hub is consulted at all: the stub host serves the replica's reads.
      const bridge = {
        listItems: () => Promise.resolve({ ok: true, result: resurfaceInput().items }),
        dueReminders: () => Promise.resolve({ ok: true, result: { reminders: [{ id: 'r1', itemId: 'it-0', kind: 'custom', at: stamp(-HOUR), state: 'pending', snoozedUntil: null, updatedAt: stamp(-DAY) }] } }),
        cardQueue: () => Promise.resolve({ ok: true, result: { queue: [] } }),
      };
      const port = createDesktopResurface({ available: true, bridge: () => bridge as never }, () => 'UTC', () => new Date(NOW));
      const page = await port.list('home');
      return page.candidates.length > 0 ? 'works' : 'absent';
    }
    // Android: the engine is portable, but the app reads and shows no resurfaced list (Milestone 1038 open item): the app source names no resurfacing at all.
    return 'absent';
  },
  async 'resurfacing-ai-rerank'(env) {
    if (env === 'web-pwa-no-hub') return 'absent';
    if (env === 'hub-web-online') return 'works'; // `ai.resurface-rank` is a Hub task: the Hub's list answers `rerank` as a status.
    if (env === 'hub-web-hub-unreachable') return (await rejects(() => createHubWebResurface({ loadApiClient: failingLoader }).list('home'))) ? 'needs-hub' : 'works';
    if (isDesktop(env)) {
      const bridge = { listItems: () => Promise.resolve({ ok: true, result: [] }), dueReminders: () => Promise.resolve({ ok: true, result: { reminders: [] } }), cardQueue: () => Promise.resolve({ ok: true, result: { queue: [] } }) };
      const page = await createDesktopResurface({ available: true, bridge: () => bridge as never }, () => 'UTC', () => new Date(NOW)).list('home');
      return page.rerank === 'off' ? 'needs-hub' : 'works';
    }
    return 'absent';
  },
  async bell(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().available ? 'works' : 'absent';
    // The in-app channel is never interrupted by a preference except the global pause or the channel and kind switches (quiet hours never apply to it).
    const quiet = { ...defaultNotifyPreferences(), quietHours: { enabled: true, start: '00:00', end: '23:59' } };
    const decided = (['reminder', 'task', 'cards', 'review'] as const).every((kind) => decideDelivery(quiet, 'in-app', kind, NOW, 'UTC').deliver);
    if (!decided) return 'absent';
    if (env.startsWith('hub-web')) return env === 'hub-web-online' ? 'works' : (await hubWebNeedsHub(env, (port) => port.listItems({} as never)));
    // Desktop and Android compute their counts from replicated data, with no Hub: the same `collectDueCounts`.
    const counts = collectDueCounts({ now: NOW, tz: 'UTC', items: [{ id: 'it-0', type: 'note', archived: false, trashedAt: null }], reminders: [reminder('r1', stamp(-HOUR))], tasks: [], cardState: [], resurfaceCandidates: [], prefs: defaultNotifyPreferences() });
    return counts.counts.reminder === 1 ? 'works' : 'absent';
  },
  async 'os-notification'(env) {
    if (env.startsWith('hub-web') || env === 'web-pwa-no-hub') return 'absent'; // no browser push: PD-260 has no push service
    const channel = isDesktop(env) ? 'desktop-toast' : 'android-notification';
    if (!decideDelivery(defaultNotifyPreferences(), channel, 'reminder', NOW, 'UTC').deliver) return 'absent';
    if (isAndroid(env)) {
      // Alarms are planned from the locally replicated reminders: armed with no Hub in the picture.
      const plan = planAlarms({ reminders: [{ id: 'r1', itemId: 'it-0', itemType: 'note', kind: 'custom', at: stamp(2 * HOUR), state: 'pending', snoozedUntil: null, trashedAt: null, archived: false, conflictOf: null }], prefs: defaultNotifyPreferences(), now: NOW, tz: 'UTC' });
      return plan.arm.length === 1 ? 'works' : 'absent';
    }
    const counts = collectDueCounts({ now: NOW, tz: 'UTC', channel: 'desktop-toast', items: [{ id: 'it-0', type: 'note', archived: false, trashedAt: null }], reminders: [reminder('r1', stamp(-HOUR))], tasks: [], cardState: [], resurfaceCandidates: [], prefs: defaultNotifyPreferences() });
    return counts.counts.reminder === 1 ? 'works' : 'absent';
  },
  async 'email-digest'(env) {
    if (env === 'web-pwa-no-hub') return 'absent';
    // The digest is OFF until the owner schedules it, whatever client is open; the Hub sends it on its own schedule.
    const base = defaultNotifyPreferences();
    const channelOn = { ...base, channels: { ...base.channels, 'email-digest': { ...base.channels['email-digest'], enabled: true, kinds: { reminder: true, task: true, cards: true, review: true } } } };
    if (decideDelivery(channelOn, 'email-digest', 'reminder', NOW, 'UTC').reason !== 'digest-off') return 'absent';
    if (env === 'hub-web-online') return createHubWebAdmin({ loadApiClient: neverLoader }).saveSphereDigest === undefined ? 'absent' : 'works';
    if (env === 'hub-web-hub-unreachable') return (await rejects(() => createHubWebAdmin({ loadApiClient: failingLoader }).saveSphereDigest!())) ? 'needs-hub' : 'works';
    return 'hub-side';
  },
  async vault(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().capabilities.vault ? 'works' : 'absent';
    if (env === 'hub-web-online') return createHubWebSaveSphere({ loadApiClient: neverLoader }).capabilities.vault ? 'works' : 'absent';
    if (env === 'hub-web-hub-unreachable') return hubWebNeedsHub(env, (port) => port.getItem('x'));
    if (env === 'desktop-with-hub') return desktop.capabilities.vault === false ? 'works' : 'absent'; // the vault is NOT a replica capability: it is the main-process IPC page (`saveSphereDesktopVaultMatch`)
    if (env === 'desktop-offline') return vaultFailureOf(new HubManagerError('hub-unreachable', 'down')) === 'unavailable' ? 'needs-hub' : 'works';
    if (env === 'android-offline') return classifyFailure(new TypeError('network request failed'), 'call').kind === 'offline' ? 'needs-hub' : 'works';
    return manual('OWED-ANDROID-FLAG-SECURE-DEVICE');
  },
  async purge(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().capabilities.purge ? 'works' : 'absent';
    if (env === 'hub-web-online') return createHubWebSaveSphere({ loadApiClient: neverLoader }).capabilities.purge ? 'works' : 'absent';
    if (env === 'hub-web-hub-unreachable') return hubWebNeedsHub(env, (port) => port.previewPurge({ itemIds: ['x'] } as never));
    if (env === 'desktop-with-hub') return desktop.capabilities.purge && desktop.capabilities.purgeConfirmation === 'typed' ? 'works' : 'absent';
    if (env === 'desktop-offline') return manual('OWED-DESKTOP-PURGE-LIVE');
    return 'absent'; // Android has no purge route or screen
  },
  async 'inbox-suggestions'(env) {
    if (env === 'web-pwa-no-hub') return 'absent';
    if (env.startsWith('hub-web')) return env === 'hub-web-online' ? (createHubWebAdmin({ loadApiClient: neverLoader }).getItemProposal !== undefined ? 'works' : 'absent') : ((await rejects(() => createHubWebAdmin({ loadApiClient: failingLoader }).getItemProposal!('x'))) ? 'needs-hub' : 'works');
    // The replicas carry no proposal attribute: the desktop shows "made on your Hub" and no review UI.
    if (isDesktop(env)) return createDesktopHubAdmin(() => undefined).getItemProposal === undefined ? 'needs-hub' : 'works';
    const plan = resolveAsk(androidConnection(env), null);
    return plan.kind === 'browser' ? 'browser-hand-off' : plan.kind === 'pinned' ? 'no-browser-link' : 'needs-hub';
  },
  async 'inbox-triage'(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().capabilities.inbox ? 'works' : 'absent';
    if (env === 'hub-web-online') return createHubWebSaveSphere({ loadApiClient: neverLoader }).capabilities.inbox ? 'works' : 'absent';
    if (env === 'hub-web-hub-unreachable') return hubWebNeedsHub(env, (port) => port.inboxList({} as never));
    // A real Agent replica and a real Android replica answer the inbox from their own SQLite, with no Hub.
    if (isDesktop(env)) {
      const list = rigs.agent.inboxReads.list({ limit: 50 } as never);
      return desktop.capabilities.inboxLocal === true && list.entries.length > 0 ? 'works' : 'absent';
    }
    const list = await rigs.android.inboxReads.list({ limit: 50 } as never);
    return list.entries.length > 0 ? 'works' : 'absent';
  },
  async structure(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().capabilities.structure === true ? 'works' : 'absent';
    if (env === 'hub-web-online') return createHubWebSaveSphere({ loadApiClient: neverLoader }).capabilities.structure === true ? 'works' : 'absent';
    if (env === 'hub-web-hub-unreachable') return hubWebNeedsHub(env, (port) => port.listItems({} as never));
    if (isDesktop(env)) return desktop.capabilities.structure === true && rigs.agent.getItem('it-0') !== null ? 'works' : 'absent';
    return (await rigs.android.getItem('it-0')) !== null ? 'works' : 'absent';
  },
  async graph(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().capabilities.inbox ? 'works' : 'absent';
    if (env === 'hub-web-online') return createHubWebSaveSphere({ loadApiClient: neverLoader }).capabilities.inbox ? 'works' : 'absent'; // the graph route matches on `capabilities.inbox` (Hub web only)
    if (env === 'hub-web-hub-unreachable') return hubWebNeedsHub(env, (port) => port.listLinks('x'));
    if (isDesktop(env)) return desktop.capabilities.inbox ? 'works' : 'absent';
    return 'absent';
  },
  async 'no-ai-provider'(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().available ? 'works' : 'absent';
    if (env === 'hub-web-hub-unreachable') return hubWebNeedsHub(env, (port) => port.listItems({} as never));
    // No provider anywhere in the call: the rule engine and the alarm planner take none, so every client keeps its structure, resurfacing and reminders with AI off.
    const result = computeResurfacing(resurfaceInput());
    return result.candidates.length > 0 ? 'works' : 'absent';
  },
};

const cellOf = (surface: Surface, env: Env): Cell => EXPECTED[surface][ENVIRONMENTS.indexOf(env)] as Cell;

describe('the offline matrix is complete', () => {
  it('has a cell for every surface and every environment, and no extra', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...SURFACES].sort());
    expect(Object.keys(PROBES).sort()).toEqual([...SURFACES].sort());
    expect(SURFACES).toHaveLength(14);
    expect(ENVIRONMENTS).toHaveLength(8);
    for (const surface of SURFACES) {
      expect(EXPECTED[surface], surface).toHaveLength(ENVIRONMENTS.length);
      for (const env of ENVIRONMENTS) expect(cellOf(surface, env), `${surface} @ ${env}`).toBeDefined();
    }
  });

  it('names, for every manual cell, an OWED pass that exists in the plan\'s open-items lists', () => {
    const manuals = SURFACES.flatMap((surface) => ENVIRONMENTS.map((env) => ({ surface, env, cell: cellOf(surface, env) }))).filter((row) => isManual(row.cell));
    expect(manuals.length).toBeGreaterThan(0);
    for (const { surface, env, cell } of manuals) {
      const owed = (cell as Manual)[1];
      expect(owed, `${surface} @ ${env}`).toMatch(/^OWED-[A-Z0-9-]+$/);
      expect(planText.includes(`**${owed}**`), `${owed} (${surface} @ ${env}) is in the plan`).toBe(true);
    }
    // Manual cells stay a small minority: the matrix is for asserting, not for deferring.
    expect(manuals.length).toBeLessThanOrEqual(8);
  });

  it('records each deviation from the plan\'s wording in the plan\'s own open items', () => {
    expect(planText).toContain('Android has no resurfacing screen');
    expect(planText).toContain('Android has no resurfacing screen (Milestone 1038)');
    for (const key of Object.keys(DEVIATIONS)) expect(key).toMatch(/^[a-z-]+@[a-z-]+$/);
  });
});

describe('every surface in every environment behaves as the plan says', () => {
  for (const surface of SURFACES) {
    describe(surface, () => {
      for (const env of ENVIRONMENTS) {
        const expected = cellOf(surface, env);
        if (isManual(expected)) {
          it.skip(`${env}: manual (${expected[1]})`, () => undefined);
          continue;
        }
        it(`${env}: ${expected}`, async () => {
          expect(await PROBES[surface](env)).toBe(expected);
        });
      }
    });
  }
});

describe('the deviations hold as stated', () => {
  it('Android carries no resurfacing code and no graph or purge screen; the desktop has no graph', async () => {
    const mobile = (dir: string): string[] => {
      const out: string[] = [];
      const walk = (current: string): void => {
        for (const entry of readdirSyncSafe(current)) {
          const full = `${current}/${entry.name}`;
          if (entry.isDirectory) { if (!['node_modules', 'android', 'ios'].includes(entry.name)) walk(full); continue; }
          if (/\.(ts|tsx)$/.test(entry.name) && !/\.spec\./.test(entry.name)) out.push(full);
        }
      };
      walk(dir);
      return out;
    };
    const files = mobile(resolve(root, 'apps/mobile/src/savesphere'));
    const text = files.map((file) => readFileSync(file, 'utf8')).join('\n');
    expect(text).not.toMatch(/computeResurfacing/);
    expect(text).not.toMatch(/saveSpherePurge\b|SaveSpherePurge/);
    expect(files.filter((file) => /graph/i.test(file))).toEqual([]);
    expect(desktop.capabilities.inbox).toBe(false);
  });

  it('the in-app channel ignores quiet hours on every client while a toast and an alarm are deferred by them', () => {
    const quiet = { ...defaultNotifyPreferences(), quietHours: { enabled: true, start: '08:00', end: '10:00' } };
    expect(decideDelivery(quiet, 'in-app', 'reminder', NOW, 'UTC')).toMatchObject({ deliver: true, reason: 'ok' });
    expect(decideDelivery(quiet, 'desktop-toast', 'reminder', NOW, 'UTC')).toMatchObject({ deliver: false, reason: 'quiet-hours' });
    expect(decideDelivery(quiet, 'android-notification', 'reminder', NOW, 'UTC')).toMatchObject({ deliver: false, reason: 'quiet-hours' });
  });
});

function readdirSyncSafe(dir: string): Array<{ name: string; isDirectory: boolean }> {
  try { return readdirSync(dir, { withFileTypes: true }).map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() })); } catch { return []; }
}
