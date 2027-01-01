import { BrowserWindow, app, ipcMain, powerMonitor, shell } from 'electron';
import { hostname } from 'node:os';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { DesktopMirrorStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { isTrustedSender } from '../ipc-sender';
import { isRootGranted } from '../fs-grants';
import { trashToRecycleBin } from '../fs-mutation';
import { createAgentMirrorAttachments, createAgentMirrorJournal, createAgentMirrorLibrary, createMirrorGrantStore } from './agent-mirror-port';
import { createMirrorEngine } from './mirror-engine';
import { createMirrorIncoming } from './mirror-incoming';
import { createMirrorIncomingService } from './mirror-incoming-service';
import type { MirrorIncomingService } from './mirror-incoming-service';
import { watchMirrorFolder } from './mirror-watcher';
import type { MirrorWatchHandle } from './mirror-watcher';
import type { MirrorGrant } from './mirror-ports';
import { createNodeMirrorFs } from './mirror-fs';
import { MirrorServiceError, MIRROR_SERVICE_MESSAGES, createMirrorService } from './mirror-service';
import type { MirrorService } from './mirror-service';
import { parseAttentionParams, parseConfirmParams, parseIncomingResult, parseInitialSyncParams, parsePreviewParams, parsePushPayload, parseRevokeParams, parseShowConflictParams, parseTakeParams } from './mirror-validation';

/**
 * `window.dude.savesphereMirror` (32-SS3, Milestone 919 part B; PD-195): the Markdown mirror's IPC surface. Every channel is sender-checked (`isTrustedSender`: only the app window's top frame), takes
 * exactly the arguments listed here and validates them strictly (`mirror-validation.ts`) before anything runs. Results are `{ ok, result | error: { code, message } }` with closed codes and fixed
 * sentences: no path, no content and no stack ever crosses. `preview` and `confirm` are the two steps of the standing grant (the token is bound to the calling window and expires in 60 seconds).
 */
export const MIRROR_CHANNELS = {
  status: 'dude:savesphereMirror:status',
  preview: 'dude:savesphereMirror:preview',
  confirm: 'dude:savesphereMirror:confirm',
  revoke: 'dude:savesphereMirror:revoke',
  pushItem: 'dude:savesphereMirror:pushItem',
  initialSync: 'dude:savesphereMirror:initialSync',
  statusChanged: 'dude:savesphereMirror:statusChanged',
  takeIncoming: 'dude:savesphereMirror:takeIncoming',
  resolveIncoming: 'dude:savesphereMirror:resolveIncoming',
  listAttention: 'dude:savesphereMirror:listAttention',
  showConflict: 'dude:savesphereMirror:showConflict',
  incomingReady: 'dude:savesphereMirror:incomingReady',
} as const;

type Envelope<T> = { readonly ok: true; readonly result: T } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
const FORBIDDEN: Envelope<never> = { ok: false, error: { code: 'forbidden', message: MIRROR_SERVICE_MESSAGES.forbidden } };
const BAD: Envelope<never> = { ok: false, error: { code: 'bad-request', message: MIRROR_SERVICE_MESSAGES['bad-request'] } };

export async function mirrorEnvelope<T>(work: () => Promise<T>): Promise<Envelope<T>> {
  try {
    return { ok: true, result: await work() };
  } catch (error) {
    if (error instanceof MirrorServiceError) return { ok: false, error: { code: error.code, message: error.message } };
    return { ok: false, error: { code: 'unavailable', message: MIRROR_SERVICE_MESSAGES.unavailable } };
  }
}

/** The handlers over a service (exported so the bridge spec can drive them without Electron). `ownerId` is the calling window's `webContents.id`. */
/** How often the journal is checked for removed items. */
export const MIRROR_SWEEP_MS = 30_000;

export function createMirrorHandlers(service: MirrorService, incoming?: Pick<MirrorIncomingService, 'take' | 'resolve'>, reveal?: (absolutePath: string) => void) {
  return {
    takeIncoming: (args: readonly unknown[]) => { const p = args.length <= 1 ? parseTakeParams(args[0]) : null; return p === null || incoming === undefined ? Promise.resolve(BAD) : mirrorEnvelope(() => incoming.take(p.limit)); },
    resolveIncoming: (args: readonly unknown[]) => { const p = args.length === 1 ? parseIncomingResult(args[0]) : null; return p === null || incoming === undefined ? Promise.resolve(BAD) : mirrorEnvelope(async () => { await incoming.resolve(p); return { ok: true as const }; }); },
    listAttention: (args: readonly unknown[]) => { const p = args.length === 1 ? parseAttentionParams(args[0]) : null; return p === null ? Promise.resolve(BAD) : mirrorEnvelope(() => service.attention(p.grantId, p.limit)); },
    showConflict: (args: readonly unknown[]) => {
      const p = args.length === 1 ? parseShowConflictParams(args[0]) : null;
      return p === null ? Promise.resolve(BAD) : mirrorEnvelope(async () => { const path = await service.conflictFile(p.grantId, p.itemId); if (path !== null) reveal?.(path); return { shown: path !== null }; });
    },
    status: (args: readonly unknown[]): Promise<Envelope<DesktopMirrorStatus>> => (args.length === 0 ? mirrorEnvelope(() => service.status()) : Promise.resolve(BAD)),
    preview: (ownerId: number, args: readonly unknown[]) => { const p = args.length === 1 ? parsePreviewParams(args[0]) : null; return p === null ? Promise.resolve(BAD) : mirrorEnvelope(() => service.preview(ownerId, p)); },
    confirm: (ownerId: number, args: readonly unknown[]) => { const p = args.length === 1 ? parseConfirmParams(args[0]) : null; return p === null ? Promise.resolve(BAD) : mirrorEnvelope(() => service.confirm(ownerId, p.token)); },
    revoke: (args: readonly unknown[]) => { const p = args.length === 1 ? parseRevokeParams(args[0]) : null; return p === null ? Promise.resolve(BAD) : mirrorEnvelope(() => service.revoke(p.grantId)); },
    pushItem: (args: readonly unknown[]) => { const p = args.length === 1 ? parsePushPayload(args[0]) : null; return p === null ? Promise.resolve(BAD) : mirrorEnvelope(() => service.push(p)); },
    initialSync: (args: readonly unknown[]) => { const p = args.length === 1 ? parseInitialSyncParams(args[0]) : null; return p === null ? Promise.resolve(BAD) : mirrorEnvelope(() => service.initialSync(p)); },
  };
}

const sanitizeLabel = (value: string): string => value.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'device';

export function registerMirrorHandlers(window: BrowserWindow): void {
  const journal = createAgentMirrorJournal();
  const fs = createNodeMirrorFs();
  const engine = createMirrorEngine({
    fs, journal, trash: { moveToRecycleBin: trashToRecycleBin }, attachments: createAgentMirrorAttachments(),
    sha256Hex: (bytes) => createHash('sha256').update(bytes).digest('hex'), now: () => Date.now(), deviceLabel: sanitizeLabel(hostname()),
  });
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  const service = createMirrorService({
    engine, journal, library: createAgentMirrorLibrary(), grants: createMirrorGrantStore(), fs,
    isRootGranted: (path) => isRootGranted(path),
    forbiddenRoots: () => [app.getPath('userData'), join(app.getPath('appData'), 'DUDE-DevTools')],
    onChange: () => {
      if (statusTimer !== null) return; // coalesced: a scan reports progress very often
      statusTimer = setTimeout(() => { statusTimer = null; broadcastStatus(); }, 250);
    },
  });
  const broadcastStatus = (): void => {
      if (window.isDestroyed() || window.webContents.isDestroyed()) return;
      void service.status().then((status) => { if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(MIRROR_CHANNELS.statusChanged, status); }).catch(() => undefined);
  };
  // ---- the incoming side (Milestone 920): a watcher per grant, a catch-up scan at every start, wake from sleep and overflow
  const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
  const sendReady = (): void => { if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(MIRROR_CHANNELS.incomingReady); };
  const watchers = new Map<string, MirrorWatchHandle>();
  let incomingService: MirrorIncomingService;
  const incoming = createMirrorIncoming({
    fs, journal, engine, sha256Hex, now: () => Date.now(),
    emit: (grant, draft) => incomingService.emit(grant, draft), hasPending: (grantId, itemId) => incomingService.hasPending(grantId, itemId), noteTooLarge: (grantId, path) => incomingService.noteTooLarge(grantId, path),
  });
  incomingService = createMirrorIncomingService({ incoming, fs, exclusive: (grantId, work) => service.exclusive(grantId, work), onReady: sendReady, onChange: () => service.notifyStatus() });
  const startWatch = (grant: MirrorGrant): void => {
    watchers.get(grant.id)?.close();
    const handle = watchMirrorFolder(grant.root, (rel) => incomingService.notifyChange(grant.id, rel), () => incomingService.rescan(grant.id), () => { watchers.delete(grant.id); });
    if (handle !== null) watchers.set(grant.id, handle); else watchers.delete(grant.id);
  };
  service.setIncoming({
    attach: (grant) => { incomingService.attach(grant); startWatch(grant); },
    detach: (grantId) => { watchers.get(grantId)?.close(); watchers.delete(grantId); incomingService.detach(grantId); },
    status: (grantId) => incomingService.status(grantId),
  });
  void service.startIncoming().catch(() => undefined);
  // Copies of items moved to the vault or permanently removed are deleted at start (what happened while the app was closed) and then as the replica learns of them.
  const sweep = (): void => { void service.sweepRemoved().catch(() => undefined); };
  sweep();
  const sweepTimer = setInterval(sweep, MIRROR_SWEEP_MS);

  powerMonitor.on('resume', () => { void service.grantsSnapshot().then((grants) => { for (const grant of grants) { startWatch(grant); incomingService.rescan(grant.id); } }).catch(() => undefined); });
  app.on('before-quit', () => { clearInterval(sweepTimer); for (const handle of watchers.values()) handle.close(); watchers.clear(); incomingService.stopAll(); });
  const handlers = createMirrorHandlers(service, incomingService, (absolute) => shell.showItemInFolder(absolute));
  ipcMain.handle(MIRROR_CHANNELS.status, (event, ...args: unknown[]) => (isTrustedSender(event) ? handlers.status(args) : Promise.resolve(FORBIDDEN)));
  ipcMain.handle(MIRROR_CHANNELS.preview, (event, ...args: unknown[]) => (isTrustedSender(event) ? handlers.preview(event.sender.id, args) : Promise.resolve(FORBIDDEN)));
  ipcMain.handle(MIRROR_CHANNELS.confirm, (event, ...args: unknown[]) => (isTrustedSender(event) ? handlers.confirm(event.sender.id, args) : Promise.resolve(FORBIDDEN)));
  ipcMain.handle(MIRROR_CHANNELS.revoke, (event, ...args: unknown[]) => (isTrustedSender(event) ? handlers.revoke(args) : Promise.resolve(FORBIDDEN)));
  ipcMain.handle(MIRROR_CHANNELS.pushItem, (event, ...args: unknown[]) => (isTrustedSender(event) ? handlers.pushItem(args) : Promise.resolve(FORBIDDEN)));
  ipcMain.handle(MIRROR_CHANNELS.initialSync, (event, ...args: unknown[]) => (isTrustedSender(event) ? handlers.initialSync(args) : Promise.resolve(FORBIDDEN)));
  ipcMain.handle(MIRROR_CHANNELS.takeIncoming, (event, ...args: unknown[]) => (isTrustedSender(event) ? handlers.takeIncoming(args) : Promise.resolve(FORBIDDEN)));
  ipcMain.handle(MIRROR_CHANNELS.resolveIncoming, (event, ...args: unknown[]) => (isTrustedSender(event) ? handlers.resolveIncoming(args) : Promise.resolve(FORBIDDEN)));
  ipcMain.handle(MIRROR_CHANNELS.listAttention, (event, ...args: unknown[]) => (isTrustedSender(event) ? handlers.listAttention(args) : Promise.resolve(FORBIDDEN)));
  ipcMain.handle(MIRROR_CHANNELS.showConflict, (event, ...args: unknown[]) => (isTrustedSender(event) ? handlers.showConflict(args) : Promise.resolve(FORBIDDEN)));
}
