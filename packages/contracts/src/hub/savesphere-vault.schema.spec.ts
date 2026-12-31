import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import { HUB_BEARER_PREFIXES, HUB_CREDENTIAL_TYPES, VAULT_TOKEN_PREFIX } from './credentials.js';
import { SAVESPHERE_ERROR_REASONS } from './savesphere-notes.schema.js';
import {
  HUB_SAVESPHERE_VAULT_PATHS, SAVESPHERE_VAULT_DESTROY_ACTION, SAVESPHERE_VAULT_DESTROY_CONSEQUENCE_CLASS, SAVESPHERE_VAULT_FIELDS, SAVESPHERE_VAULT_ITEM_TYPES, SAVESPHERE_VAULT_TOKEN_TTL_SECONDS,
  SaveSphereVaultCopyRequest, SaveSphereVaultDestroyPreview, SaveSphereVaultDestroyRequest, SaveSphereVaultItem, SaveSphereVaultItemCreateRequest, SaveSphereVaultItemUpdateRequest,
  SaveSphereVaultLockRequest, SaveSphereVaultUnlockRequest, SaveSphereVaultSearchRequest, SaveSphereVaultStatus, SaveSphereVaultTokenRequest, SaveSphereVaultTokenResponse, SaveSphereVaultUnlockRecoveryRequest, saveSphereVaultItemCopyPath,
  saveSphereVaultItemPath, saveSphereVaultRevisionPath,
} from './savesphere-vault.schema.js';

const ID = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b11';
const T = '2026-12-06T00:00:00.000Z';

describe('SaveSphere vault contract', () => {
  it('keeps every route under /vault, away from the ordinary item, search and feed routes', () => {
    for (const path of Object.values(HUB_SAVESPHERE_VAULT_PATHS)) expect(path).toMatch(/^\/api\/v1\/savesphere\/vault\//);
    expect(saveSphereVaultItemPath(ID)).toBe(`/api/v1/savesphere/vault/items/${ID}`);
    expect(saveSphereVaultItemCopyPath(ID)).toBe(`/api/v1/savesphere/vault/items/${ID}/copy`);
    expect(saveSphereVaultRevisionPath(ID, 3)).toBe(`/api/v1/savesphere/vault/items/${ID}/revisions/3`);
  });

  it('names the types and their closed field sets, the destroy action and its consequence class', () => {
    expect([...SAVESPHERE_VAULT_ITEM_TYPES]).toEqual(['secure-note', 'credential', 'id-record']);
    expect(SAVESPHERE_VAULT_FIELDS.credential).toContain('password');
    expect(SAVESPHERE_VAULT_DESTROY_ACTION).toBe('savesphere.vault-destroy');
    expect([...SAVESPHERE_VAULT_DESTROY_CONSEQUENCE_CLASS]).toEqual(['database-write', 'filesystem-write']);
  });

  it('takes a closed item create and update, a bounded search, a named copy field, a recovery key and a destroy token', () => {
    expect(Value.Check(SaveSphereVaultItemCreateRequest, { type: 'credential', title: 'Bank', fields: { password: 'x' } })).toBe(true);
    expect(Value.Check(SaveSphereVaultItemCreateRequest, { type: 'note', title: 'Bank' })).toBe(false);
    expect(Value.Check(SaveSphereVaultItemCreateRequest, { type: 'secure-note', title: '' })).toBe(false);
    expect(Value.Check(SaveSphereVaultItemCreateRequest, { type: 'secure-note', title: 'T', extra: 1 })).toBe(false);
    expect(Value.Check(SaveSphereVaultItemCreateRequest, { type: 'secure-note', title: 'T', fields: { body: 1 } })).toBe(false);
    expect(Value.Check(SaveSphereVaultItemUpdateRequest, { title: 'T' })).toBe(true);
    expect(Value.Check(SaveSphereVaultItemUpdateRequest, { basedOnRevision: 2, fields: { body: 'x' } })).toBe(true);
    expect(Value.Check(SaveSphereVaultItemUpdateRequest, {})).toBe(false);
    expect(Value.Check(SaveSphereVaultItemUpdateRequest, { basedOnRevision: 0 })).toBe(false);
    expect(Value.Check(SaveSphereVaultSearchRequest, { q: 'bank', trashed: false, limit: 50 })).toBe(true);
    expect(Value.Check(SaveSphereVaultSearchRequest, { q: 'bank', limit: 51 })).toBe(false);
    expect(Value.Check(SaveSphereVaultSearchRequest, { q: '' })).toBe(false);
    expect(Value.Check(SaveSphereVaultCopyRequest, { field: 'password' })).toBe(true);
    expect(Value.Check(SaveSphereVaultCopyRequest, {})).toBe(false);
    expect(Value.Check(SaveSphereVaultUnlockRecoveryRequest, { recoveryKey: 'AAAA' })).toBe(true);
    expect(Value.Check(SaveSphereVaultUnlockRecoveryRequest, { recoveryKey: '' })).toBe(false);
    expect(Value.Check(SaveSphereVaultDestroyRequest, { confirmToken: 'x'.repeat(43) })).toBe(true);
    expect(Value.Check(SaveSphereVaultDestroyRequest, {})).toBe(false);
  });

  it('describes the status, a decrypted item and the destroy preview', () => {
    expect(Value.Check(SaveSphereVaultStatus, { state: 'locked', version: 1, createdAt: T, rotatedAt: null, items: 1, trashed: 0, revisions: 0, idleTimeoutMs: 300_000, autoLockAt: null })).toBe(true);
    expect(Value.Check(SaveSphereVaultStatus, { state: 'open', version: 1, createdAt: T, rotatedAt: null, items: 1, trashed: 0, revisions: 0, idleTimeoutMs: 300_000, autoLockAt: null })).toBe(false);
    expect(Value.Check(SaveSphereVaultItem, { id: ID, type: 'credential', title: 'Bank', revision: 1, createdAt: T, updatedAt: T, trashedAt: null, fields: { password: 'x' } })).toBe(true);
    const preview = { action: SAVESPHERE_VAULT_DESTROY_ACTION, consequenceClass: ['database-write'], items: 1, trashed: 0, revisions: 0, files: 2, state: 'unlocked', confirmToken: 'x', expiresAt: T };
    expect(Value.Check(SaveSphereVaultDestroyPreview, preview)).toBe(true);
    expect(Value.Check(SaveSphereVaultDestroyPreview, { ...preview, action: 'savesphere.purge' })).toBe(false);
  });

  it('bounds the vault token: the owner password, 60 to 900 seconds, and a dvt_ bearer in its own credential family', () => {
    expect(Value.Check(SaveSphereVaultTokenRequest, { password: 'pw' })).toBe(true);
    expect(Value.Check(SaveSphereVaultTokenRequest, { password: 'pw', ttlSeconds: 60 })).toBe(true);
    expect(Value.Check(SaveSphereVaultTokenRequest, { password: 'pw', ttlSeconds: 900 })).toBe(true);
    for (const ttl of [59, 901, 1.5, -1]) expect(Value.Check(SaveSphereVaultTokenRequest, { password: 'pw', ttlSeconds: ttl })).toBe(false);
    expect(Value.Check(SaveSphereVaultTokenRequest, { ttlSeconds: 60 })).toBe(false);
    expect(Value.Check(SaveSphereVaultTokenRequest, { password: '' })).toBe(false);
    expect(SAVESPHERE_VAULT_TOKEN_TTL_SECONDS).toEqual({ default: 600, min: 60, max: 900 });
    expect(Value.Check(SaveSphereVaultTokenResponse, { token: 'dvt_x', scope: 'vault', expiresAt: T, unlockUntil: T })).toBe(true);
    expect(Value.Check(SaveSphereVaultTokenResponse, { token: 'dvt_x', scope: 'owner', expiresAt: T, unlockUntil: T })).toBe(false);
    expect(VAULT_TOKEN_PREFIX).toBe('dvt_');
    expect(HUB_BEARER_PREFIXES['vault-token']).toBe('dvt_');
    expect(HUB_CREDENTIAL_TYPES).toContain('vault-token');
  });

  it('adds the vault failure reasons and the token audit events', () => {
    for (const reason of ['no-vault', 'vault-exists', 'vault-locked', 'recovery-required', 'step-up-required', 'invalid-recovery-key', 'confirmation-required', 'stale-plan']) expect(SAVESPHERE_ERROR_REASONS).toContain(reason);
    for (const event of ['savesphere.vault-token-minted', 'savesphere.vault-token-denied']) expect(HUB_AUDIT_EVENTS).toContain(event);
  });

  it('the desktop session fields are a closed, optional pair on unlock and lock', () => {
    expect(Value.Check(SaveSphereVaultUnlockRequest, {})).toBe(true);
    expect(Value.Check(SaveSphereVaultUnlockRequest, { client: 'desktop' })).toBe(true);
    expect(Value.Check(SaveSphereVaultUnlockRequest, { client: 'phone' })).toBe(false);
    expect(Value.Check(SaveSphereVaultUnlockRequest, { client: 'desktop', reason: 'idle' })).toBe(false);
    expect(Value.Check(SaveSphereVaultLockRequest, {})).toBe(true);
    for (const reason of ['manual', 'idle', 'suspend', 'lock-screen', 'quit', 'token-expired']) expect(Value.Check(SaveSphereVaultLockRequest, { client: 'desktop', reason })).toBe(true);
    expect(Value.Check(SaveSphereVaultLockRequest, { client: 'desktop', reason: 'because' })).toBe(false);
    expect(Value.Check(SaveSphereVaultLockRequest, { extra: 1 })).toBe(false);
  });
});
