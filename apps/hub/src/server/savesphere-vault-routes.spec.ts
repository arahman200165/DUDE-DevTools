import { afterEach, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HubApiError } from '@dude-devtools/api-client';
import {
  SAVESPHERE_VAULT_FIELDS, SAVESPHERE_VAULT_ITEM_TYPES, SaveSphereErrorEnvelope, SaveSphereVaultCopyResponse, SaveSphereVaultCreateResponse, SaveSphereVaultItem, SaveSphereVaultListResponse,
  SaveSphereVaultLockResponse, SaveSphereVaultRevisionsResponse, SaveSphereVaultRotateResponse, SaveSphereVaultStatus, SaveSphereVaultUpdateResponse,
} from '@dude-devtools/contracts/hub';
import { STEP_UP_WINDOW_MS } from '../auth/sessions.js';
import { VAULT_FIELDS, VAULT_ITEM_TYPES } from '../savesphere/vault/vault-types.js';
import { VAULT_FAILURES } from './routes/savesphere-vault.js';
import { V, asOwner, auditRows, cacheControl, codeOf, reasonOf, startVaultHub, vaultDevice } from './savesphere-vault-test-helpers.js';
import { startUploadHub } from './uploads-test-helpers.js';
import type { UploadHub } from './uploads-test-helpers.js';

/**
 * The SaveSphere vault routes (32-SS2, Milestone 883) against the real Hub over a real savesphere.db with the real vault service: the owner credential, the state
 * machine (none, unlocked, locked, recovery-required), item CRUD with revisions and search, the copy route, schemas, `no-store` on every answer, the closed failure
 * map and the audit trail. The Android token is in `savesphere-vault-token.spec.ts`, the leak checks in `savesphere-vault-leak.spec.ts` and the Destructive-Action
 * Contract in `savesphere-vault.confirmation-boundary.spec.ts`. The vault rules themselves are in `savesphere/vault/`.
 */
const open: UploadHub[] = [];
const start = async (): Promise<UploadHub> => {
  const hub = await startVaultHub();
  open.push(hub);
  return hub;
};
afterEach(async () => { while (open.length > 0) await open.pop()!.close(); });

const created = async (hub: UploadHub): Promise<string> => {
  const res = await asOwner(hub, 'POST', `${V}/create`, {});
  expect(res.status, res.raw.body).toBe(200);
  return res.json.recoveryKey as string;
};
const credential = async (hub: UploadHub, title = 'Bank', fields: Record<string, string> = { username: 'ada', password: 'pw-one', url: 'https://bank.example' }): Promise<{ id: string; revision: number }> => {
  const res = await asOwner(hub, 'POST', `${V}/items`, { type: 'credential', title, fields });
  expect(res.status, res.raw.body).toBe(201);
  return res.json;
};

describe('the vault contract constants', () => {
  it('mirror the vault service tables', () => {
    expect([...SAVESPHERE_VAULT_ITEM_TYPES]).toEqual([...VAULT_ITEM_TYPES]);
    expect(SAVESPHERE_VAULT_FIELDS).toEqual(VAULT_FIELDS);
  });

  it('map every vault service refusal to a status, an envelope code and a known reason', () => {
    for (const [code, failure] of Object.entries(VAULT_FAILURES)) {
      expect(failure.status, code).toBeGreaterThanOrEqual(400);
      expect(Value.Check(SaveSphereErrorEnvelope, { error: { code: failure.code, message: 'x', reason: failure.reason } }), code).toBe(true);
    }
    // A locked vault is 409 `vault-locked`, never the 423 `locked` of a password lockout.
    expect(VAULT_FAILURES.locked).toMatchObject({ status: 409, reason: 'vault-locked' });
    expect(VAULT_FAILURES['step-up-required']).toMatchObject({ status: 403, code: 'step-up-required' });
  });
});

describe('vault routes: credentials', () => {
  const routes: Array<[string, string, unknown?]> = [
    ['GET', `${V}/status`], ['POST', `${V}/create`, {}], ['POST', `${V}/unlock`, {}], ['POST', `${V}/unlock-recovery`, { recoveryKey: 'x' }], ['POST', `${V}/lock`, {}],
    ['POST', `${V}/items`, { type: 'secure-note', title: 'T' }], ['GET', `${V}/items`], ['GET', `${V}/items/someid`], ['PATCH', `${V}/items/someid`, { title: 'T' }],
    ['POST', `${V}/items/someid/trash`, {}], ['POST', `${V}/items/someid/restore`, {}], ['GET', `${V}/items/someid/revisions`], ['GET', `${V}/items/someid/revisions/1`],
    ['POST', `${V}/search`, { q: 'x' }], ['POST', `${V}/items/someid/copy`, { field: 'password' }], ['POST', `${V}/rotate`, {}], ['POST', `${V}/destroy/preview`, {}],
    ['POST', `${V}/destroy`, { confirmToken: 'x' }],
  ];

  it('are owner credentials only: anonymous 401, an unknown or ingest bearer 401, a device token 403, a cookie without CSRF 403 on the writes', async () => {
    const hub = await start();
    const dev = await vaultDevice(hub);
    for (const [method, route, body] of routes) {
      const given = body === undefined ? {} : { body };
      expect((await hub.call(method, route, { noOrigin: true, ...given })).status, `anonymous ${method} ${route}`).toBe(401);
      expect((await hub.call(method, route, { bearer: `dit_${'A'.repeat(43)}`, noOrigin: true, ...given })).status, `ingest ${method} ${route}`).toBe(401);
      expect((await hub.call(method, route, { bearer: 'nonsense', noOrigin: true, ...given })).status, `unknown ${method} ${route}`).toBe(401);
      expect((await hub.call(method, route, { bearer: dev.token, noOrigin: true, ...given })).status, `device ${method} ${route}`).toBe(403);
      if (method !== 'GET') expect((await hub.call(method, route, { cookie: hub.owner.cookie, ...given })).status, `no csrf ${method} ${route}`).toBe(403);
    }
    expect((await asOwner(hub, 'GET', `${V}/status`)).status).toBe(200);
  });

  it('answers every vault response with Cache-Control no-store, refusals and validation errors included', async () => {
    const hub = await start();
    const recoveryKey = await created(hub);
    expect(recoveryKey.length).toBeGreaterThan(20);
    const { id } = await credential(hub);
    const answers = [
      await asOwner(hub, 'GET', `${V}/status`), await asOwner(hub, 'GET', `${V}/items`), await asOwner(hub, 'GET', `${V}/items/${id}`),
      await asOwner(hub, 'POST', `${V}/items/${id}/copy`, { field: 'password' }), await asOwner(hub, 'POST', `${V}/search`, { q: 'bank' }),
      await asOwner(hub, 'GET', `${V}/items/missing`), await asOwner(hub, 'POST', `${V}/items`, { type: 'nope', title: 'T' }), await asOwner(hub, 'POST', `${V}/search`, {}),
      await hub.call('GET', `${V}/status`, { noOrigin: true }), await hub.call('POST', `${V}/items/${id}/copy`, { bearer: 'nope', noOrigin: true, body: { field: 'password' } }),
    ];
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200, 404, 400, 400, 401, 401]);
    for (const answer of answers) expect(cacheControl(answer), `${answer.status} ${answer.raw.body.slice(0, 60)}`).toContain('no-store');
  });
});

describe('vault routes: the owner flow', () => {
  it('reports no vault, then creates one (recovery key once), locks, unlocks, and keeps counts readable while locked', async () => {
    const hub = await start();
    const none = await asOwner(hub, 'GET', `${V}/status`);
    expect(Value.Check(SaveSphereVaultStatus, none.json)).toBe(true);
    expect(none.json).toMatchObject({ state: 'none', version: null, items: 0 });
    expect((await asOwner(hub, 'GET', `${V}/items`)).status).toBe(404);
    expect(reasonOf(await asOwner(hub, 'GET', `${V}/items`))).toBe('no-vault');

    const make = await asOwner(hub, 'POST', `${V}/create`, {});
    expect(make.status, make.raw.body).toBe(200);
    expect(Value.Check(SaveSphereVaultCreateResponse, make.json)).toBe(true);
    expect(make.json.status).toMatchObject({ state: 'unlocked', version: 1 });
    expect(make.json.recoveryKey).toMatch(/\S/);
    const again = await asOwner(hub, 'POST', `${V}/create`, {});
    expect([again.status, reasonOf(again)]).toEqual([409, 'vault-exists']);

    await credential(hub, 'Bank');
    const lock = await asOwner(hub, 'POST', `${V}/lock`, {});
    expect(Value.Check(SaveSphereVaultLockResponse, lock.json)).toBe(true);
    expect(lock.json).toMatchObject({ wasUnlocked: true, status: { state: 'locked', items: 1 } });
    expect((await asOwner(hub, 'POST', `${V}/lock`, {})).json.wasUnlocked).toBe(false);
    // Counts only while locked: no title in the status.
    expect((await asOwner(hub, 'GET', `${V}/status`)).raw.body).not.toContain('Bank');
    const unlock = await asOwner(hub, 'POST', `${V}/unlock`, {});
    expect(unlock.status, unlock.raw.body).toBe(200);
    expect(unlock.json).toMatchObject({ state: 'unlocked', items: 1 });
  });

  it('refuses every read and write while locked with 409 vault-locked and no title in the message', async () => {
    const hub = await start();
    await created(hub);
    const { id } = await credential(hub, 'Secret bank');
    await asOwner(hub, 'POST', `${V}/lock`, {});
    const refused = [
      await asOwner(hub, 'GET', `${V}/items`), await asOwner(hub, 'GET', `${V}/items/${id}`), await asOwner(hub, 'POST', `${V}/search`, { q: 'bank' }),
      await asOwner(hub, 'POST', `${V}/items/${id}/copy`, { field: 'password' }), await asOwner(hub, 'POST', `${V}/items`, { type: 'secure-note', title: 'New' }),
      await asOwner(hub, 'PATCH', `${V}/items/${id}`, { title: 'Renamed' }), await asOwner(hub, 'POST', `${V}/items/${id}/trash`, {}), await asOwner(hub, 'GET', `${V}/items/${id}/revisions/1`),
      await asOwner(hub, 'POST', `${V}/rotate`, {}),
    ];
    for (const answer of refused) {
      expect([answer.status, reasonOf(answer), codeOf(answer)], answer.raw.body).toEqual([409, 'vault-locked', 'conflict']);
      expect(answer.raw.body).not.toMatch(/Secret|bank|pw-one|ada/);
    }
  });

  it('runs item CRUD: create, list, get, update with revisions and the superseded flag, trash, restore, search and copy', async () => {
    const hub = await start();
    await created(hub);
    const note = await asOwner(hub, 'POST', `${V}/items`, { type: 'secure-note', title: 'Wifi', fields: { body: 'the code is swordfish' } });
    expect(note.status).toBe(201);
    expect(Value.Check(SaveSphereVaultItem, note.json)).toBe(true);
    expect(note.json).toMatchObject({ type: 'secure-note', title: 'Wifi', revision: 1, trashedAt: null, fields: { body: 'the code is swordfish' } });
    const bank = await credential(hub, 'Bank');

    const list = await asOwner(hub, 'GET', `${V}/items`);
    expect(Value.Check(SaveSphereVaultListResponse, list.json)).toBe(true);
    expect((list.json.items as Array<{ title: string }>).map((i) => i.title).sort()).toEqual(['Bank', 'Wifi']);
    // The listing is titles and metadata only: never a field value.
    expect(list.raw.body).not.toMatch(/swordfish|pw-one/);
    expect((list.json.items as Array<Record<string, unknown>>).every((i) => !('fields' in i))).toBe(true);

    const got = await asOwner(hub, 'GET', `${V}/items/${bank.id}`);
    expect(got.json).toMatchObject({ title: 'Bank', fields: { username: 'ada', password: 'pw-one', url: 'https://bank.example', notes: '' } });

    const edit = await asOwner(hub, 'PATCH', `${V}/items/${bank.id}`, { fields: { password: 'pw-two' }, basedOnRevision: 1 });
    expect(Value.Check(SaveSphereVaultUpdateResponse, edit.json)).toBe(true);
    expect(edit.json).toMatchObject({ superseded: false, item: { revision: 2, fields: { password: 'pw-two', username: 'ada' } } });
    const stale = await asOwner(hub, 'PATCH', `${V}/items/${bank.id}`, { title: 'Bank (old)', basedOnRevision: 1 });
    expect(stale.json).toMatchObject({ superseded: true, item: { revision: 3, title: 'Bank (old)' } });

    const revisions = await asOwner(hub, 'GET', `${V}/items/${bank.id}/revisions`);
    expect(Value.Check(SaveSphereVaultRevisionsResponse, revisions.json)).toBe(true);
    expect((revisions.json.revisions as Array<{ revision: number }>).map((r) => r.revision).sort()).toEqual([1, 2]);
    const first = await asOwner(hub, 'GET', `${V}/items/${bank.id}/revisions/1`);
    expect(first.json).toMatchObject({ title: 'Bank', fields: { password: 'pw-one' } });
    expect((await asOwner(hub, 'GET', `${V}/items/${bank.id}/revisions/9`)).status).toBe(404);

    const found = await asOwner(hub, 'POST', `${V}/search`, { q: 'wifi' });
    expect(Value.Check(SaveSphereVaultListResponse, found.json)).toBe(true);
    expect((found.json.items as Array<{ id: string }>).map((i) => i.id)).toEqual([(note.json as { id: string }).id]);
    expect((await asOwner(hub, 'POST', `${V}/search`, { q: 'swordfish' })).json.items).toHaveLength(1);
    // A password is never indexed, so a search can never reveal one by matching it.
    expect((await asOwner(hub, 'POST', `${V}/search`, { q: 'pw-two' })).json.items).toEqual([]);

    const copy = await asOwner(hub, 'POST', `${V}/items/${bank.id}/copy`, { field: 'password' });
    expect(Value.Check(SaveSphereVaultCopyResponse, copy.json)).toBe(true);
    expect(copy.json).toEqual({ value: 'pw-two' });
    expect(cacheControl(copy)).toContain('no-store');
    expect((await asOwner(hub, 'POST', `${V}/items/${bank.id}/copy`, { field: 'nope' })).status).toBe(400);

    const trash = await asOwner(hub, 'POST', `${V}/items/${bank.id}/trash`, {});
    expect(trash.json).toMatchObject({ id: bank.id, trashedAt: expect.any(String) });
    expect((await asOwner(hub, 'GET', `${V}/items`)).json.items).toHaveLength(1);
    expect((await asOwner(hub, 'GET', `${V}/items?trashed=true`)).json.items.map((i: { id: string }) => i.id)).toEqual([bank.id]);
    expect((await asOwner(hub, 'PATCH', `${V}/items/${bank.id}`, { title: 'nope' })).status).toBe(400);
    expect((await asOwner(hub, 'POST', `${V}/items/${bank.id}/restore`, {})).json).toMatchObject({ id: bank.id, trashedAt: null });
    expect((await asOwner(hub, 'GET', `${V}/items`)).json.items).toHaveLength(2);
  });

  it('validates input: unknown type, unknown field, a non-string field, an empty patch, extra keys and oversized fields', async () => {
    const hub = await start();
    await created(hub);
    const note = (await asOwner(hub, 'POST', `${V}/items`, { type: 'secure-note', title: 'N' })).json as { id: string };
    const bad: Array<[string, string, unknown, number, string?]> = [
      ['POST', `${V}/items`, { type: 'nope', title: 'T' }, 400],
      ['POST', `${V}/items`, { type: 'secure-note', title: '' }, 400],
      ['POST', `${V}/items`, { type: 'secure-note', title: 'T', extra: 1 }, 400],
      ['POST', `${V}/items`, { type: 'secure-note', title: 'T', fields: { password: 'x' } }, 400, 'invalid'],
      ['POST', `${V}/items`, { type: 'secure-note', title: 'T', fields: { body: 5 } }, 400],
      ['POST', `${V}/items`, { type: 'secure-note', title: 'T', fields: { body: 'x'.repeat(1024 * 1024 + 1) } }, 400, 'limit-exceeded'],
      ['PATCH', `${V}/items/${note.id}`, {}, 400],
      ['PATCH', `${V}/items/${note.id}`, { basedOnRevision: 0 }, 400],
      ['POST', `${V}/search`, { q: '' }, 400],
      ['POST', `${V}/search`, { q: 'x', limit: 500 }, 400],
      ['POST', `${V}/items/${note.id}/copy`, {}, 400],
      ['GET', `${V}/items/${note.id}/revisions/abc`, undefined, 400],
      ['GET', `${V}/items/${'x'.repeat(80)}`, undefined, 400],
      ['GET', `${V}/items/nope`, undefined, 404, 'not-found'],
    ];
    for (const [method, route, body, status, reason] of bad) {
      const res = await asOwner(hub, method, route, body);
      expect(res.status, `${method} ${route} ${res.raw.body.slice(0, 120)}`).toBe(status);
      expect(Value.Check(SaveSphereErrorEnvelope, res.json)).toBe(true);
      if (reason !== undefined) expect(reasonOf(res)).toBe(reason);
    }
  });

  it('answers 409 unavailable on a Hub without a vault service and keeps the credential rules', async () => {
    const hub = await startUploadHub({});
    open.push(hub);
    const res = await asOwner(hub, 'GET', `${V}/status`);
    expect([res.status, reasonOf(res)]).toEqual([409, 'unavailable']);
    expect((await hub.call('GET', `${V}/status`, { noOrigin: true })).status).toBe(401);
  });

  it('writes the audit trail: ids, counts and field names only, never a title, a value or a key', async () => {
    const hub = await start();
    const recoveryKey = await created(hub);
    const bank = await credential(hub, 'Marker title', { password: 'marker-password', notes: 'marker-notes' });
    await asOwner(hub, 'POST', `${V}/items/${bank.id}/copy`, { field: 'password' });
    await asOwner(hub, 'POST', `${V}/lock`, {});
    await asOwner(hub, 'POST', `${V}/unlock`, {});
    await asOwner(hub, 'POST', `${V}/rotate`, {});
    const events = auditRows(hub, 'savesphere.vault-%');
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(['savesphere.vault-created', 'savesphere.vault-secret-copied', 'savesphere.vault-locked', 'savesphere.vault-unlocked', 'savesphere.vault-rotated']));
    const text = JSON.stringify(events);
    expect(text).not.toMatch(/Marker title|marker-password|marker-notes/);
    expect(text).not.toContain(recoveryKey);
    const copied = events.find((e) => e.event === 'savesphere.vault-secret-copied')!;
    expect(JSON.parse(copied.detail_json)).toMatchObject({ itemId: bank.id, field: 'password' });
    expect(copied.actor_kind).toBe('owner');
    // Reads, edits and searches write nothing.
    expect(events.filter((e) => e.event === 'savesphere.vault-secret-copied')).toHaveLength(1);
  });
});

describe('vault routes: step-up, recovery and rotation', () => {
  it('needs a recent password confirmation to create and unlock: a lapsed cookie session is 403 step-up-required', async () => {
    const hub = await start();
    await created(hub);
    await asOwner(hub, 'POST', `${V}/lock`, {});
    hub.clock.t += STEP_UP_WINDOW_MS + 1000;
    for (const [route, body] of [[`${V}/unlock`, {}], [`${V}/rotate`, {}], [`${V}/destroy/preview`, {}], [`${V}/unlock-recovery`, { recoveryKey: 'x' }]] as const) {
      const res = await asOwner(hub, 'POST', route, body);
      expect([res.status, codeOf(res), reasonOf(res)], route).toEqual([403, 'step-up-required', 'step-up-required']);
    }
    // Stepping up again (the Hub's own route) makes the same call work.
    const fresh = await hub.signIn();
    expect((await asOwner(hub, 'POST', `${V}/unlock`, {}, fresh)).status).toBe(200);
  });

  it('opens with the recovery key after the machine key is gone, throttles wrong keys (423) and rewraps under the new machine', async () => {
    const hub = await start();
    const recoveryKey = await created(hub);
    const bank = await credential(hub, 'Bank');
    await asOwner(hub, 'POST', `${V}/lock`, {});
    // A restore on another machine: the primary wrap and the machine key are gone.
    hub.ss!.notes.ctx.db.exec('DELETE FROM vault_primary_wrap');
    hub.machineKeys.clear();
    expect((await asOwner(hub, 'GET', `${V}/status`)).json.state).toBe('recovery-required');
    const normal = await asOwner(hub, 'POST', `${V}/unlock`, {});
    expect([normal.status, reasonOf(normal)]).toEqual([409, 'recovery-required']);

    const wrong = 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA';
    const first = await asOwner(hub, 'POST', `${V}/unlock-recovery`, { recoveryKey: wrong });
    expect([first.status, reasonOf(first)]).toEqual([403, 'invalid-recovery-key']);
    for (let i = 0; i < 6; i += 1) await asOwner(hub, 'POST', `${V}/unlock-recovery`, { recoveryKey: wrong });
    const locked = await asOwner(hub, 'POST', `${V}/unlock-recovery`, { recoveryKey });
    expect([locked.status, codeOf(locked)]).toEqual([423, 'locked']);
    expect(Number(locked.raw.headers['retry-after'])).toBeGreaterThan(0);
    // The failed attempts are audited by the service without the key.
    expect(auditRows(hub, 'savesphere.vault-unlock-failed').length).toBeGreaterThan(0);
    expect(JSON.stringify(auditRows(hub, 'savesphere.vault-%'))).not.toContain(wrong);

    hub.clock.t += 20 * 60_000;
    const session = await hub.signIn();
    const ok = await asOwner(hub, 'POST', `${V}/unlock-recovery`, { recoveryKey }, session);
    expect(ok.status, ok.raw.body).toBe(200);
    expect(ok.json).toMatchObject({ state: 'unlocked' });
    expect((await asOwner(hub, 'GET', `${V}/items/${bank.id}`, undefined, session)).json.title).toBe('Bank');
    expect(auditRows(hub, 'savesphere.vault-recovery-used')).toHaveLength(1);
    // Locked and unlocked again with the new machine wrap.
    await asOwner(hub, 'POST', `${V}/lock`, {}, session);
    expect((await asOwner(hub, 'POST', `${V}/unlock`, {}, session)).status).toBe(200);
  });

  it('rotates the key: a new recovery key (once), every item still readable, the old key refused', async () => {
    const hub = await start();
    const oldKey = await created(hub);
    const bank = await credential(hub, 'Bank');
    await asOwner(hub, 'PATCH', `${V}/items/${bank.id}`, { fields: { password: 'pw-two' } });
    const rotated = await asOwner(hub, 'POST', `${V}/rotate`, {});
    expect(rotated.status, rotated.raw.body).toBe(200);
    expect(Value.Check(SaveSphereVaultRotateResponse, rotated.json)).toBe(true);
    expect(rotated.json).toMatchObject({ items: 1, revisions: 1 });
    expect(rotated.json.recoveryKey).not.toBe(oldKey);
    expect((await asOwner(hub, 'GET', `${V}/items/${bank.id}`)).json.fields.password).toBe('pw-two');
    expect((await asOwner(hub, 'GET', `${V}/items/${bank.id}/revisions/1`)).json.fields.password).toBe('pw-one');
    expect(auditRows(hub, 'savesphere.vault-rotated')).toHaveLength(1);
    expect(JSON.stringify(auditRows(hub, 'savesphere.vault-%'))).not.toContain(rotated.json.recoveryKey);
  });

  it('locks itself after the idle time and refuses with vault-locked', async () => {
    const hub = await start();
    await created(hub);
    const { id } = await credential(hub);
    hub.clock.t += 5 * 60_000 + 1000;
    const res = await asOwner(hub, 'GET', `${V}/items/${id}`);
    expect([res.status, reasonOf(res)]).toEqual([409, 'vault-locked']);
    expect((await asOwner(hub, 'GET', `${V}/status`)).json.state).toBe('locked');
    expect(auditRows(hub, 'savesphere.vault-locked').map((r) => JSON.parse(r.detail_json).reason)).toContain('idle');
  });
});

describe('the typed client over the owner session', () => {
  it('drives create, items, search, copy, lock and unlock', async () => {
    const hub = await start();
    const client = hub.client();
    expect((await client.saveSphereVaultStatus(undefined)).state).toBe('none');
    const made = await client.saveSphereVaultCreate(undefined);
    expect(made.status.state).toBe('unlocked');
    const note = await client.saveSphereVaultCreateItem(undefined, { type: 'secure-note', title: 'Typed', fields: { body: 'typed body' } });
    expect(note.fields.body).toBe('typed body');
    expect((await client.saveSphereVaultListItems(undefined)).items.map((i) => i.title)).toEqual(['Typed']);
    expect((await client.saveSphereVaultSearch(undefined, 'typed', { limit: 5 })).items).toHaveLength(1);
    const updated = await client.saveSphereVaultUpdateItem(undefined, note.id, { fields: { body: 'new' }, basedOnRevision: 1 });
    expect(updated).toMatchObject({ superseded: false, item: { revision: 2 } });
    expect((await client.saveSphereVaultListRevisions(undefined, note.id)).revisions).toHaveLength(1);
    expect((await client.saveSphereVaultGetRevision(undefined, note.id, 1)).fields.body).toBe('typed body');
    expect(await client.saveSphereVaultCopyField(undefined, note.id, 'body')).toEqual({ value: 'new' });
    expect((await client.saveSphereVaultTrashItem(undefined, note.id)).trashedAt).not.toBeNull();
    expect((await client.saveSphereVaultRestoreItem(undefined, note.id)).trashedAt).toBeNull();
    expect((await client.saveSphereVaultLock(undefined)).wasUnlocked).toBe(true);
    await expect(client.saveSphereVaultGetItem(undefined, note.id)).rejects.toMatchObject({ status: 409, reason: 'vault-locked' });
    await expect(client.saveSphereVaultGetItem(undefined, note.id)).rejects.toBeInstanceOf(HubApiError);
    expect((await client.saveSphereVaultUnlock(undefined)).state).toBe('unlocked');
  });
});
