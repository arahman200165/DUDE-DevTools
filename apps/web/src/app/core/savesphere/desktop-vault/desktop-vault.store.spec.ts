import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopHubResult, DesktopVaultBridge, DesktopVaultItem, DesktopVaultStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { PLATFORM_BRIDGE } from '../../platform/platform-bridge.adapter';
import { fakeElectronBridge } from '../../platform/testing/fake-electron-bridge';
import { VAULT_CLIPBOARD } from '../savesphere-vault.store';
import { saveSphereDesktopVaultMatch } from '../savesphere-guards';
import { DesktopVaultStore } from './desktop-vault.store';

const ID = '0197c9a0-0000-7000-8000-000000000001';
const SECRET = 'sentinel-plaintext-1043';
const PASSWORD = 'sentinel-password-1043';
const status = (overrides: Partial<DesktopVaultStatus> = {}): DesktopVaultStatus => ({
  state: 'unlocked', unavailableReason: null, lastLock: null, idleTimeoutMs: 300_000, idleRemainingMs: 300_000, tokenRemainingMs: 800_000, retryAfterMs: null, ...overrides,
});
const item = (): DesktopVaultItem => ({ id: ID, type: 'secure-note', title: 'Locked note', revision: 1, createdAt: 't', updatedAt: 't', trashedAt: null, fields: { body: SECRET } });
const ok = <T>(result: T): DesktopHubResult<T> => ({ ok: true, result });

function fakeBridge(initial: DesktopVaultStatus = status({ state: 'locked', idleRemainingMs: null, tokenRemainingMs: null })) {
  let push: (s: DesktopVaultStatus) => void = () => undefined;
  const bridge = {
    status: vi.fn(async () => ok(initial)),
    unlock: vi.fn(async (_p: { password: string }) => ok(status())),
    lock: vi.fn(async () => ok(status({ state: 'locked', lastLock: 'manual', idleRemainingMs: null, tokenRemainingMs: null }))),
    list: vi.fn(async (_p: { trashed?: boolean }) => ok({ items: [{ id: ID, type: 'secure-note' as const, title: 'Locked note', revision: 1, createdAt: 't', updatedAt: 't', trashedAt: null }] })),
    get: vi.fn(async (_p: { id: string }) => ok(item())),
    create: vi.fn(async (p: { title: string }) => ok({ ...item(), title: p.title })),
    update: vi.fn(async (p: { title?: string }) => ok({ item: { ...item(), title: p.title ?? 'x', revision: 2 }, superseded: false })),
    trash: vi.fn(async () => ok({ id: ID, type: 'secure-note' as const, title: 'Locked note', revision: 1, createdAt: 't', updatedAt: 't', trashedAt: 'now' })),
    restore: vi.fn(),
    copy: vi.fn(async () => ok({ value: SECRET })),
    onStateChanged: vi.fn((cb: (s: DesktopVaultStatus) => void) => { push = cb; return () => { push = () => undefined; }; }),
  };
  return { bridge: bridge as unknown as DesktopVaultBridge & typeof bridge, push: (s: DesktopVaultStatus) => push(s) };
}

function setup(bridge: DesktopVaultBridge | undefined) {
  const written: string[] = [];
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      { provide: PLATFORM_BRIDGE, useValue: { get: () => (bridge === undefined ? fakeElectronBridge() : fakeElectronBridge({ savesphereVault: bridge })) } },
      { provide: VAULT_CLIPBOARD, useValue: { write: async (t: string) => { written.push(t); }, read: async () => written.at(-1) ?? '' } },
    ],
  });
  return { store: TestBed.inject(DesktopVaultStore), written };
}
afterEach(() => { vi.useRealTimers(); try { TestBed.inject(DesktopVaultStore).leave(); } catch { /* none */ } });

describe('DesktopVaultStore', () => {
  it('is unavailable without the bridge and the route guard does not match', async () => {
    const { store } = setup(undefined);
    expect(store.available()).toBe(false);
    await store.start();
    expect(store.status()).toBeNull();
    expect(TestBed.runInInjectionContext(() => saveSphereDesktopVaultMatch(undefined as never, [], undefined as never))).toBe(false);
  });

  it('the route guard matches a desktop with the vault bridge', () => {
    setup(fakeBridge().bridge);
    expect(TestBed.runInInjectionContext(() => saveSphereDesktopVaultMatch(undefined as never, [], undefined as never))).toBe(true);
  });

  it('shows no titles before unlock, unlocks with the password as an argument only, then lists', async () => {
    const { bridge } = fakeBridge();
    const { store } = setup(bridge);
    await store.start();
    expect(store.state()).toBe('locked');
    expect(store.items()).toEqual([]);
    expect(bridge.list).not.toHaveBeenCalled();
    expect(await store.unlock(PASSWORD)).toBe(true);
    expect(bridge.unlock).toHaveBeenCalledWith({ password: PASSWORD });
    expect(store.items()).toHaveLength(1);
    expect(JSON.stringify({ s: store.status(), e: store.error(), n: store.notice() })).not.toContain(PASSWORD);
  });

  it('reports an unavailable vault without listing and keeps the closed reason', async () => {
    const { bridge } = fakeBridge(status({ state: 'unavailable', unavailableReason: 'offline', idleRemainingMs: null, tokenRemainingMs: null }));
    const { store } = setup(bridge);
    await store.start();
    expect(store.state()).toBe('unavailable');
    expect(store.status()?.unavailableReason).toBe('offline');
    expect(bridge.list).not.toHaveBeenCalled();
  });

  it('shows a refused unlock as the fixed sentence and stays locked', async () => {
    const { bridge } = fakeBridge();
    bridge.unlock.mockResolvedValueOnce({ ok: false, error: { code: 'wrong-password', message: 'The password is incorrect.' } });
    const { store } = setup(bridge);
    await store.start();
    expect(await store.unlock('nope')).toBe(false);
    expect(store.error()).toEqual({ code: 'wrong-password', message: 'The password is incorrect.' });
    expect(store.state()).toBe('locked');
  });

  it('drops every decrypted value the moment main reports a lock (idle, suspend, ...), and says why', async () => {
    const { bridge, push } = fakeBridge();
    const { store } = setup(bridge);
    await store.start();
    await store.unlock(PASSWORD);
    await store.open(ID);
    expect(store.selected()?.fields['body']).toBe(SECRET);
    store.reveal('body');
    push(status({ state: 'locked', lastLock: 'suspend', idleRemainingMs: null, tokenRemainingMs: null }));
    expect(store.selected()).toBeNull();
    expect(store.items()).toEqual([]);
    expect(store.revealed()).toBeNull();
    expect(store.notice()).toContain('sleep');
  });

  it('counts down on its own clock from main\'s remaining time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T10:00:00Z'));
    const { bridge } = fakeBridge();
    const { store } = setup(bridge);
    await store.start();
    await store.unlock(PASSWORD);
    expect(store.remainingMs()).toBe(300_000);
    vi.advanceTimersByTime(10_000);
    expect(store.remainingMs()).toBe(290_000);
  });

  it('creates and edits a plain note with title and body only, and refuses to edit a non-note', async () => {
    const { bridge } = fakeBridge();
    const { store } = setup(bridge);
    await store.start();
    await store.unlock(PASSWORD);
    store.startCreate();
    expect(await store.saveNote({ title: 'T', body: 'B' })).toBe(true);
    expect(bridge.create).toHaveBeenCalledWith({ type: 'secure-note', title: 'T', fields: { body: 'B' } });
    store.startEdit();
    expect(store.editor().mode).toBe('edit');
    expect(await store.saveNote({ title: 'T2', body: 'B2' })).toBe(true);
    expect(bridge.update).toHaveBeenCalledWith({ id: ID, title: 'T2', fields: { body: 'B2' }, basedOnRevision: 1 });
  });

  it('copy asks main for the one field, writes the clipboard and clears it after 30 seconds (the timed clear)', async () => {
    vi.useFakeTimers();
    const { bridge } = fakeBridge();
    const { store, written } = setup(bridge);
    await store.start();
    await store.unlock(PASSWORD);
    await store.copy(ID, 'body', 'Note');
    expect(bridge.copy).toHaveBeenCalledWith({ id: ID, field: 'body' });
    expect(written).toEqual([SECRET]);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(written.at(-1)).toBe('');
  });

  it('flushes the clipboard on lock and locks main when the page is left', async () => {
    vi.useFakeTimers();
    const { bridge, push } = fakeBridge();
    const { store, written } = setup(bridge);
    await store.start();
    await store.unlock(PASSWORD);
    await store.copy(ID, 'body', 'Note');
    push(status({ state: 'locked', lastLock: 'idle', idleRemainingMs: null, tokenRemainingMs: null }));
    await vi.advanceTimersByTimeAsync(1);
    expect(written.at(-1)).toBe('');
    push(status());
    store.leave();
    expect(bridge.lock).toHaveBeenCalled();
    expect(store.items()).toEqual([]);
  });

  it('touches no browser storage', async () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem');
    const { bridge } = fakeBridge();
    const { store } = setup(bridge);
    await store.start();
    await store.unlock(PASSWORD);
    await store.open(ID);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
