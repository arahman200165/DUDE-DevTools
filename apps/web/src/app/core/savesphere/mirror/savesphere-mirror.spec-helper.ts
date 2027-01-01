import { TestBed } from '@angular/core/testing';
import type {
  DesktopHubResult, DesktopMirrorAttentionRow, DesktopMirrorGrantPreview, DesktopMirrorGrantStatus, DesktopMirrorInitialBatch, DesktopMirrorPushPayload, DesktopMirrorPushResult, DesktopMirrorScope, DesktopMirrorStatus,
} from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SaveSphereLocalCollection } from '@dude-devtools/contracts';
import { vi } from 'vitest';
import { PLATFORM_BRIDGE } from '../../platform/platform-bridge.adapter';

const NOW_ISO = '2026-12-09T10:00:00.000Z';

export const mirrorPreview = (over: Partial<DesktopMirrorGrantPreview> = {}): DesktopMirrorGrantPreview => ({
  token: 'tok-1', expiresAt: '2099-01-01T00:00:00Z', folderName: 'vault', change: false, scope: { all: true }, notebookCount: 2, notebookNames: ['Work', 'Home'], files: 7, notes: 6, bookmarks: 1,
  fileItems: 0, collisions: 0, collisionsChecked: 7, lengthenedNames: 0, flattened: 0, samples: ['Work/a.md', 'Home/b.md'], truncated: false, consequence: 'filesystem-write', ...over,
});

export const mirrorGrant = (over: Partial<DesktopMirrorGrantStatus> = {}): DesktopMirrorGrantStatus => ({
  grantId: 'g1', folderName: 'vault', scope: { all: true }, grantedAt: NOW_ISO, phase: 'idle', folderAvailable: true, written: 4, needsAttention: 0, recycled: 0, released: 0, gone: 0, conflicts: 0, tooLarge: 0,
  incoming: { phase: 'watching', pending: 0, lastScanAt: NOW_ISO, progress: null, lastError: null }, lastWrittenAt: NOW_ISO,
  initialSync: { done: true, processed: 4, total: 4 }, workDevice: false, lastError: null, ...over,
});

export const collectionRow = (id: string, name: string, over: Partial<SaveSphereLocalCollection> = {}): SaveSphereLocalCollection => ({
  id, kind: 'notebook', name, parentId: null, sort: 0, revision: 1, createdAt: NOW_ISO, updatedAt: NOW_ISO, trashedAt: null, ...over,
});

const ok = <T>(result: T): DesktopHubResult<T> => ({ ok: true, result });
const fail = (code: string, message = 'main process text'): DesktopHubResult<never> => ({ ok: false, error: { code, message } });
const lastSegment = (path: string): string => path.split(/[\\/]/).filter((part) => part.length > 0).at(-1) ?? path;

export interface FakeMirrorOptions {
  readonly grants?: readonly DesktopMirrorGrantStatus[];
  /** The clock the tokens expire by (default `Date.now`, so fake timers drive it). */
  readonly now?: () => number;
}

/**
 * A stateful in-memory `DesktopMirrorBridge` for specs (32-SS3, Milestone 919 part B). It follows the contract where a screen can see it: `preview` counts and writes nothing and issues a single-use token
 * that expires after 60 seconds; `confirm` spends the token (a spent, expired or unknown one answers `confirmation-required`) and creates the grant, or changes the notebooks of the grant with the same
 * folder name; `revoke` removes a grant (`not-found` if it is gone); every call is recorded; `emitStatus` pushes the same event main does. Each method is a `vi.fn`, so a spec can override one answer.
 */
export function fakeMirrorBridge(options: FakeMirrorOptions = {}) {
  const now = options.now ?? Date.now;
  const state = { grants: [...(options.grants ?? [])], nextToken: 1, nextGrant: 2 };
  const tokens = new Map<string, { rootPath: string; scope: DesktopMirrorScope; expiresAt: number }>();
  const listeners = new Set<(status: DesktopMirrorStatus) => void>();
  const readyListeners = new Set<() => void>();
  const calls: Array<{ method: string; params: unknown }> = [];
  const snapshot = (): DesktopMirrorStatus => ({ grants: state.grants.map((grant) => ({ ...grant })) });
  const emit = (): void => { for (const listener of [...listeners]) listener(snapshot()); };

  const bridge = {
    calls,
    state,
    tokens,
    status: vi.fn(async (): Promise<DesktopHubResult<DesktopMirrorStatus>> => { calls.push({ method: 'status', params: undefined }); return ok(snapshot()); }),
    preview: vi.fn(async (params: { rootPath: string; scope: DesktopMirrorScope }): Promise<DesktopHubResult<DesktopMirrorGrantPreview>> => {
      calls.push({ method: 'preview', params });
      if (params.scope.all !== true && params.scope.notebookIds.length === 0) return fail('bad-request');
      const token = `tok-${state.nextToken++}`;
      tokens.set(token, { rootPath: params.rootPath, scope: params.scope, expiresAt: now() + 60_000 });
      const name = lastSegment(params.rootPath);
      return ok(mirrorPreview({ token, folderName: name, change: state.grants.some((grant) => grant.folderName === name), scope: params.scope, notebookCount: params.scope.all === true ? 2 : params.scope.notebookIds.length }));
    }),
    confirm: vi.fn(async (params: { token: string }): Promise<DesktopHubResult<DesktopMirrorStatus>> => {
      calls.push({ method: 'confirm', params });
      const held = tokens.get(params.token);
      tokens.delete(params.token);
      if (held === undefined || held.expiresAt <= now()) return fail('confirmation-required');
      const name = lastSegment(held.rootPath);
      const existing = state.grants.find((grant) => grant.folderName === name);
      if (existing !== undefined) state.grants = state.grants.map((grant) => (grant === existing ? { ...grant, scope: held.scope } : grant));
      else state.grants.push(mirrorGrant({ grantId: `g${state.nextGrant++}`, folderName: name, scope: held.scope, phase: 'catching-up', initialSync: { done: false, processed: 0, total: null }, written: 0, lastWrittenAt: null }));
      emit();
      return ok(snapshot());
    }),
    revoke: vi.fn(async (params: { grantId: string }): Promise<DesktopHubResult<DesktopMirrorStatus>> => {
      calls.push({ method: 'revoke', params });
      if (!state.grants.some((grant) => grant.grantId === params.grantId)) return fail('not-found');
      state.grants = state.grants.filter((grant) => grant.grantId !== params.grantId);
      emit();
      return ok(snapshot());
    }),
    pushItem: vi.fn(async (payload: DesktopMirrorPushPayload): Promise<DesktopHubResult<DesktopMirrorPushResult>> => {
      calls.push({ method: 'pushItem', params: payload });
      return ok({ grants: state.grants.map((grant) => ({ grantId: grant.grantId, outcome: 'written' as const })) });
    }),
    initialSync: vi.fn(async (params: { grantId: string; completedThrough?: string; limit?: number; restart?: boolean }): Promise<DesktopHubResult<DesktopMirrorInitialBatch>> => {
      calls.push({ method: 'initialSync', params });
      return ok({ itemIds: [], processed: 0, total: 0, done: true });
    }),
    takeIncoming: vi.fn(async (params?: { limit?: number }) => { calls.push({ method: 'takeIncoming', params }); return ok({ events: [], remaining: 0 }); }),
    resolveIncoming: vi.fn(async (params: unknown) => { calls.push({ method: 'resolveIncoming', params }); return ok({ ok: true as const }); }),
    listAttention: vi.fn(async (params: { grantId: string; limit?: number }): Promise<DesktopHubResult<{ entries: readonly DesktopMirrorAttentionRow[]; total: number }>> => { calls.push({ method: 'listAttention', params }); return ok({ entries: [], total: 0 }); }),
    showConflict: vi.fn(async (params: { grantId: string; itemId: string }) => { calls.push({ method: 'showConflict', params }); return ok({ shown: true }); }),
    onIncomingReady: vi.fn((callback: () => void): (() => void) => { readyListeners.add(callback); return () => { readyListeners.delete(callback); }; }),
    /** Pings every incoming subscriber, as main does when events are waiting. */
    emitIncomingReady: (): void => { for (const listener of [...readyListeners]) listener(); },
    onStatusChanged: vi.fn((callback: (status: DesktopMirrorStatus) => void): (() => void) => { listeners.add(callback); return () => { listeners.delete(callback); }; }),
    /** Pushes the current grants to every subscriber, as main does after any change. */
    emitStatus: emit,
    get listenerCount(): number { return listeners.size; },
    callsOf: (method: string): Array<{ method: string; params: unknown }> => calls.filter((call) => call.method === method),
  };
  return bridge;
}

export type FakeMirrorBridge = ReturnType<typeof fakeMirrorBridge>;

export interface ProvideMirrorOptions {
  readonly mirror?: FakeMirrorBridge;
  readonly pick?: unknown;
  /** The notebooks the replica lists; `'fail'` makes the replica unavailable; `'absent'` leaves out `window.dude.savesphere` altogether. */
  readonly collections?: readonly SaveSphereLocalCollection[] | 'fail' | 'absent';
  /** A build without the mirror bridge (`false`) or without the folder picker (`'no-fs'`). */
  readonly present?: boolean | 'no-fs';
}

/** A desktop bridge with `fs.pickDirectory`, the fake `savesphereMirror` and a replica that lists notebooks. */
export function provideMirrorBridge(options: ProvideMirrorOptions = {}) {
  const mirror = options.mirror ?? fakeMirrorBridge();
  const collections = options.collections ?? [collectionRow('c1', 'Work'), collectionRow('c2', 'Home'), collectionRow('c3', 'Old', { trashedAt: NOW_ISO }), collectionRow('c4', 'A collection', { kind: 'collection' })];
  const replica = {
    listCollections: vi.fn(async () => (collections === 'fail' ? fail('unavailable') : ok([...collections as readonly SaveSphereLocalCollection[]]))),
  };
  const fs = { pickDirectory: vi.fn((options.pick as never) ?? (async () => ({ canceled: false, rootPath: 'C:\\notes\\vault', rootName: 'vault' }))) };
  const bridge = {
    ...(options.present === 'no-fs' ? {} : { fs }),
    savesphereMirror: mirror,
    ...(collections === 'absent' ? {} : { savesphere: replica }),
  };
  TestBed.configureTestingModule({ providers: [{ provide: PLATFORM_BRIDGE, useValue: { get: () => (options.present === false ? undefined : bridge) } }] });
  return { bridge, mirror, fs, replica };
}
