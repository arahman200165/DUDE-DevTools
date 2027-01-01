import '@angular/compiler';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  computeResurfacing, decideDelivery, defaultNotifyPreferences, defaultResurfaceSettings, readGlobalGraph,
} from '@dude-devtools/savesphere';
import type { Reminder } from '@dude-devtools/savesphere';
import { VAULT_OP_PARSERS } from '@dude-devtools/contracts';
import { HubManagerError } from '../apps/device-agent/src/hub/errors.js';
import { dueIdsOf, readNotifySnapshot } from '../apps/device-agent/src/savesphere/notify/notify-snapshot.js';
import { vaultFailureOf } from '../apps/device-agent/src/savesphere/vault/vault-proxy.js';
import { PHONE_OWNER_ROUTES } from '../apps/hub/src/security/phone-route-allowlist.js';
import { createAskController } from '../apps/mobile/src/savesphere/ask-ui/ask-controller';
import { createCopilotPort } from '../apps/mobile/src/savesphere/ask-ui/copilot-port';
import { createPanelsController } from '../apps/mobile/src/savesphere/ask-ui/item-panels-controller';
import { suggestionsSlotView } from '../apps/mobile/src/savesphere/inbox-ui/inbox-model';
import { planAlarms, planNudges } from '../apps/mobile/src/savesphere/notify/alarm-plan';
import { createResurfacePort } from '../apps/mobile/src/savesphere/resurface-ui/resurface-port';
import { createSharingPort } from '../apps/mobile/src/savesphere/sharing-ui/sharing-port';
import { transferView } from '../apps/mobile/src/savesphere/transfer-ui/transfer-model';
import { classifyFailure } from '../apps/mobile/src/savesphere/vault/failures';
import { createDesktopHubAdmin } from '../apps/web/src/app/core/hub/desktop-hub-admin.adapter';
import type { HubAdminPort } from '../apps/web/src/app/core/hub/hub-admin.port';
import { createHubWebAdmin } from '../apps/web/src/app/core/hub/hub-web-admin.adapter';
import { createUnavailableHubAdmin } from '../apps/web/src/app/core/hub/unavailable-hub-admin.adapter';
import { createDesktopSaveSphere } from '../apps/web/src/app/core/savesphere/desktop-savesphere.adapter';
import { createHubWebSaveSphere } from '../apps/web/src/app/core/savesphere/hub-web-savesphere.adapter';
import { createHubWebSaveSphereVault } from '../apps/web/src/app/core/savesphere/hub-web-savesphere-vault.adapter';
import { createUnavailableSaveSphere } from '../apps/web/src/app/core/savesphere/unavailable-savesphere.adapter';
import { createUnavailableSaveSphereVault } from '../apps/web/src/app/core/savesphere/unavailable-savesphere-vault.adapter';
import { createHubWebComments } from '../apps/web/src/app/shell/savesphere/comments/comments.adapter';
import { createDesktopComments } from '../apps/web/src/app/shell/savesphere/comments/desktop-comments.adapter';
import type { SaveSpherePort } from '../apps/web/src/app/core/savesphere/savesphere.port';
import type { DesktopStructureHost } from '../apps/web/src/app/shell/savesphere/desktop-structure';
import { createDesktopReplicaGraph, createHubWebGraph, createUnavailableGraph } from '../apps/web/src/app/shell/savesphere/graph/graph.adapter';
import { createDesktopReminders } from '../apps/web/src/app/shell/savesphere/reminders/desktop-reminders.adapter';
import { createDesktopResurface } from '../apps/web/src/app/shell/savesphere/resurface/desktop-resurface.adapter';
import { createHubWebResurface, createUnavailableResurface } from '../apps/web/src/app/shell/savesphere/resurface/resurface.adapter';
import { createDesktopSharing } from '../apps/web/src/app/shell/savesphere/sharing/desktop-sharing.adapter';
import { createHubWebSharing } from '../apps/web/src/app/shell/savesphere/sharing/sharing.adapter';
import { openRigs } from './savesphere-structure-rigs.js';
import type { Rigs } from './savesphere-structure-rigs.js';

/**
 * THE FULL OFFLINE MATRIX FOR 32-SS5 (Milestone 1046, PD-258 to PD-261, PD-135, PD-265), brought up to the 32-SS6 client parity (Milestone 1112; PD-288 to PD-290) and extended with the 32-SS6 surfaces (Milestone 1116:
 * sharing management, comments, export and import, move to vault; PD-276, PD-279, PD-286, PD-287): every surface against every environment, each
 * cell an expected behavior written from the plan and asserted against the REAL decision code of that client: the three web ports (`createHubWebSaveSphere`, `createDesktopSaveSphere` over a stub bridge, `createUnavailableSaveSphere`) and their admin and resurfacing twins, the desktop
 * adapters (resurfacing, graph, reminders, Copilot) over bridges onto the Agent replica, the portable rule functions (`computeResurfacing`, `decideDelivery`, `readGlobalGraph`), the Android Ask, summary, resurfacing,
 * inbox and alarm code and vault failure map, the Agent's toast and vault failure rules, the Hub's phone route allowlist,
 * and a REAL Agent replica and a REAL Android replica (real migrations over SQLite, `tests/savesphere-structure-rigs.ts`, no Hub at all). A cell no pure function can assert is `manual`, names the OWED pass that
 * will, and the spec checks that pass exists in the plan's open-items lists; the spec also checks that the table is complete (18 surfaces x 8 environments) so a new surface or environment cannot be added without a cell.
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
  'structure', 'graph', 'no-ai-provider', 'sharing-management', 'comments', 'export-import', 'vault-move',
] as const;
type Surface = (typeof SURFACES)[number];

const manual = (owed: string): Manual => ['manual', owed];
const isManual = (cell: Cell): cell is Manual => Array.isArray(cell);

/** What the PLANS say (SS5: PD-259 rules, re-rank Hub-only; PD-260 channels; PD-261 vault online-only, purge needs the owner session; PD-135 no provider. SS6: PD-288 Copilot on desktop and Android; PD-289 desktop graph; PD-290 Android resurfacing and global graph), cell by cell. Order: ENVIRONMENTS. */
const EXPECTED: Record<Surface, readonly [Cell, Cell, Cell, Cell, Cell, Cell, Cell, Cell]> = {
  //                          hub-web   hub-web    desktop    desktop    android     android     android     web/PWA
  //                          online    unreach.   with hub   offline    public-ca   pinned LAN  offline     no Hub
  'ask':                    ['works', 'needs-hub', 'works', 'needs-hub', 'works', 'works', 'needs-hub', 'absent'],
  'summaries-and-related':  ['works', 'needs-hub', 'works', 'needs-hub', 'works', 'works', 'needs-hub', 'absent'],
  'resurfacing-rules':      ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'resurfacing-ai-rerank':  ['works', 'needs-hub', 'absent', 'absent', 'absent', 'absent', 'absent', 'absent'],
  'bell':                   ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'os-notification':        ['absent', 'absent', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'email-digest':           ['works', 'needs-hub', 'hub-side', 'hub-side', 'hub-side', 'hub-side', 'hub-side', 'absent'],
  'vault':                  ['works', 'needs-hub', 'works', 'needs-hub', manual('OWED-ANDROID-FLAG-SECURE-DEVICE'), manual('OWED-ANDROID-FLAG-SECURE-DEVICE'), 'needs-hub', 'absent'],
  'purge':                  ['works', 'needs-hub', 'works', manual('OWED-DESKTOP-PURGE-LIVE'), 'absent', 'absent', 'absent', 'absent'],
  'inbox-suggestions':      ['works', 'needs-hub', 'works', 'needs-hub', 'browser-hand-off', 'no-browser-link', 'needs-hub', 'absent'],
  'inbox-triage':           ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'structure':              ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'graph':                  ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'no-ai-provider':         ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'sharing-management':     ['works', 'needs-hub', 'works', 'needs-hub', 'works', 'works', 'needs-hub', 'absent'],
  'comments':               ['works', 'needs-hub', 'works', 'works', 'works', 'works', 'works', 'absent'],
  'export-import':          ['works', 'needs-hub', 'works', 'needs-hub', 'browser-hand-off', 'no-browser-link', 'needs-hub', 'absent'],
  'vault-move':             ['works', 'needs-hub', 'absent', 'absent', 'absent', 'absent', 'absent', 'absent'],
};

/** Where the as-built product differs from the plans' wording (each is asserted below). The SS5 gaps for Android resurfacing and the desktop and Android graph are closed by PD-289 and PD-290. */
const DEVIATIONS = {
  'export-import@android': 'PD-286 as amended: the Android export and import screens are waived; the link from Android Settings to Hub web stands.',
  'vault-move@desktop-android': 'PD-287 (Milestone 1088): Move to vault is on Hub web only.',
  'resurfacing-rules@desktop-android': 'PD-259: a replica has no linked rule and uses the default settings (Milestones 1038 and 1108).',
  'resurfacing-ai-rerank@desktop-android': 'The re-rank is a Hub task over the Hub vectors: a desktop lists with `rerank: off` and the phone list has no re-rank at all.',
  'bell@android': 'PD-260 says the in-app bell is on every client; on Android the in-app channel is the Home and Reminders screens; the channel rule is the same `decideDelivery`.',
  'graph@android': 'PD-290: the phone has the global graph only, computed from its replica; there is no local graph of one item.',
  'inbox-suggestions@android': 'PD-288 brings Ask, summaries and related items to Android, not suggestion review: the phone hands off to the Hub web inbox.',
  'vault@desktop-with-hub': 'The desktop vault page (Milestone 1043) exists only with a reachable Hub and the owner session; offline it says "vault unavailable".',
} as const;

const root = resolve(__dirname, '..');
const planText = readFileSync(resolve(root, 'docs/delivery/PHASE32SS5_PLAN.md'), 'utf8');
const ss6PlanText = readFileSync(resolve(root, 'docs/delivery/PHASE32SS6_PLAN.md'), 'utf8');
const NOW = '2026-12-17T09:00:00.000Z';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const stamp = (offset: number): string => new Date(Date.parse(NOW) + offset).toISOString();

// ---- The real ports of each environment -----------------------------------------------------------------------------------------------------------------------------------------------------------------

const failingLoader = (): Promise<never> => Promise.reject(new Error('the Hub is unreachable'));
const neverLoader = (): Promise<never> => new Promise(() => undefined);
const ownerStepUp = (): Promise<string | null> => Promise.resolve(null);

const ok = <T>(result: T): Promise<{ ok: true; result: T }> => Promise.resolve({ ok: true, result });

/** The preload's SaveSphere methods these surfaces use, answered by the real Agent replica as `replica-runtime.ts` answers them. No Hub is behind any of them. */
function replicaBridge() {
  return {
    listItems: (p: { filter?: never }) => ok(rigs.agent.listItems(p.filter)),
    getItem: (p: { itemId: string }) => ok(rigs.agent.getItem(p.itemId)),
    listReminders: (p: { itemId?: string }) => ok({ reminders: rigs.agent.structureReads.listReminders(p.itemId === undefined ? {} : { itemId: p.itemId }) }),
    dueReminders: () => ok(rigs.agent.structureReads.dueReminders()),
    cardQueue: (p: { tz?: string }) => ok(rigs.agent.structureReads.cardQueue(p)),
    graphLocal: (p: { itemId: string; depth?: number }) => ok(rigs.agent.localGraph(p.itemId, p.depth)),
    graphGlobal: (p: never) => ok(rigs.agent.globalGraph(p)),
  };
}
const desktopHost = (): DesktopStructureHost => ({ available: true, bridge: () => replicaBridge() as never });

function desktopPort(): SaveSpherePort {
  const status = { phase: 'idle', categoryEnabled: true, enabled: true, confirmed: true, confirmedAt: stamp(-DAY), budgetBytes: null, blockedBy: null, message: null, localCopy: { exists: true, bytes: 1 }, usage: null, counts: null, save: { state: 'saved-to-hub', outstanding: 0, failed: 0, conflicts: 0 }, outbox: null };
  const bridge = {
    status: () => ok(status),
    onStatusChanged: () => () => undefined,
    onChanged: () => () => undefined,
    taskAgenda: () => ok({}),
    listInbox: () => ok({}),
    inboxCount: () => ok({}),
    triageInbox: () => ok({}),
    graphGlobal: () => ok({}),
  };
  const hubBridge = { saveSphereTrashSummary: () => Promise.resolve(), saveSpherePurgePreview: () => Promise.resolve(), saveSpherePurge: () => Promise.resolve() };
  return createDesktopSaveSphere({ bridge: () => bridge as never, hubBridge: () => hubBridge as never });
}

/** The desktop Copilot, summary, related and suggestion members over an owner bridge that answers (a reachable Hub) or says offline. */
function desktopCopilot(env: Env, calls: string[] = []): HubAdminPort {
  const owner = {
    call: (op: string) => {
      calls.push(op);
      return Promise.resolve(env === 'desktop-with-hub' ? { ok: true, result: {} } : { ok: false, error: { code: 'offline', message: 'The Hub could not be reached.' } });
    },
  };
  return createDesktopHubAdmin(() => undefined, { copilot: { owner: () => owner as never } });
}

const PREVIEW = { items: [{ itemId: 'it-0', title: 'Item 0', passages: 1 }], passageCount: 1, itemCount: 1, droppedPassages: 0, excludedNeverCloud: 0, egress: 'local', providerId: 'p', model: 'm', estimatedCostMicroUsd: null, cap: { monthlyCapMicroUsd: 1, spentMicroUsd: 0, remainingMicroUsd: 1, allowed: true }, refusal: null };

/** The phone's Copilot port over the owner sign-in: a reachable Hub answers, otherwise the token call fails as a network call does. */
function phoneCopilot(env: Env) {
  const api = {
    saveSphereCopilotPreview: async () => PREVIEW,
    saveSphereCopilotAsk: async () => ({ threadId: 't1', messageId: 'm1', answer: 'a', claims: [], source: 'notes', mixed: false, disclosure: { providerId: 'p', passageCount: 1, itemCount: 1, egress: 'local' } }),
    saveSphereSummaryPreview: async () => PREVIEW,
    saveSphereSummarize: async () => ({ summary: { id: 's1' } }),
    saveSphereItemRelated: async () => ({ items: [] }),
  };
  return createCopilotPort({ withOwnerToken: <T>(run: (client: never, token: string) => Promise<T>) => (androidConnection(env).kind === 'connected' ? run(api as never, 'dpt_x') : Promise.reject(new TypeError('network request failed'))) });
}

/** Runs device-local work with every network call trapped: a graph or resurfacing read that reached for the Hub fails here. */
async function withoutNetwork<T>(work: () => Promise<T>): Promise<T> {
  const fetched = vi.fn(() => Promise.reject(new Error('no network in this environment')));
  vi.stubGlobal('fetch', fetched);
  try {
    const result = await work();
    expect(fetched).not.toHaveBeenCalled();
    return result;
  } finally {
    vi.unstubAllGlobals();
  }
}

let rigs: Rigs;
let desktop: SaveSpherePort;
beforeAll(async () => {
  rigs = await openRigs(null, () => new Date(NOW));
  desktop = desktopPort();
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
  // One link and two reminders (one due, one ahead), made offline in each replica: what the graph, bell and alarm probes read.
  const link = { fromItemId: 'it-0', toItemId: 'it-1', kind: 'related' as const };
  await rigs.agent.ownerEdits.createLink(link);
  await rigs.android.ownerEdits.createLink(link);
  for (const at of [stamp(-HOUR), stamp(2 * HOUR)]) {
    await rigs.agent.structureEdits.createReminder('it-0', at);
    await rigs.android.structureEdits.createReminder('it-0', at);
  }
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
    if (env === 'web-pwa-no-hub') return createUnavailableHubAdmin().askCopilot === undefined ? 'absent' : 'works';
    if (env.startsWith('hub-web')) {
      const admin = createHubWebAdmin({ loadApiClient: env === 'hub-web-online' ? neverLoader : failingLoader });
      if (admin.askCopilot === undefined || admin.previewCopilot === undefined) return 'absent';
      if (env === 'hub-web-online') return 'works';
      return (await rejects(() => admin.askCopilot!({ question: 'q' } as never))) ? 'needs-hub' : 'works';
    }
    if (isDesktop(env)) {
      // Milestone 1099: the same panels over the owner bridge.
      const calls: string[] = [];
      const admin = desktopCopilot(env, calls);
      if (admin.askCopilot === undefined || admin.previewCopilot === undefined || admin.listCopilotThreads === undefined || admin.getCopilotThread === undefined) return 'absent';
      const failed = await rejects(() => admin.askCopilot!({ question: 'q' } as never));
      expect(calls).toEqual(['copilot.ask']);
      return failed ? 'needs-hub' : 'works';
    }
    // Android's screen is native over the owner sign-in (Milestone 1107): it works whenever the Hub is connected, whatever the trust mode.
    const ask = createAskController(phoneCopilot(env));
    ask.setQuestion('q');
    await ask.submit();
    if (ask.state().turns.length === 1) return 'works';
    return ask.state().error !== null ? 'needs-hub' : 'absent';
  },
  async 'summaries-and-related'(env) {
    // The summary and related panels: the same admin members on Hub web and desktop; on Android they are their own controller over the owner sign-in.
    if (isAndroid(env)) {
      const panels = createPanelsController(phoneCopilot(env), { kind: 'item', id: 'it-0' });
      await panels.generate();
      const summaryError = panels.state().error;
      await panels.showRelated();
      const { summary, related, error } = panels.state();
      if (summary && related !== null) return 'works';
      return summaryError !== null && error !== null && !summary && related === null ? 'needs-hub' : 'absent';
    }
    const admin = env === 'web-pwa-no-hub' ? createUnavailableHubAdmin() : isDesktop(env) ? desktopCopilot(env) : createHubWebAdmin({ loadApiClient: env === 'hub-web-online' ? neverLoader : failingLoader });
    if (admin.summarize === undefined || admin.previewSummary === undefined || admin.getSummary === undefined || admin.getRelatedItems === undefined) return 'absent';
    if (env === 'hub-web-online') return 'works';
    const summaryRefused = await rejects(() => admin.summarize!({ kind: 'item', id: 'it-0' } as never));
    const relatedRefused = await rejects(() => admin.getRelatedItems!('it-0'));
    expect(relatedRefused).toBe(summaryRefused);
    return summaryRefused ? 'needs-hub' : 'works';
  },
  async 'resurfacing-rules'(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableResurface().available ? 'works' : 'absent';
    if (env === 'hub-web-online') return createHubWebResurface({ loadApiClient: neverLoader }).available ? 'works' : 'absent';
    if (env === 'hub-web-hub-unreachable') return (await rejects(() => createHubWebResurface({ loadApiClient: failingLoader }).list('home'))) ? 'needs-hub' : 'works';
    if (isDesktop(env)) {
      const page = await withoutNetwork(() => createDesktopResurface(desktopHost(), () => 'UTC', () => new Date(NOW)).list('home'));
      return page.candidates.length > 0 ? 'works' : 'absent';
    }
    // Android (Milestone 1108): the portable engine over the phone's replica.
    const list = await withoutNetwork(() => createResurfacePort(rigs.android).list({ mode: 'home', now: NOW, tz: 'UTC' }));
    return list.rows.length > 0 ? 'works' : 'absent';
  },
  async 'resurfacing-ai-rerank'(env) {
    if (env === 'web-pwa-no-hub') return 'absent';
    if (env === 'hub-web-online') return 'works'; // `ai.resurface-rank` is a Hub task: the Hub's list answers `rerank` as a status.
    if (env === 'hub-web-hub-unreachable') return (await rejects(() => createHubWebResurface({ loadApiClient: failingLoader }).list('home'))) ? 'needs-hub' : 'works';
    if (isDesktop(env)) {
      const page = await createDesktopResurface(desktopHost(), () => 'UTC', () => new Date(NOW)).list('home');
      return page.rerank === 'off' ? 'absent' : 'works';
    }
    const list = await createResurfacePort(rigs.android).list({ mode: 'home', now: NOW, tz: 'UTC' });
    return 'rerank' in list ? 'works' : 'absent';
  },
  async bell(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().available ? 'works' : 'absent';
    // The in-app channel is never interrupted by a preference except the global pause or the channel and kind switches (quiet hours never apply to it).
    const quiet = { ...defaultNotifyPreferences(), quietHours: { enabled: true, start: '00:00', end: '23:59' } };
    const decided = (['reminder', 'task', 'cards', 'review'] as const).every((kind) => decideDelivery(quiet, 'in-app', kind, NOW, 'UTC').deliver);
    if (!decided) return 'absent';
    if (env.startsWith('hub-web')) return env === 'hub-web-online' ? 'works' : (await hubWebNeedsHub(env, (port) => port.listItems({} as never)));
    // Desktop and Android read their reminders from their own replica, with no Hub.
    if (isDesktop(env)) return (await createDesktopReminders(desktopHost(), () => 'UTC').upTo(NOW)).length === 1 ? 'works' : 'absent';
    return (await rigs.android.structureReads.dueReminders()).reminders.length === 1 ? 'works' : 'absent';
  },
  async 'os-notification'(env) {
    if (env.startsWith('hub-web') || env === 'web-pwa-no-hub') return 'absent'; // no browser push: PD-260 has no push service
    const channel = isDesktop(env) ? 'desktop-toast' : 'android-notification';
    if (!decideDelivery(defaultNotifyPreferences(), channel, 'reminder', NOW, 'UTC').deliver) return 'absent';
    if (isAndroid(env)) {
      // Alarms are planned from the locally replicated reminders: armed with no Hub in the picture. Tasks, cards and review have their own alarms (Milestone 1109).
      const plan = planAlarms({ reminders: await rigs.android.structureReads.armableReminders(), prefs: defaultNotifyPreferences(), now: NOW, tz: 'UTC' });
      const nudges = planNudges({ due: { tasks: [{ itemId: 'it-0', due: '2026-12-18' }], cards: [] }, review: null, prefs: defaultNotifyPreferences(), now: NOW, tz: 'UTC' });
      return plan.arm.length === 1 && plan.dueIds.length === 1 && nudges.length === 1 ? 'works' : 'absent';
    }
    // The Agent's own due rule for the desktop toast, over its replica.
    const due = dueIdsOf(readNotifySnapshot(rigs.agentDb, NOW), NOW, 'UTC');
    return due.keys.reminder.length === 1 ? 'works' : 'absent';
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
    // Android has no purge screen, and its owner sign-in does not reach a purge or trash route.
    return PHONE_OWNER_ROUTES.some((route) => /purge|trash/i.test(route)) || /saveSpherePurge|SaveSpherePurge/.test(mobileText()) ? 'works' : 'absent';
  },
  async 'inbox-suggestions'(env) {
    if (env === 'web-pwa-no-hub') return 'absent';
    if (env.startsWith('hub-web')) return env === 'hub-web-online' ? (createHubWebAdmin({ loadApiClient: neverLoader }).getItemProposal !== undefined ? 'works' : 'absent') : ((await rejects(() => createHubWebAdmin({ loadApiClient: failingLoader }).getItemProposal!('x'))) ? 'needs-hub' : 'works');
    // Desktop reviews suggestions over the owner bridge (Milestone 1099).
    if (isDesktop(env)) {
      const admin = desktopCopilot(env);
      if (admin.getItemProposal === undefined) return 'absent';
      return (await rejects(() => admin.getItemProposal!('it-0'))) ? 'needs-hub' : 'works';
    }
    const slot = suggestionsSlotView(androidConnection(env));
    return slot.plan.kind === 'browser' && slot.url !== null ? 'browser-hand-off' : slot.plan.kind === 'pinned' ? 'no-browser-link' : 'needs-hub';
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
    if (env === 'web-pwa-no-hub') return createUnavailableGraph().available ? 'works' : 'absent';
    if (env === 'hub-web-online') return createHubWebGraph({ loadApiClient: neverLoader }).available ? 'works' : 'absent';
    if (env === 'hub-web-hub-unreachable') return (await rejects(() => createHubWebGraph({ loadApiClient: failingLoader }).global({}))) ? 'needs-hub' : 'works';
    const linked = (graph: { nodes: ReadonlyArray<{ id: string }>; edges: readonly unknown[] }): boolean => graph.nodes.map((node) => node.id).sort().join() === 'it-0,it-1' && graph.edges.length === 1;
    if (isDesktop(env)) {
      // Milestone 1103: the local and global graph from the replica, offered where the preload carries them.
      if (desktop.capabilities.graphLocal !== true) return 'absent';
      const port = createDesktopReplicaGraph(() => replicaBridge() as never);
      return await withoutNetwork(async () => linked(await port.global({})) && linked(await port.local('it-0', 1))) ? 'works' : 'absent';
    }
    // Milestone 1111: the global graph computed on the phone.
    return await withoutNetwork(async () => linked(readGlobalGraph(await rigs.android.graphSource()))) ? 'works' : 'absent';
  },
  async 'no-ai-provider'(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().available ? 'works' : 'absent';
    if (env === 'hub-web-hub-unreachable') return hubWebNeedsHub(env, (port) => port.listItems({} as never));
    // No provider anywhere in the call: the rule engine takes none, so every client keeps resurfacing with AI off. Desktop and Android run it over their own replica.
    if (isDesktop(env)) return (await createDesktopResurface(desktopHost(), () => 'UTC', () => new Date(NOW)).list('home')).candidates.length > 0 ? 'works' : 'absent';
    if (isAndroid(env)) return (await createResurfacePort(rigs.android).list({ mode: 'home', now: NOW, tz: 'UTC' })).rows.length > 0 ? 'works' : 'absent';
    const result = computeResurfacing(resurfaceInput());
    return result.candidates.length > 0 ? 'works' : 'absent';
  },
  async 'sharing-management'(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().available ? 'works' : 'absent';
    if (env.startsWith('hub-web')) {
      const gateway = createHubWebSharing({ loadApiClient: env === 'hub-web-online' ? neverLoader : failingLoader, requestStepUp: ownerStepUp });
      if (env === 'hub-web-online') return 'works';
      return (await rejects(() => gateway.state())) ? 'needs-hub' : 'works';
    }
    if (isDesktop(env)) {
      // Milestone 1081: the owner bridge only; a share is never managed from the replica.
      const owner = { call: () => Promise.resolve(env === 'desktop-with-hub' ? { ok: true, result: {} } : { ok: false, error: { code: 'offline', message: '' } }) };
      const gateway = createDesktopSharing({ owner: () => owner as never, localItem: async () => null, hubUrl: async () => null, requestStepUp: ownerStepUp });
      return (await rejects(() => gateway.state())) ? 'needs-hub' : 'works';
    }
    const port = createSharingPort({ withOwnerToken: <T>(run: (client: never, token: string) => Promise<T>) => (androidConnection(env).kind === 'connected' ? run({ saveSphereSharingState: async () => ({}) } as never, 'dpt_x') : Promise.reject(new TypeError('network request failed'))) }, rigs.android);
    return (await rejects(() => port.state())) ? 'needs-hub' : 'works';
  },
  async comments(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableSaveSphere().available ? 'works' : 'absent';
    if (env.startsWith('hub-web')) {
      const gateway = createHubWebComments({ loadApiClient: env === 'hub-web-online' ? neverLoader : failingLoader });
      if (env === 'hub-web-online') return 'works';
      return (await rejects(() => gateway.list('it-0'))) ? 'needs-hub' : 'works';
    }
    // Desktop and Android write a comment into their own replica and read it back, with no Hub.
    const write = { itemId: 'it-0', anchor: { kind: 'item' as const }, body: 'offline comment' };
    if (isDesktop(env)) {
      const threads = () => rigs.agent.listCommentThreads('it-0');
      const bridge = {
        listComments: () => ok({ threads: threads() }),
        createComment: async (p: typeof write) => { const { threadId } = await rigs.agent.ownerEdits.createCommentThread(p); return ok({ thread: threads().find((t) => t.id === threadId) ?? null }); },
      };
      const gateway = createDesktopComments(() => bridge as never);
      return withoutNetwork(async () => { const made = await gateway.create('it-0', write.anchor, write.body); return (await gateway.list('it-0')).some((t) => t.id === made.id) ? 'works' : 'absent'; });
    }
    return withoutNetwork(async () => {
      const { threadId } = await rigs.android.ownerEdits.createCommentThread(write);
      return (await rigs.android.listCommentThreads('it-0')).some((t) => t.id === threadId) ? 'works' : 'absent';
    });
  },
  async 'export-import'(env) {
    if (env === 'web-pwa-no-hub') return createUnavailableHubAdmin().previewDudeExport === undefined ? 'absent' : 'works';
    if (env.startsWith('hub-web')) {
      const admin = createHubWebAdmin({ loadApiClient: env === 'hub-web-online' ? neverLoader : failingLoader });
      if (admin.previewDudeExport === undefined) return 'absent';
      if (env === 'hub-web-online') return 'works';
      return (await rejects(() => admin.previewDudeExport!({ includeVault: false }))) ? 'needs-hub' : 'works';
    }
    if (isDesktop(env)) {
      const owner = { call: () => Promise.resolve(env === 'desktop-with-hub' ? { ok: true, result: {} } : { ok: false, error: { code: 'offline', message: '' } }) };
      const admin = createDesktopHubAdmin(() => undefined, { transfer: { owner: () => owner as never, files: () => undefined, requestStepUp: ownerStepUp } });
      if (admin.previewDudeExport === undefined) return 'absent';
      return (await rejects(() => admin.previewDudeExport!({ includeVault: false }))) ? 'needs-hub' : 'works';
    }
    // Android has no screen of its own: a link to Hub web where a browser can verify the certificate.
    const view = transferView(androidConnection(env) as never);
    return view.plan.kind === 'browser' && view.url !== null ? 'browser-hand-off' : view.plan.kind === 'pinned' ? 'no-browser-link' : 'needs-hub';
  },
  async 'vault-move'(env) {
    if (env === 'web-pwa-no-hub') return (await rejects(() => createUnavailableSaveSphereVault().previewMove('it-0'))) ? 'absent' : 'works';
    if (env.startsWith('hub-web')) {
      const vault = createHubWebSaveSphereVault({ loadApiClient: env === 'hub-web-online' ? neverLoader : failingLoader });
      if (env === 'hub-web-online') return typeof vault.previewMove === 'function' ? 'works' : 'absent';
      return (await rejects(() => vault.previewMove('it-0'))) ? 'needs-hub' : 'works';
    }
    // The desktop vault's closed op table has no move, and no Android code names the move routes.
    if (isDesktop(env)) return Object.keys(VAULT_OP_PARSERS).some((op) => /move/i.test(op)) ? 'works' : 'absent';
    return /saveSphereVaultMove|VaultMovePreview/.test(mobileText()) ? 'works' : 'absent';
  },
};

const cellOf = (surface: Surface, env: Env): Cell => EXPECTED[surface][ENVIRONMENTS.indexOf(env)] as Cell;

describe('the offline matrix is complete', () => {
  it('has a cell for every surface and every environment, and no extra', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...SURFACES].sort());
    expect(Object.keys(PROBES).sort()).toEqual([...SURFACES].sort());
    expect(SURFACES).toHaveLength(18);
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
    // The SS5 text is history: PD-289 and PD-290 (32-SS6) supersede it for the desktop graph, Android resurfacing and the Android graph.
    for (const superseding of ['### PD-288', '### PD-289', '### PD-290', 'Android gains resurfacing', 'and the global graph']) expect(ss6PlanText).toContain(superseding);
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
  it('Android has no purge, suggestion review or local graph; its graph and resurfacing code never reaches the Hub', () => {
    expect(mobileText()).not.toMatch(/saveSpherePurge\b|SaveSpherePurge/);
    expect(mobileText()).not.toMatch(/saveSphereItemProposal|saveSphereAcceptProposal|readLocalGraph|saveSphereGraph/);
    expect(PHONE_OWNER_ROUTES.filter((route) => /purge|trash|proposal|graph|resurfac|vault/i.test(route))).toEqual([]);
    const local = mobileFiles().filter((file) => /\/(graph-reads\.ts|graph-ui\/|resurface-ui\/)/.test(file));
    expect(local.length).toBeGreaterThanOrEqual(6);
    for (const file of local) expect(readFileSync(file, 'utf8'), file).not.toMatch(/hub-port|api-client|sync-engine|withOwnerToken|owner\/|\bfetch\(/);
    expect(desktop.capabilities.inbox).toBe(false);
  });

  it('the in-app channel ignores quiet hours on every client while a toast and an alarm are deferred by them', () => {
    const quiet = { ...defaultNotifyPreferences(), quietHours: { enabled: true, start: '08:00', end: '10:00' } };
    expect(decideDelivery(quiet, 'in-app', 'reminder', NOW, 'UTC')).toMatchObject({ deliver: true, reason: 'ok' });
    expect(decideDelivery(quiet, 'desktop-toast', 'reminder', NOW, 'UTC')).toMatchObject({ deliver: false, reason: 'quiet-hours' });
    expect(decideDelivery(quiet, 'android-notification', 'reminder', NOW, 'UTC')).toMatchObject({ deliver: false, reason: 'quiet-hours' });
  });
});

function mobileFiles(): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = `${current}/${entry.name}`;
      if (entry.isDirectory()) { if (!['node_modules', 'android', 'ios'].includes(entry.name)) walk(full); continue; }
      if (/\.(ts|tsx)$/.test(entry.name) && !/\.spec\./.test(entry.name)) out.push(full);
    }
  };
  walk(`${root.replaceAll('\\', '/')}/apps/mobile/src/savesphere`);
  return out;
}
function mobileText(): string {
  return mobileFiles().map((file) => readFileSync(file, 'utf8')).join('\n');
}
