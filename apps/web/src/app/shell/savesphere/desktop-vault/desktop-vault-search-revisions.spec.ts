import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopVaultBridge, DesktopVaultStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { fakeElectronBridge } from '../../../core/platform/testing/fake-electron-bridge';
import { DesktopVaultStore } from '../../../core/savesphere/desktop-vault/desktop-vault.store';
import { VAULT_CLIPBOARD } from '../../../core/savesphere/savesphere-vault.store';
import { DesktopVaultPage } from './desktop-vault-page';

const ID = '0197c9a0-0000-7000-8000-000000000001';
const status = (state: DesktopVaultStatus['state']): DesktopVaultStatus => ({ state, unavailableReason: null, lastLock: null, idleTimeoutMs: 300_000, idleRemainingMs: state === 'unlocked' ? 300_000 : null, tokenRemainingMs: null, retryAfterMs: null });
const ok = <T>(result: T) => ({ ok: true as const, result });
const summary = (title: string, revision = 3) => ({ id: ID, type: 'secure-note' as const, title, revision, createdAt: 't', updatedAt: 't', trashedAt: null });

async function open() {
  let push: (s: DesktopVaultStatus) => void = () => undefined;
  const bridge = {
    status: vi.fn(async () => ok(status('unlocked'))),
    lock: vi.fn(async () => ok(status('locked'))),
    list: vi.fn(async () => ok({ items: [summary('Listed note')] })),
    search: vi.fn(async () => ok({ items: [summary('Found note')] })),
    get: vi.fn(async () => ok({ ...summary('Listed note'), fields: { body: 'now' } })),
    listRevisions: vi.fn(async () => ok({ revisions: [{ revision: 1, createdAt: '2026-01-01T00:00:00.000Z' }] })),
    getRevision: vi.fn(async () => ok({ ...summary('Old title', 1), fields: { body: 'old body' } })),
    update: vi.fn(async () => ok({ item: { ...summary('Old title', 4), fields: { body: 'old body' } }, superseded: false })),
    listFiles: vi.fn(async () => ok({ files: [] })),
    onStateChanged: (cb: (s: DesktopVaultStatus) => void) => { push = cb; return () => undefined; },
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: PLATFORM_BRIDGE, useValue: { get: () => fakeElectronBridge({ savesphereVault: bridge as unknown as DesktopVaultBridge }) } },
      { provide: VAULT_CLIPBOARD, useValue: { write: async () => undefined } },
    ],
  });
  const fixture = TestBed.createComponent(DesktopVaultPage);
  const store = TestBed.inject(DesktopVaultStore);
  const element = fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) { fixture.detectChanges(); await fixture.whenStable(); await new Promise((resolve) => setTimeout(resolve)); } };
  const find = <T extends HTMLElement = HTMLElement>(testid: string): T | null => element.querySelector<T>(`[data-testid="${testid}"]`);
  await settle();
  await store.loadList();
  await settle();
  return { bridge, store, element, settle, find, push: (s: DesktopVaultStatus) => push(s) };
}

afterEach(() => { TestBed.inject(DesktopVaultStore).leave(); });

describe('desktop vault search and revisions (Milestone 1105)', () => {
  it('searches through the bridge and drops the query and the hits on lock', async () => {
    const { bridge, store, element, settle, find, push } = await open();
    const input = find<HTMLInputElement>('dvault-search')!;
    input.value = 'found';
    input.dispatchEvent(new Event('input'));
    await new Promise((resolve) => setTimeout(resolve, 300));
    await settle();
    expect(bridge.search).toHaveBeenCalledWith({ q: 'found' });
    expect(element.textContent).toContain('Found note');
    expect(element.textContent).not.toContain('Listed note');
    push(status('locked'));
    await settle();
    expect(store.searchHits()).toBeNull();
    expect(find('dvault-search')).toBeNull();
    expect(element.textContent).not.toContain('Found note');
  });

  it('restores an earlier revision as the current version', async () => {
    const { bridge, store, settle, find } = await open();
    await store.open(ID);
    await settle();
    find('dvault-restore-revision-1')!.click();
    await settle();
    expect(bridge.getRevision).toHaveBeenCalledWith({ id: ID, revision: 1 });
    expect(bridge.update).toHaveBeenCalledWith({ id: ID, title: 'Old title', fields: { body: 'old body' }, basedOnRevision: 3 });
    expect(store.selected()?.revision).toBe(4);
  });
});

describe('desktop vault trash and lock notes', () => {
  it('lists the trash, restores from it and says on screen why the vault locked', async () => {
    const { bridge, store, element, settle, find, push } = await open();
    const trashed = { ...summary('Binned note'), trashedAt: 't' };
    bridge.list.mockImplementation((async (p: { trashed: boolean }) => ok({ items: p.trashed ? [trashed] : [] })) as never);
    Object.assign(bridge, { restore: vi.fn(async () => ok(trashed)) });
    find<HTMLButtonElement>('dvault-view-trash')!.click();
    await settle();
    expect(bridge.list).toHaveBeenLastCalledWith({ trashed: true });
    expect(element.textContent).toContain('Binned note');
    await store.restore(ID);
    await settle();
    expect((bridge as unknown as { restore: ReturnType<typeof vi.fn> }).restore).toHaveBeenCalledWith({ id: ID });

    push({ ...status('locked'), lastLock: 'idle' });
    await settle();
    expect(find('dvault-lock-note')?.textContent).toContain('nothing happened');
    expect(element.textContent).not.toContain('Binned note');
  });
});

describe('desktop vault typing counts as activity', () => {
  it('reports real input, throttled, and nothing by itself', async () => {
    const { bridge, store, settle, find } = await open();
    const activity = vi.fn(async () => ok(status('unlocked')));
    Object.assign(bridge, { activity });
    const later = Date.now() + 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await settle();
      expect(activity).not.toHaveBeenCalled();
      store.startCreate();
      await settle();
      const body = find<HTMLTextAreaElement>('dvault-body-input')!;
      body.value = 'a long note';
      body.dispatchEvent(new Event('input', { bubbles: true }));
      body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
      await settle();
      expect(activity).toHaveBeenCalledOnce();
      expect(store.remainingMs()).toBe(300_000);
      expect(body.value).toBe('a long note');
    } finally {
      clock.mockRestore();
    }
  });
});
