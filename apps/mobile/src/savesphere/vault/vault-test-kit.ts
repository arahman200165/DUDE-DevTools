import { HubApiError } from '@dude-devtools/api-client';
import type { SaveSphereVaultItem, SaveSphereVaultItemSummary, SaveSphereVaultStatus } from '@dude-devtools/contracts/hub';
import type { VaultClipboard, VaultTimers } from './controller';
import type { VaultHubPort } from './hub-port';
import type { VaultDeviceFiles } from './files';

/** Test support for the vault specs (Milestone 884): a fake clock with timers, a fake clipboard and a fake Hub with the real route semantics. No test framework import; never bundled. */

export const PASSWORD = 'correct horse battery staple';
export const WRONG = 'definitely-not-the-password';
export const PLAINTEXT_MARKER = 'PLAINTEXT-MARKER-7f3a9c';
export const TOKEN = 'dvt_TESTTOKEN_0123456789abcdef';

export function fakeClock(start = Date.parse('2026-12-06T10:00:00.000Z')): { now: () => number; timers: VaultTimers; advance: (ms: number) => void; pending: () => number } {
  let at = start;
  let next = 0;
  const pending = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => at,
    timers: {
      setTimeout: (run, ms) => { const handle = ++next; pending.set(handle, { at: at + ms, run }); return handle; },
      clearTimeout: (handle) => { pending.delete(handle as number); },
    },
    advance(ms) {
      const end = at + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        pending.delete(due[0]);
        at = Math.max(at, due[1].at);
        due[1].run();
      }
      at = end;
    },
    pending: () => pending.size,
  };
}

export const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => { setImmediate(resolve); }); };

export function fakeClipboard(): VaultClipboard & { value: string; readable: boolean; writes: string[] } {
  const board = {
    value: '', readable: true, writes: [] as string[],
    async write(text: string) { board.value = text; board.writes.push(text); return true; },
    async read() { return board.readable ? board.value : null; },
  };
  return board;
}

export interface FakeHubOptions {
  readonly now: () => number;
  readonly state?: SaveSphereVaultStatus['state'];
  readonly lifeMs?: number;
  readonly wrongBeforeLockout?: number;
}

const status = (state: SaveSphereVaultStatus['state'], items = 0): SaveSphereVaultStatus => ({ state, version: 1, createdAt: null, rotatedAt: null, items, trashed: 0, revisions: 0, idleTimeoutMs: 300000, autoLockAt: null });

/** A fake Hub whose vault routes behave like the real ones: the token must be live, a locked vault answers 409 `vault-locked`, six wrong passwords answer 423. */
export function fakeHub(options: FakeHubOptions) {
  const calls: { name: string; args: unknown[] }[] = [];
  const items = new Map<string, SaveSphereVaultItem>();
  const revisions = new Map<string, SaveSphereVaultItem[]>();
  const stamp = (): string => new Date(options.now()).toISOString();
  let vaultState: SaveSphereVaultStatus['state'] = options.state ?? 'locked';
  let live: { token: string; expiresAt: number } | null = null;
  let wrong = 0;
  let minted = 0;
  const summary = (item: SaveSphereVaultItem): SaveSphereVaultItemSummary => ({ id: item.id, type: item.type, title: item.title, revision: item.revision, createdAt: item.createdAt, updatedAt: item.updatedAt, trashedAt: item.trashedAt });
  const record = (name: string, ...args: unknown[]): void => { calls.push({ name, args }); };
  const guard = (token: string): void => {
    if (live === null || token !== live.token || options.now() >= live.expiresAt) throw new HubApiError(401, 'unauthorized', 'The token is not valid.');
  };
  const open = (token: string): void => {
    guard(token);
    if (vaultState !== 'unlocked') throw new HubApiError(409, 'conflict', 'The vault is locked.', 'vault-locked');
  };
  const state = {
    calls, items,
    seed(item: Partial<SaveSphereVaultItem> & Pick<SaveSphereVaultItem, 'id' | 'type' | 'title' | 'fields'>): SaveSphereVaultItem {
      const full: SaveSphereVaultItem = { revision: 1, createdAt: stamp(), updatedAt: stamp(), trashedAt: null, ...item };
      items.set(full.id, full);
      return full;
    },
    /** The Hub's own idle lock, or another client pressing Lock. */
    lockOnHub(): void { vaultState = 'locked'; },
    revokeToken(): void { live = null; },
    get minted(): number { return minted; },
    get vaultState(): SaveSphereVaultStatus['state'] { return vaultState; },
    setUnreachable: false,
    stepUpRequired: false,
  };
  const reach = (): void => { if (state.setUnreachable) throw new TypeError('Network request failed'); };
  const files = new Map<string, { id: string; itemId: string; bytes: number[]; name: string; type: string }>();
  let deleteToken: string | null = null;
  const listed = (file: { id: string; name: string; type: string; bytes: number[] }) => ({ id: file.id, name: file.name, type: file.type, size: file.bytes.length, chunkCount: Math.ceil(file.bytes.length / 4), createdAt: stamp() });
  const port: VaultHubPort = {
    async listFiles(token, id) { record('listFiles', token, id); reach(); open(token); return { files: [...files.values()].filter((file) => file.itemId === id).map(listed) }; },
    async uploadFile(token, id, source, onProgress) {
      record('uploadFile', token, id, source.name); reach(); open(token);
      const bytes: number[] = [];
      for (let at = 0; at < source.size; at += 4) { bytes.push(...await source.slice(at, Math.min(source.size, at + 4))); onProgress(bytes.length, source.size); }
      const file = { id: `file-${files.size + 1}`, itemId: id, bytes, name: source.name, type: source.type };
      files.set(file.id, file);
      return listed(file);
    },
    async downloadFile(token, id, file, write) {
      record('downloadFile', token, id, file.id); reach(); open(token);
      const stored = files.get(file.id)!;
      for (let at = 0; at < stored.bytes.length; at += 4) { open(token); await write(Uint8Array.from(stored.bytes.slice(at, at + 4))); }
    },
    async previewFileDelete(token, id, fileId) {
      record('previewFileDelete', token, id, fileId); reach(); open(token);
      if (state.stepUpRequired) throw new HubApiError(403, 'step-up-required', 'x', 'step-up-required');
      const file = files.get(fileId)!;
      deleteToken = `confirm-${fileId}`;
      return { fileId, name: file.name, size: file.bytes.length, confirmToken: deleteToken, expiresAt: stamp(), action: 'savesphere.vault-file.delete', consequenceClass: ['database-write'] } as never;
    },
    async deleteFile(token, id, fileId, confirmToken) {
      record('deleteFile', token, id, fileId, confirmToken); reach(); open(token);
      if (confirmToken !== deleteToken) throw new HubApiError(403, 'forbidden', 'x', 'confirmation-required');
      deleteToken = null;
      files.delete(fileId);
      return { deleted: true };
    },
    async probe() { record('probe'); reach(); },
    async mintToken(password) {
      record('mintToken', password);
      reach();
      if ((options.wrongBeforeLockout ?? 6) <= wrong) throw new HubApiError(423, 'locked', 'Too many attempts.');
      if (password !== PASSWORD) { wrong += 1; throw new HubApiError(403, 'forbidden', 'The password is not correct.'); }
      wrong = 0;
      minted += 1;
      const expiresAt = options.now() + (options.lifeMs ?? 600_000);
      live = { token: TOKEN, expiresAt };
      return { token: TOKEN, scope: 'vault', expiresAt: new Date(expiresAt).toISOString(), unlockUntil: new Date(Math.min(expiresAt, options.now() + 300_000)).toISOString() };
    },
    async status(token) { record('status', token); reach(); guard(token); return status(vaultState, items.size); },
    async unlock(token) { record('unlock', token); reach(); guard(token); if (vaultState === 'none' || vaultState === 'recovery-required') throw new HubApiError(409, 'conflict', 'x', 'recovery-required'); vaultState = 'unlocked'; return status('unlocked', items.size); },
    async lock(token) { record('lock', token); reach(); guard(token); const was = vaultState === 'unlocked'; vaultState = 'locked'; return { wasUnlocked: was, status: status('locked', items.size) }; },
    async listItems(token, listOptions) { record('listItems', token, listOptions); reach(); open(token); return { items: [...items.values()].filter((item) => (item.trashedAt !== null) === (listOptions?.trashed === true)).map(summary) }; },
    async getItem(token, id) { record('getItem', token, id); reach(); open(token); const item = items.get(id); if (item === undefined) throw new HubApiError(404, 'not-found', 'x', 'not-found'); return item; },
    async createItem(token, body) {
      record('createItem', token, body); reach(); open(token);
      const id = `item-${items.size + 1}`;
      return state.seed({ id, type: body.type, title: body.title, fields: { ...(body.fields ?? {}) } });
    },
    async updateItem(token, id, body) {
      record('updateItem', token, id, body); reach(); open(token);
      const item = items.get(id);
      if (item === undefined) throw new HubApiError(404, 'not-found', 'x', 'not-found');
      const superseded = body.basedOnRevision !== undefined && body.basedOnRevision !== item.revision;
      revisions.set(id, [...(revisions.get(id) ?? []), item]);
      const next: SaveSphereVaultItem = { ...item, title: body.title ?? item.title, fields: { ...item.fields, ...(body.fields ?? {}) }, revision: item.revision + 1, updatedAt: stamp() };
      items.set(id, next);
      return { item: next, superseded };
    },
    async trashItem(token, id) { record('trashItem', token, id); reach(); open(token); const item = items.get(id)!; const next = { ...item, trashedAt: stamp() }; items.set(id, next); return summary(next); },
    async restoreItem(token, id) { record('restoreItem', token, id); reach(); open(token); const item = items.get(id)!; const next = { ...item, trashedAt: null }; items.set(id, next); return summary(next); },
    async listRevisions(token, id) { record('listRevisions', token, id); reach(); open(token); return { revisions: (revisions.get(id) ?? []).map((item) => ({ revision: item.revision, createdAt: item.updatedAt })) }; },
    async getRevision(token, id, revision) { record('getRevision', token, id, revision); reach(); open(token); const found = (revisions.get(id) ?? []).find((item) => item.revision === revision); if (found === undefined) throw new HubApiError(404, 'not-found', 'x', 'not-found'); return found; },
    async search(token, query) { record('search', token, query); reach(); open(token); return { items: [...items.values()].filter((item) => item.title.toLowerCase().includes(query.toLowerCase())).map(summary) }; },
    async copyField(token, id, field) { record('copyField', token, id, field); reach(); open(token); const item = items.get(id); const value = item?.fields[field]; if (value === undefined) throw new HubApiError(404, 'not-found', 'x', 'not-found'); return { value }; },
  };
  return { port, state };
}

/** A fake phone for vault files: what was picked, and every document it created, wrote or removed. `during` runs while a picker is up. */
export function fakeDeviceFiles() {
  const device = {
    bytes: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), during: undefined as undefined | (() => void | Promise<void>), cancel: false, failWrite: false,
    documents: [] as { name: string; bytes: number[]; closed: boolean; removed: boolean }[], closedPicks: 0,
    port: null as unknown as VaultDeviceFiles,
  };
  device.port = {
    async pick() {
      await device.during?.();
      if (device.cancel) return null;
      let at = 0;
      return { name: 'scan.pdf', type: 'application/pdf', size: device.bytes.length, read: (length) => device.bytes.slice(at, at += length), close: () => { device.closedPicks += 1; } };
    },
    async pickFolder() {
      await device.during?.();
      if (device.cancel) return null;
      return {
        create(name) {
          const saved = { name, bytes: [] as number[], closed: false, removed: false };
          device.documents.push(saved);
          return {
            name,
            write: (chunk) => { if (device.failWrite && saved.bytes.length > 0) throw new Error('disk full'); saved.bytes.push(...chunk); },
            done: () => { saved.closed = true; },
            discard: () => { saved.removed = true; return true; },
          };
        },
      };
    },
  };
  return device;
}
