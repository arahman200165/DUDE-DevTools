import { afterEach, describe, expect, it } from 'vitest';
import { downloadVaultFile, uploadVaultFile } from '@dude-devtools/api-client';
import { SAVESPHERE_VAULT_FILE_CHUNK_BYTES } from '@dude-devtools/contracts/hub';
import { V, asBearer, asOwner, auditRows, bearerClient, cacheControl, mintVaultToken, reasonOf, startVaultHub, vaultDevice } from './savesphere-vault-test-helpers.js';
import type { UploadHub } from './uploads-test-helpers.js';

/** Vault files through the routes and the typed client (32-SS6, Milestone 1088): the vault routes' credentials, the two-step delete and nothing plain at rest. */
const open: UploadHub[] = [];
afterEach(async () => { while (open.length > 0) await open.pop()!.close(); });

const MARKER = 'vaultfilemarkerqx';

describe('vault files through the routes', () => {
  it('adds, lists, downloads and deletes (two steps) with a vault token; a device token is refused and nothing is stored in the clear', async () => {
    const hub = await startVaultHub();
    open.push(hub);
    expect((await asOwner(hub, 'POST', `${V}/create`, {})).status).toBe(200);
    const device = await vaultDevice(hub);
    const { token } = await mintVaultToken(hub, device);
    const client = bearerClient(hub);
    const auth = token;
    const item = await client.saveSphereVaultCreateItem(auth, { type: 'secure-note', title: 'Scans', fields: { body: '' } });

    const bytes = new Uint8Array(SAVESPHERE_VAULT_FILE_CHUNK_BYTES + 11).map((_, i) => MARKER.charCodeAt(i % MARKER.length));
    const added = await uploadVaultFile(client, auth, item.id, { name: `${MARKER}.pdf`, type: 'application/pdf', size: bytes.length, slice: async (a, b) => bytes.slice(a, b) });
    expect(added).toMatchObject({ name: `${MARKER}.pdf`, type: 'application/pdf', size: bytes.length, chunkCount: 2 });
    expect((await client.saveSphereVaultListFiles(auth, item.id)).files).toEqual([added]);
    const got: Uint8Array[] = [];
    await downloadVaultFile(client, auth, item.id, added, (chunk) => { got.push(chunk); });
    expect(Buffer.concat(got).equals(Buffer.from(bytes))).toBe(true);

    for (const table of ['vault_files', 'vault_file_chunks', 'audit_outbox']) {
      const rows = hub.sdb.db.prepare(`SELECT * FROM ${table}`).all() as unknown as Array<Record<string, unknown>>;
      expect(rows.some((row) => Object.values(row).some((v) => Buffer.from(v instanceof Uint8Array ? v : String(v)).includes(MARKER))), table).toBe(false);
    }
    expect((hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM blobs').get() as { n: number }).n).toBe(0);
    expect(auditRows(hub, 'savesphere.vault-file-added')).toHaveLength(1);

    const chunkPath = `${V}/items/${item.id}/files/${added.id}/chunks/0`;
    const refused = await asBearer(hub, device.token, 'GET', chunkPath);
    expect(refused.status).toBe(403);
    expect((await asOwner(hub, 'GET', chunkPath)).status).toBe(200);
    expect(cacheControl(await asOwner(hub, 'GET', chunkPath))).toBe('no-store');

    // Delete: no token, a made-up token, then the preview's token once.
    const del = `${V}/items/${item.id}/files/${added.id}/delete`;
    expect((await asBearer(hub, token, 'POST', del, {})).status).toBe(400);
    expect(reasonOf(await asBearer(hub, token, 'POST', del, { confirmToken: 'q'.repeat(43) }))).toBe('confirmation-required');
    const preview = await client.saveSphereVaultDeleteFilePreview(auth, item.id, added.id);
    expect(preview).toMatchObject({ name: `${MARKER}.pdf`, size: bytes.length, consequenceClass: ['database-write'] });
    expect((await client.saveSphereVaultListFiles(auth, item.id)).files).toHaveLength(1);
    await client.saveSphereVaultDeleteFile(auth, item.id, added.id, preview.confirmToken);
    expect((await client.saveSphereVaultListFiles(auth, item.id)).files).toEqual([]);
    expect((hub.sdb.db.prepare('SELECT COUNT(*) AS n FROM vault_file_chunks').get() as { n: number }).n).toBe(0);

    await client.saveSphereVaultLock(auth);
    await expect(client.saveSphereVaultListFiles(auth, item.id)).rejects.toMatchObject({ reason: 'vault-locked' });
  });
});
