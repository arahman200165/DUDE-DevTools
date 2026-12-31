import { vi } from 'vitest';
import type { SaveSphereVaultItem, SaveSphereVaultItemSummary, SaveSphereVaultStatus } from '@dude-devtools/contracts/hub';
import type { SaveSphereVaultPort } from '../savesphere-vault.port';

export const vaultStatus = (overrides: Partial<SaveSphereVaultStatus> = {}): SaveSphereVaultStatus => ({
  state: 'unlocked', version: 1, createdAt: '2026-12-01T10:00:00.000Z', rotatedAt: null, items: 2, trashed: 0, revisions: 1, idleTimeoutMs: 300_000, autoLockAt: '2026-12-06T10:05:00.000Z', ...overrides,
});

export const vaultSummary = (id: string, overrides: Partial<SaveSphereVaultItemSummary> = {}): SaveSphereVaultItemSummary => ({
  id, type: 'credential', title: `Secret title ${id}`, revision: 1, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', trashedAt: null, ...overrides,
});

export const vaultItem = (id: string, overrides: Partial<SaveSphereVaultItem> = {}): SaveSphereVaultItem => ({
  ...vaultSummary(id), fields: { username: 'alice', password: 'hunter2-secret', url: 'https://example.test', notes: '' }, ...overrides,
});

/** A scriptable `SaveSphereVaultPort`: an unlocked vault with two items by default. */
export function createFakeVaultPort(overrides: Partial<Record<keyof SaveSphereVaultPort, unknown>> = {}) {
  const port = {
    kind: 'hub-web' as const,
    available: true,
    status: vi.fn(async () => vaultStatus()),
    create: vi.fn(async () => ({ recoveryKey: 'RECOVERY-KEY-ABCD-1234', status: vaultStatus({ items: 0 }) })),
    unlock: vi.fn(async () => vaultStatus()),
    unlockWithRecovery: vi.fn(async (_key: string) => vaultStatus()),
    lock: vi.fn(async () => ({ wasUnlocked: true, status: vaultStatus({ state: 'locked', autoLockAt: null }) })),
    listItems: vi.fn(async (_options?: unknown) => ({ items: [vaultSummary('a'), vaultSummary('b', { type: 'secure-note' })] })),
    getItem: vi.fn(async (id: string) => vaultItem(id)),
    createItem: vi.fn(async (body: { type: SaveSphereVaultItem['type']; title: string; fields?: Record<string, string> }) => vaultItem('new', { type: body.type, title: body.title, fields: body.fields ?? {} })),
    updateItem: vi.fn(async (id: string, body: { title?: string; fields?: Record<string, string> }) => ({ item: vaultItem(id, { ...(body.title === undefined ? {} : { title: body.title }), revision: 2, fields: { ...vaultItem(id).fields, ...(body.fields ?? {}) } }), superseded: false })),
    trashItem: vi.fn(async (id: string) => vaultSummary(id, { trashedAt: '2026-12-06T10:00:00.000Z' })),
    restoreItem: vi.fn(async (id: string) => vaultSummary(id)),
    listRevisions: vi.fn(async (_id: string) => ({ revisions: [{ revision: 1, createdAt: '2026-12-01T10:00:00.000Z' }] })),
    getRevision: vi.fn(async (id: string, revision: number) => vaultItem(id, { revision, title: `Old title ${String(revision)}` })),
    search: vi.fn(async (_q: string, _options?: unknown) => ({ items: [vaultSummary('a')] })),
    copyField: vi.fn(async (_id: string, _field: string) => ({ value: 'hunter2-secret' })),
    rotate: vi.fn(async () => ({ recoveryKey: 'NEW-RECOVERY-KEY-9999', items: 2, revisions: 1 })),
    previewDestroy: vi.fn(async () => ({
      action: 'savesphere.vault-destroy' as const, consequenceClass: ['database-write', 'filesystem-write'], items: 2, trashed: 0, revisions: 1, state: 'unlocked' as const,
      confirmToken: 'destroy-token-1', expiresAt: '2026-12-06T10:01:00.000Z',
    })),
    destroy: vi.fn(async (_token: string) => ({ items: 2, revisions: 1 })),
    previewMove: vi.fn(async (itemId: string) => ({
      action: 'savesphere.vault-move' as const, consequenceClass: ['database-write', 'filesystem-write'], itemId, title: 'Note', textBytes: 12, files: [{ name: 'a.pdf', size: 10, shared: false }],
      versions: 1, comments: 0, shares: 0, publicLinks: 0, copilotThreads: 0, exportPackages: 0, relatedCopies: 0, warnings: ['Older backups still hold the plain text.'],
      confirmToken: 'move-token-1', expiresAt: '2026-12-06T10:01:00.000Z',
    })),
    move: vi.fn(async (_request: { itemId: string; confirmToken: string; moveFiles?: boolean }) => ({ vaultItemId: 'v1', cleanupPending: false })),
    ...overrides,
  };
  return port as unknown as SaveSphereVaultPort & typeof port;
}
