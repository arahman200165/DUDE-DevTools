import { afterEach, describe, expect, it } from 'vitest';
import { HUB_AUDIT_EVENTS, SAVESPHERE_VAULT_DESKTOP_LOCK_REASONS } from '@dude-devtools/contracts/hub';
import { OWNER_PASSWORD, V, asBearer, asOwner, auditRows, mintVaultToken, reasonOf, startVaultHub, vaultDevice } from './savesphere-vault-test-helpers.js';
import type { UploadHub } from './uploads-test-helpers.js';

/**
 * The desktop vault session's Hub side (32-SS5, Milestone 1043, PD-261, PD-263): `client: 'desktop'` on `unlock` and `lock` ALSO writes `savesphere.vault-desktop-unlock` / `-lock` (device id, a count or a
 * boolean and a closed reason, never a title, a field, a token or the password), only for a vault token whose device is a desktop platform, next to the vault service's own rows.
 */
const open: UploadHub[] = [];
const start = async (): Promise<UploadHub> => {
  const hub = await startVaultHub();
  open.push(hub);
  return hub;
};
afterEach(async () => { while (open.length > 0) await open.pop()!.close(); });

const created = async (hub: UploadHub): Promise<void> => { expect((await asOwner(hub, 'POST', `${V}/create`, {})).status).toBe(200); await asOwner(hub, 'POST', `${V}/lock`, {}); };

describe('the desktop audit events', () => {
  it('are in the closed audit list', () => {
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.vault-desktop-unlock');
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.vault-desktop-lock');
    expect(SAVESPHERE_VAULT_DESKTOP_LOCK_REASONS).toEqual(['manual', 'idle', 'suspend', 'lock-screen', 'quit', 'token-expired']);
  });

  it('are written for a desktop device with client desktop, next to the service rows, and hold ids, a count and a reason only', async () => {
    const hub = await start();
    await created(hub);
    const dev = await vaultDevice(hub, 'windows');
    const { token } = await mintVaultToken(hub, dev);
    const t = (method: string, path: string, body?: unknown) => asBearer(hub, token, method, `${V}${path}`, body);

    expect((await t('POST', '/unlock', { client: 'desktop' })).json.state).toBe('unlocked');
    const made = await t('POST', '/items', { type: 'secure-note', title: 'Secret title', fields: { body: 'secret body text' } });
    expect(made.status).toBe(201);
    const locked = await t('POST', '/lock', { client: 'desktop', reason: 'idle' });
    expect(locked.json.wasUnlocked).toBe(true);

    const events = auditRows(hub, 'savesphere.vault-%');
    const names = events.map((e) => e.event);
    expect(names).toContain('savesphere.vault-unlocked');
    expect(names).toContain('savesphere.vault-locked');
    const desktopUnlock = events.find((e) => e.event === 'savesphere.vault-desktop-unlock')!;
    const desktopLock = events.find((e) => e.event === 'savesphere.vault-desktop-lock')!;
    expect([desktopUnlock.actor_kind, desktopUnlock.actor_id, desktopUnlock.outcome]).toEqual(['device', dev.id, 'success']);
    expect(JSON.parse(desktopUnlock.detail_json)).toEqual({ deviceId: dev.id, items: 0 });
    expect(JSON.parse(desktopLock.detail_json)).toEqual({ deviceId: dev.id, wasUnlocked: true, reason: 'idle' });
    const everything = JSON.stringify(hub.hub.hub.db.prepare('SELECT * FROM audit_events').all());
    expect(everything).not.toContain(token);
    expect(everything).not.toContain(OWNER_PASSWORD);
    expect(everything).not.toMatch(/Secret title|secret body text/);
  });

  it('are not written without the field: the same routes from any other client keep their old behavior', async () => {
    const hub = await start();
    await created(hub);
    const dev = await vaultDevice(hub, 'windows');
    const { token } = await mintVaultToken(hub, dev);
    expect((await asBearer(hub, token, 'POST', `${V}/unlock`, {})).status).toBe(200);
    expect((await asBearer(hub, token, 'POST', `${V}/lock`, {})).status).toBe(200);
    expect(auditRows(hub, 'savesphere.vault-desktop-%')).toEqual([]);
  });

  it('are refused (400 invalid, nothing written, the vault untouched) for a phone, for an owner session and for a reason without the client field', async () => {
    const hub = await start();
    await created(hub);
    const phone = await vaultDevice(hub, 'android');
    const { token: phoneToken } = await mintVaultToken(hub, phone);
    const refused = await asBearer(hub, phoneToken, 'POST', `${V}/unlock`, { client: 'desktop' });
    expect(refused.status).toBe(400);
    expect(reasonOf(refused)).toBe('invalid');
    expect((await asBearer(hub, phoneToken, 'GET', `${V}/status`)).json.state).toBe('locked');

    const owner = await asOwner(hub, 'POST', `${V}/unlock`, { client: 'desktop' });
    expect(owner.status).toBe(400);
    expect(reasonOf(await asOwner(hub, 'POST', `${V}/lock`, { client: 'desktop', reason: 'idle' }))).toBe('invalid');

    const dev = await vaultDevice(hub, 'windows');
    const { token } = await mintVaultToken(hub, dev);
    expect((await asBearer(hub, token, 'POST', `${V}/lock`, { reason: 'idle' })).status).toBe(400);
    expect((await asBearer(hub, token, 'POST', `${V}/lock`, { client: 'desktop', reason: 'because' })).status).toBe(400);
    expect((await asBearer(hub, token, 'POST', `${V}/lock`, { client: 'desktop', extra: 1 })).status).toBe(400);
    expect(auditRows(hub, 'savesphere.vault-desktop-%')).toEqual([]);
  });

  it('are not written when the unlock itself fails', async () => {
    const hub = await start();
    // No vault yet: the service answers 404 no-vault and nothing desktop-specific is audited.
    const dev = await vaultDevice(hub, 'windows');
    const { token } = await mintVaultToken(hub, dev);
    const res = await asBearer(hub, token, 'POST', `${V}/unlock`, { client: 'desktop' });
    expect(res.status).toBe(404);
    expect(auditRows(hub, 'savesphere.vault-desktop-%')).toEqual([]);
  });
});
