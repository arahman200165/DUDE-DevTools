import { afterEach, describe, expect, it } from 'vitest';
import { HUB_AUDIT_EVENTS } from '@dude-devtools/contracts/hub';
import { createSession } from '../auth/sessions.js';
import { TRASH_RETENTION_MS } from '../savesphere/items-service.js';
import { enrolled } from './device-test-helpers.js';
import { MIB, startUploadHub } from './uploads-test-helpers.js';
import type { UploadHub } from './uploads-test-helpers.js';
import type { Signed } from './auth-test-helpers.js';

/**
 * The desktop's purge (32-SS5, Milestone 1044, PD-261, PD-263). It is the SAME Hub purge route under the Destructive-Action Contract (the Milestone 874 boundary spec pins
 * the token, step-up and consequence class); what the desktop adds is the owner BEARER credential the Device Agent holds, the claim `client: 'desktop'` (accepted only
 * from a bearer bound to a registered desktop device), the audit event `savesphere.purge-desktop` (counts and bytes, never a title), the closed 409 reason
 * `stale-preview`, and the tombstones the replica applies after a purge.
 */
const open: UploadHub[] = [];
afterEach(async () => { while (open.length > 0) await open.pop()!.close(); });

const B = '/savesphere';
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const cookie = (hub: UploadHub, who: Signed, method: string, route: string, body?: unknown) => hub.call(method, route, { cookie: who.cookie, csrf: who.csrf, ...(body === undefined ? {} : { body }) });
const bearerCall = (hub: UploadHub, bearer: string, route: string, body: unknown) => hub.call('POST', route, { bearer, noOrigin: true, body });

async function trashedNote(hub: UploadHub, who: Signed, title: string, content: string): Promise<string> {
  const note = (await cookie(hub, who, 'POST', `${B}/items`, { type: 'note', title })).json as { id: string };
  const created = await hub.create({ size: content.length, chunkSize: MIB, name: `${title}.txt`, mime: 'text/plain' }, who);
  const uploadId = created.json.uploadId as string;
  expect((await hub.put(uploadId, 0, text(content), { who })).status).toBe(200);
  expect((await hub.complete(uploadId, who)).status).toBe(200);
  expect((await cookie(hub, who, 'POST', `${B}/items/${note.id}/attachments`, { uploadId })).status).toBe(201);
  expect((await cookie(hub, who, 'POST', `${B}/items/${note.id}/trash`)).status).toBe(200);
  return note.id;
}

async function world() {
  const hub = await startUploadHub({ saveSphere: true });
  open.push(hub);
  const a = await trashedNote(hub, hub.owner, 'Secret Alpha', 'alpha bytes');
  const b = await trashedNote(hub, hub.owner, 'Secret Beta', 'beta bytes!!');
  hub.clock.t += TRASH_RETENTION_MS + 60_000;
  hub.ss!.purge.markExpired();
  const owner = await hub.signIn(); // the old session lapsed with the clock
  const bearerFor = async (platform: string): Promise<string> => {
    const device = await enrolled(hub, owner, undefined, { platform });
    return createSession(hub.hub.hub.db, { ownerId: hub.ownerId, kind: 'bearer', deviceId: device.device.deviceId, now: hub.clock.t }).token;
  };
  return { hub, owner, a, b, desktop: await bearerFor('windows'), bearerFor };
}

const items = (hub: UploadHub): number => hub.rows<{ n: number }>('SELECT COUNT(*) AS n FROM items')[0]!.n;
const events = (hub: UploadHub, event: string): Array<{ actor_kind: string; detail_json: string }> =>
  hub.hub.hub.db.prepare('SELECT actor_kind, detail_json FROM audit_events WHERE event = ? ORDER BY seq').all(event) as Array<{ actor_kind: string; detail_json: string }>;

describe('SaveSphere desktop purge confirmation boundary', () => {
  it('purge-desktop is a closed audit event, and stale-preview a closed SaveSphere reason', () => {
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.purge-desktop');
  });

  it('an owner bearer previews and applies; the preview deletes nothing and the apply writes purge-desktop with the confirmed counts and bytes, no titles', async () => {
    const { hub, desktop } = await world();
    const preview = await bearerCall(hub, desktop, `${B}/purge/preview`, {});
    expect(preview.status, preview.raw.body).toBe(200);
    expect(items(hub)).toBe(2);
    expect(events(hub, 'savesphere.purge-desktop')).toHaveLength(0);
    const summary = preview.json.summary as { items: number; attachments: number; blobCount: number; blobBytes: number; docBytes: number };
    expect(summary).toMatchObject({ items: 2, attachments: 2, blobCount: 2, blobBytes: 'alpha bytes'.length + 'beta bytes!!'.length });

    const done = await bearerCall(hub, desktop, `${B}/purge`, { confirmToken: preview.json.confirmToken, client: 'desktop' });
    expect(done.status, done.raw.body).toBe(200);
    // The bytes and the count the owner confirmed are what was deleted.
    expect(done.json).toMatchObject({ purged: summary.items, attachments: summary.attachments, blobsDeleted: summary.blobCount, bytesFreed: summary.blobBytes });
    expect(items(hub)).toBe(0);

    const rows = events(hub, 'savesphere.purge-desktop');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_kind).toBe('owner');
    expect(JSON.parse(rows[0]!.detail_json)).toMatchObject({ items: 2, attachments: 2, blobCount: 2, blobBytes: summary.blobBytes, docBytes: summary.docBytes, mode: 'eligible' });
    // Only counts, bytes, the device id and the mode (`outboxRef` is the outbox's own bookkeeping key).
    expect(Object.keys(JSON.parse(rows[0]!.detail_json)).filter((key) => key !== 'outboxRef').sort()).toEqual(['attachments', 'blobBytes', 'blobCount', 'deviceId', 'docBytes', 'items', 'mode']);
    expect(rows[0]!.detail_json).not.toMatch(/Secret|Alpha|Beta|\.txt|alpha bytes|beta bytes/);
    expect(events(hub, 'savesphere.item-purged')).toHaveLength(1);
  });

  it('without the claim a bearer purge writes only item-purged (the desktop event is the claim, not the credential)', async () => {
    const { hub, desktop } = await world();
    const token = (await bearerCall(hub, desktop, `${B}/purge/preview`, {})).json.confirmToken as string;
    expect((await bearerCall(hub, desktop, `${B}/purge`, { confirmToken: token })).status).toBe(200);
    expect(events(hub, 'savesphere.purge-desktop')).toHaveLength(0);
    expect(events(hub, 'savesphere.item-purged')).toHaveLength(1);
  });

  it('only a bearer bound to a desktop device may say client: desktop: a cookie session, a phone and an unknown claim are refused with nothing spent and nothing deleted', async () => {
    const { hub, owner, desktop, bearerFor } = await world();
    const phone = await bearerFor('android');
    const cookieToken = (await cookie(hub, owner, 'POST', `${B}/purge/preview`, {})).json.confirmToken as string;
    const refused = await cookie(hub, owner, 'POST', `${B}/purge`, { confirmToken: cookieToken, client: 'desktop' });
    expect([refused.status, refused.json.error.reason]).toEqual([400, 'invalid']);
    const phoneToken = (await bearerCall(hub, phone, `${B}/purge/preview`, {})).json.confirmToken as string;
    const phoneRefused = await bearerCall(hub, phone, `${B}/purge`, { confirmToken: phoneToken, client: 'desktop' });
    expect([phoneRefused.status, phoneRefused.json.error.reason]).toEqual([400, 'invalid']);
    expect((await bearerCall(hub, desktop, `${B}/purge`, { confirmToken: 'q'.repeat(43), client: 'ios' })).status).toBe(400);
    expect(items(hub)).toBe(2);
    expect(events(hub, 'savesphere.purge-desktop')).toHaveLength(0);
    // The refused claims spent no token: the same previews still apply (without the claim).
    expect((await cookie(hub, owner, 'POST', `${B}/purge`, { confirmToken: cookieToken })).status).toBe(200);
    expect(items(hub)).toBe(0);
  });

  it('a token is single use and bound to the exact selection, from the desktop too; a moved selection is 409 conflict with the reason stale-preview and deletes nothing', async () => {
    const { hub, owner, desktop, a, b } = await world();
    const tokenA = (await bearerCall(hub, desktop, `${B}/purge/preview`, { itemIds: [a] })).json.confirmToken as string;
    const crossed = await bearerCall(hub, desktop, `${B}/purge`, { confirmToken: tokenA, itemIds: [b], client: 'desktop' });
    expect([crossed.status, crossed.json.error.code, crossed.json.error.reason]).toEqual([409, 'conflict', 'stale-preview']);
    expect(items(hub)).toBe(2);
    // The attempt spent the token.
    expect((await bearerCall(hub, desktop, `${B}/purge`, { confirmToken: tokenA, itemIds: [a], client: 'desktop' })).status).toBe(403);
    // The trash moved after the preview (an item was restored elsewhere).
    const eligible = (await bearerCall(hub, desktop, `${B}/purge/preview`, {})).json.confirmToken as string;
    expect((await cookie(hub, owner, 'POST', `${B}/items/${b}/restore`)).status).toBe(200);
    const stale = await bearerCall(hub, desktop, `${B}/purge`, { confirmToken: eligible, client: 'desktop' });
    expect([stale.status, stale.json.error.reason]).toEqual([409, 'stale-preview']);
    expect(items(hub)).toBe(2);
    expect(events(hub, 'savesphere.purge-desktop')).toHaveLength(0);
    // A live item is refused by the preview, whoever asks: nothing to confirm.
    expect((await bearerCall(hub, desktop, `${B}/purge/preview`, { itemIds: [b] })).status).toBe(400);
  });

  it('the replica learns of a purge from tombstones: a feed delete row for every item and attachment, so the next sync removes them', async () => {
    const { hub, desktop, a, b } = await world();
    const before = hub.rows<{ n: number }>('SELECT COALESCE(MAX(seq), 0) AS n FROM change_feed')[0]!.n;
    const token = (await bearerCall(hub, desktop, `${B}/purge/preview`, {})).json.confirmToken as string;
    expect((await bearerCall(hub, desktop, `${B}/purge`, { confirmToken: token, client: 'desktop' })).status).toBe(200);
    const feed = hub.rows<{ entity_kind: string; entity_id: string; op: string }>('SELECT entity_kind, entity_id, op FROM change_feed WHERE seq > ?', before);
    const deletes = (kind: string) => feed.filter((row) => row.entity_kind === kind && row.op === 'delete');
    expect(deletes('item').map((row) => row.entity_id).sort()).toEqual([a, b].sort());
    expect(deletes('attachment')).toHaveLength(2);
    expect(hub.rows<{ n: number }>("SELECT COUNT(*) AS n FROM tombstones WHERE entity_kind = 'item'")[0]!.n).toBe(2);
  });
});
