import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VAULT_NOTICES, VAULT_REVEAL_MS } from './savesphere-vault';
import { SaveSphereVaultStore, VAULT_ACTIVITY_MS, VAULT_CLIPBOARD, VAULT_SEARCH_DEBOUNCE_MS } from './savesphere-vault.store';
import { SAVESPHERE_VAULT } from './savesphere-vault.token';
import { SaveSphereError } from './savesphere.port';
import { createFakeVaultPort, vaultItem, vaultStatus, vaultSummary } from './testing/fake-vault-port';

const lockedError = () => new SaveSphereError('conflict', 'The vault is locked. Unlock it to continue.', 'vault-locked', 409);

function setup(overrides: Parameters<typeof createFakeVaultPort>[0] = {}) {
  TestBed.resetTestingModule();
  const port = createFakeVaultPort(overrides);
  let clipboard = '';
  const clip = { write: vi.fn(async (text: string) => void (clipboard = text)), read: vi.fn(async () => clipboard) };
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE_VAULT, useValue: port }, { provide: VAULT_CLIPBOARD, useValue: clip }] });
  return { port, clip, clipboard: () => clipboard, store: TestBed.inject(SaveSphereVaultStore) };
}

/** An unlocked store with the list loaded and item `a` open. */
async function unlocked(overrides: Parameters<typeof createFakeVaultPort>[0] = {}) {
  const ctx = setup(overrides);
  await ctx.store.refreshStatus();
  await ctx.store.loadItems();
  await ctx.store.openItem('a');
  return ctx;
}

describe('SaveSphereVaultStore (Milestone 883, chunk B2)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    TestBed.inject(SaveSphereVaultStore).clear();
    vi.useRealTimers();
  });

  describe('status and unlocking', () => {
    it('reads nothing until asked, then holds only the state and counts while locked', async () => {
      const { store, port } = setup({ status: vi.fn(async () => vaultStatus({ state: 'locked', autoLockAt: null })) });
      expect(port.status).not.toHaveBeenCalled();
      expect(store.state()).toBe('unknown');
      await store.refreshStatus();
      expect(store.state()).toBe('locked');
      expect(store.status()).toMatchObject({ items: 2 });
      expect(store.rows()).toEqual([]);
      expect(port.listItems).not.toHaveBeenCalled();
    });

    it('loads the titles when the vault is already unlocked on arrival, once', async () => {
      const { store, port } = setup();
      await store.refreshStatus();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.rows().map((row) => row.id)).toEqual(['a', 'b']);
      await store.refreshStatus();
      expect(port.listItems).toHaveBeenCalledOnce();
    });

    it('unlocks, loads the titles and starts the idle countdown', async () => {
      const { store, port } = setup({ status: vi.fn(async () => vaultStatus({ state: 'locked', autoLockAt: null })) });
      await store.refreshStatus();
      await store.unlock();
      expect(port.unlock).toHaveBeenCalledOnce();
      expect(store.state()).toBe('unlocked');
      expect(store.rows().map((row) => row.id)).toEqual(['a', 'b']);
      expect(store.remainingMs()).toBe(300_000);
      expect(store.notice()).toBe(VAULT_NOTICES.unlocked);
    });

    it('a refused unlock shows the fixed sentence and stays locked; recovery-required switches the state', async () => {
      const { store } = setup({
        status: vi.fn(async () => vaultStatus({ state: 'locked', autoLockAt: null })),
        unlock: vi.fn(async () => { throw new SaveSphereError('conflict', 'The Hub cannot open the vault with its own key (it was restored on another machine). Use your recovery key.', 'recovery-required', 409); }),
      });
      await store.refreshStatus();
      await store.unlock();
      expect(store.state()).toBe('recovery-required');
      expect(store.error()?.message).toMatch(/recovery key/);
    });

    it('unlocks with the recovery key without keeping it', async () => {
      const { store, port } = setup({ status: vi.fn(async () => vaultStatus({ state: 'recovery-required', autoLockAt: null })) });
      await store.refreshStatus();
      await store.unlockWithRecovery('  MY-KEY  ');
      expect(port.unlockWithRecovery).toHaveBeenCalledWith('MY-KEY');
      expect(store.state()).toBe('unlocked');
      expect(JSON.stringify([store.status(), store.error(), store.notice()])).not.toContain('MY-KEY');
      await store.unlockWithRecovery('   ');
      expect(port.unlockWithRecovery).toHaveBeenCalledOnce();
    });
  });

  describe('locking clears every plaintext', () => {
    it('Lock now drops the items, the open item, revisions, search, the revealed field and the clipboard secret, and says so', async () => {
      const { store, port, clipboard } = await unlocked();
      store.setSearchText('alice');
      await vi.advanceTimersByTimeAsync(VAULT_SEARCH_DEBOUNCE_MS);
      store.reveal('password');
      await store.copyField('password');
      expect(clipboard()).toBe('hunter2-secret');
      expect(store.selected()).not.toBeNull();
      await store.lock();
      expect(port.lock).toHaveBeenCalledOnce();
      expect(store.state()).toBe('locked');
      expect(store.rows()).toEqual([]);
      expect(store.selected()).toBeNull();
      expect(store.revisions()).toEqual([]);
      expect(store.searchText()).toBe('');
      expect(store.searching()).toBe(false);
      expect(store.revealed()).toBeNull();
      expect(store.remainingMs()).toBeNull();
      expect(clipboard()).toBe('');
      expect(store.notice()).toBe(VAULT_NOTICES.lockedNow);
    });

    it('clears this page even when the Hub cannot be reached to lock', async () => {
      const { store } = await unlocked({ lock: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) });
      await store.lock();
      expect(store.rows()).toEqual([]);
      expect(store.selected()).toBeNull();
      expect(store.notice()).toBe(VAULT_NOTICES.lockFailed);
    });

    it('a 409 vault-locked from any call drops everything and shows the unlock prompt state', async () => {
      const { store } = await unlocked({ getItem: vi.fn(async (id: string) => (id === 'b' ? Promise.reject(lockedError()) : vaultItem(id))) });
      await store.openItem('b');
      expect(store.state()).toBe('locked');
      expect(store.rows()).toEqual([]);
      expect(store.selected()).toBeNull();
      expect(store.notice()).toBe(VAULT_NOTICES.lockedIdle);
      expect(store.error()).toBeNull();
    });

    it('a 409 vault-locked on a write or a copy clears too', async () => {
      const { store } = await unlocked({ copyField: vi.fn(async () => Promise.reject(lockedError())) });
      await store.copyField('password');
      expect(store.state()).toBe('locked');
      expect(store.selected()).toBeNull();
    });

    it('a 401 clears everything and keeps the error for the sign-in notice', async () => {
      const { store } = await unlocked({ listItems: vi.fn(async () => Promise.reject(new SaveSphereError('unauthorized', 'expired'))) });
      await store.loadItems();
      expect(store.selected()).toBeNull();
      expect(store.rows()).toEqual([]);
    });

    it('leaving the vault section clears and asks the Hub to lock', async () => {
      const { store, port } = await unlocked();
      store.leave();
      expect(store.selected()).toBeNull();
      expect(store.rows()).toEqual([]);
      expect(store.state()).toBe('locked');
      expect(port.lock).toHaveBeenCalledOnce();
    });

    it('the window going away (pagehide) clears and asks the Hub to lock', async () => {
      const { store, port } = await unlocked();
      window.dispatchEvent(new Event('pagehide'));
      expect(store.selected()).toBeNull();
      expect(store.state()).toBe('locked');
      expect(port.lock).toHaveBeenCalledOnce();
    });

    it('sign-out locks on the Hub before the session ends and clear() leaves nothing', async () => {
      const { store, port } = await unlocked();
      await store.lockForSignOut();
      expect(port.lock).toHaveBeenCalledOnce();
      expect(store.rows()).toEqual([]);
      store.clear();
      expect(store.status()).toBeNull();
      expect(store.notice()).toBe('');
    });

    it('sign-out does not wait for a Hub that never answers', async () => {
      const { store } = await unlocked({ lock: vi.fn(() => new Promise(() => undefined)) });
      let done = false;
      void store.lockForSignOut().then(() => void (done = true));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(done).toBe(true);
    });

    it('a request that was in flight at lock time cannot bring items back', async () => {
      let release!: (value: { items: ReturnType<typeof vaultSummary>[] }) => void;
      const { store } = setup({ listItems: vi.fn(() => new Promise((resolve) => { release = resolve as typeof release; })) });
      await store.refreshStatus();
      const loading = store.loadItems();
      await store.lock();
      release({ items: [vaultSummary('late')] });
      await loading;
      expect(store.rows()).toEqual([]);
    });
  });

  describe('the idle lock', () => {
    it('clears the page when the countdown reaches zero and lets the Hub confirm', async () => {
      const { store, port } = await unlocked({ status: vi.fn(async () => vaultStatus()) });
      expect(store.remainingMs()).toBe(300_000);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(store.remainingMs()).toBeLessThan(250_000);
      vi.mocked(port.status).mockResolvedValue(vaultStatus({ state: 'locked', autoLockAt: null }));
      await vi.advanceTimersByTimeAsync(240_000);
      expect(store.state()).toBe('locked');
      expect(store.selected()).toBeNull();
      expect(store.rows()).toEqual([]);
      expect(store.notice()).toBe(VAULT_NOTICES.lockedIdle);
    });

    it('every successful call restarts the countdown', async () => {
      const { store } = await unlocked();
      await vi.advanceTimersByTimeAsync(120_000);
      const before = store.remainingMs()!;
      await store.loadItems();
      expect(store.remainingMs()!).toBeGreaterThan(before);
    });

    it('a status poll that finds the Hub locked clears the page without waiting for the countdown', async () => {
      const { store, port } = await unlocked({ status: vi.fn(async () => vaultStatus()) });
      vi.mocked(port.status).mockResolvedValue(vaultStatus({ state: 'locked', autoLockAt: null }));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(store.state()).toBe('locked');
      expect(store.selected()).toBeNull();
    });
  });

  describe('search', () => {
    it('is debounced, kept only in memory, and a blank query is the plain list', async () => {
      const { store, port } = await unlocked();
      store.setSearchText('ali');
      store.setSearchText('alice');
      expect(port.search).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(VAULT_SEARCH_DEBOUNCE_MS);
      expect(port.search).toHaveBeenCalledOnce();
      expect(port.search).toHaveBeenCalledWith('alice', { trashed: false });
      expect(store.searching()).toBe(true);
      expect(store.rows().map((row) => row.id)).toEqual(['a']);
      store.setSearchText('  ');
      expect(store.searching()).toBe(false);
      expect(store.rows().map((row) => row.id)).toEqual(['a', 'b']);
    });

    it('narrows the rows by type', async () => {
      const { store } = await unlocked();
      store.setTypeFilter('secure-note');
      expect(store.rows().map((row) => row.id)).toEqual(['b']);
    });
  });

  describe('secrets: reveal and copy', () => {
    it('hides a revealed secret after 30 seconds and when the item closes', async () => {
      const { store } = await unlocked();
      store.reveal('password');
      expect(store.revealed()).toBe('password');
      await vi.advanceTimersByTimeAsync(VAULT_REVEAL_MS - 1);
      expect(store.revealed()).toBe('password');
      await vi.advanceTimersByTimeAsync(1);
      expect(store.revealed()).toBeNull();
      store.reveal('password');
      store.closeItem();
      expect(store.revealed()).toBeNull();
    });

    it('asks the Hub for one named field only on copy, puts it on the clipboard and clears it after 30 seconds', async () => {
      const { store, port, clip, clipboard } = await unlocked();
      expect(clip.write).not.toHaveBeenCalled();
      await store.copyField('password');
      expect(port.copyField).toHaveBeenCalledWith('a', 'password');
      expect(clipboard()).toBe('hunter2-secret');
      expect(store.clipboardMessage()).toContain('Password copied');
      expect(JSON.stringify([store.clipboardMessage(), store.notice(), store.error()])).not.toContain('hunter2-secret');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(clipboard()).toBe('');
      expect(store.clipboardMessage()).toBe('The clipboard was cleared.');
    });
  });

  describe('items', () => {
    it('refuses an invalid draft without a request and saves a valid new item', async () => {
      const { store, port } = await unlocked();
      store.startCreate('credential');
      expect(await store.saveDraft({ title: '', fields: {} })).toBe(false);
      expect(port.createItem).not.toHaveBeenCalled();
      expect(store.error()).not.toBeNull();
      expect(await store.saveDraft({ title: ' Bank ', fields: { username: 'u', password: 'p' } })).toBe(true);
      expect(port.createItem).toHaveBeenCalledWith({ type: 'credential', title: 'Bank', fields: { username: 'u', password: 'p', url: '', notes: '' } });
      expect(store.editor().mode).toBe('closed');
      expect(store.selected()?.id).toBe('new');
    });

    it('saves an edit at the revision it was opened at and says when another version was replaced', async () => {
      const { store, port } = await unlocked({
        updateItem: vi.fn(async (id: string) => ({ item: vaultItem(id, { revision: 3 }), superseded: true })),
      });
      store.startEdit();
      await store.saveDraft(store.editDraft()!);
      expect(port.updateItem).toHaveBeenCalledWith('a', expect.objectContaining({ basedOnRevision: 1 }));
      expect(store.notice()).toContain('the other version is in its revisions');
    });

    it('restores a revision as the current version (last writer wins)', async () => {
      const { store, port } = await unlocked();
      await store.restoreRevision(1);
      expect(port.getRevision).toHaveBeenCalledWith('a', 1);
      expect(port.updateItem).toHaveBeenCalledWith('a', expect.objectContaining({ title: 'Old title 1', basedOnRevision: 1 }));
    });

    it('trashes and restores, and the trash view lists trashed items only', async () => {
      const { store, port } = await unlocked();
      await store.trashSelected();
      expect(port.trashItem).toHaveBeenCalledWith('a');
      expect(store.selected()).toBeNull();
      store.setView('trash');
      await vi.advanceTimersByTimeAsync(0);
      expect(port.listItems).toHaveBeenLastCalledWith({ trashed: true });
      await store.openItem('a');
      await store.restoreSelected();
      expect(port.restoreItem).toHaveBeenCalledWith('a');
    });
  });

  describe('the recovery key', () => {
    it('create puts the key in the panel only, and Continue needs the acknowledgement', async () => {
      const { store, port } = setup({ status: vi.fn(async () => vaultStatus({ state: 'none', autoLockAt: null, items: 0 })) });
      await store.refreshStatus();
      await store.createVault();
      expect(port.create).toHaveBeenCalledOnce();
      expect(store.recovery()).toMatchObject({ phase: 'shown', key: 'RECOVERY-KEY-ABCD-1234', origin: 'create' });
      expect(store.state()).toBe('unlocked');
      store.dismissRecovery();
      expect(store.recovery().phase).toBe('shown');
      store.acknowledgeRecovery(true);
      store.dismissRecovery();
      expect(store.recovery()).toMatchObject({ phase: 'closed', key: null });
      expect(JSON.stringify([store.status(), store.notice(), store.error()])).not.toContain('RECOVERY-KEY');
    });

    it('locking or leaving removes an unsaved key from memory and says how to get a new one', async () => {
      const { store } = setup({ status: vi.fn(async () => vaultStatus({ state: 'none', autoLockAt: null, items: 0 })) });
      await store.refreshStatus();
      await store.createVault();
      await store.lock();
      expect(store.recovery()).toMatchObject({ phase: 'closed', key: null });
      const again = setup({ status: vi.fn(async () => vaultStatus({ state: 'none', autoLockAt: null, items: 0 })) });
      await again.store.refreshStatus();
      await again.store.createVault();
      again.store.leave();
      expect(again.store.recovery().key).toBeNull();
    });
  });
});

describe('typing counts as activity on the web vault', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    TestBed.inject(SaveSphereVaultStore).clear();
    vi.useRealTimers();
  });

  it('restarts the clock through one list read, throttled, never by itself and never while locked', async () => {
    const { store, port } = await unlocked();
    const listed = vi.mocked(port.listItems).mock.calls.length;
    await store.userActivity();
    expect(port.listItems).toHaveBeenCalledTimes(listed);
    await vi.advanceTimersByTimeAsync(VAULT_ACTIVITY_MS * 4);
    // Nothing happens by itself.
    expect(port.listItems).toHaveBeenCalledTimes(listed);
    const before = store.remainingMs()!;
    await store.userActivity();
    await store.userActivity();
    expect(port.listItems).toHaveBeenCalledTimes(listed + 1);
    expect(store.remainingMs()!).toBeGreaterThan(before);
    await store.lock();
    await vi.advanceTimersByTimeAsync(VAULT_ACTIVITY_MS);
    await store.userActivity();
    expect(port.listItems).toHaveBeenCalledTimes(listed + 1);
    expect(port.unlock).not.toHaveBeenCalled();
  });

  it('a Hub that has already locked drops everything', async () => {
    const { store, port } = await unlocked();
    await vi.advanceTimersByTimeAsync(VAULT_ACTIVITY_MS);
    vi.mocked(port.listItems).mockRejectedValueOnce(lockedError());
    await store.userActivity();
    expect(store.state()).toBe('locked');
    expect(store.selected()).toBeNull();
  });
});
