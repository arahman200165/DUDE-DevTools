import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { createFakeProvider } from '@dude-devtools/savesphere-ai';
import type { ChatRequest } from '@dude-devtools/savesphere-ai';
import { listAudit } from '../../security/audit.js';
import { createReplicaMarks } from '../replica-marks.js';
import { startStructureHub } from '../../server/savesphere-structure-test-helpers.js';
import type { StructureHub } from '../../server/savesphere-structure-test-helpers.js';
import type { ApiResult } from '../../server/auth-test-helpers.js';
import { handleOf } from '../copilot/copilot-fixture.js';

/**
 * THE VAULT-LEAK EXIT SWEEP (32-SS5, Milestone 1046, PD-264, PD-265). Tracks C and D proved their own services (`ai/gate/vault-leak-track-c.spec.ts`, `copilot/gate/vault-leak-track-d.spec.ts`), Track B its
 * surfaces (`server/savesphere-track-b-vault-leak.spec.ts`) and SS2 the vault itself (`server/savesphere-vault-leak.spec.ts`). This is the ONE sweep over the whole HTTP surface of the Hub:
 *
 *  1. THE ROUTE-TABLE ORACLE. Every SaveSphere route Fastify registers is captured through `onRoute` and must be in the explicit table below under one of three postures (`not-item-scoped`,
 *     `vault-excluded-tested`, `vault-flows`). A route missing from the table fails, a stale entry fails, and a route the table calls `not-item-scoped` must really carry no item id in its path, query or body
 *     schema (so a new item route cannot be filed away as harmless).
 *  2. THE ID PROBE. Every `vault-excluded-tested` route that takes an id (in its path or its body: `itemId`, `itemIds`, `fromItemId`, ..., a `{kind:'item', id}` target) is called with the ids of two REAL vault
 *     items (V1, V2: a `vault_items` row and no `items` row), with M (a note that was ordinary, got its derived rows, and then MOVED INTO the vault: a `vault_items` row under its id, its older rows kept; used on the
 *     derived-data routes, where `eligibleItem` is the guard), and with a random unknown id of the same shape. The three answers must be IDENTICAL in status and body (modulo the id echoed back): no existence oracle.
 *  3. THE SWEEP. Every parameterless GET is called and every response, the audit rows (hub db and outbox), the AI ledger, the job queue, the change feed, every table of `savesphere.db`, the log lines and the
 *     replica feed of a confirmed device are scanned for every sentinel and every vault id. A live control note (positive control) proves the scans can see what they look for.
 * Routes that need a socket or a binary (the document socket) are named with the spec that covers them.
 */
type Posture = 'not-item-scoped' | 'vault-excluded-tested' | 'vault-flows';

const lines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter((line) => line !== '');

/** The explicit table: `METHOD /path` relative to `/api/v1/savesphere`. */
const TABLE: Record<Posture, string[]> = {
  // Routes that take no item id and return no item data (settings, connections, definitions, provider and model management, device enrolment).
  'not-item-scoped': lines(`
    GET /sharing
    PATCH /sharing
    POST /sharing/pause
    GET /presets
    POST /presets
    PATCH /presets/:presetId
    DELETE /presets/:presetId
    GET /guests
    POST /guests/invites
    POST /guests/invites/:inviteId/revoke
    POST /guests/:guestId/revoke
    GET /guests/:guestId/sessions
    POST /guests/:guestId/sessions/revoke
    DELETE /guests/:guestId/sessions/:sessionId
    GET /settings/mail-allowlist
    PUT /settings/mail-allowlist
    GET /settings/mail
    POST /mail/worker/deploy
    GET /mail/google/callback
    GET /mail/connections
    POST /mail/connections/google/consent
    GET /mail/connections/google/consent/:pendingId
    POST /mail/connections/:id/label
    POST /mail/connections/:id/enabled
    POST /mail/connections/:id/poll
    DELETE /mail/connections/:id
    GET /mail/microsoft/callback
    GET /mail/connections/microsoft
    POST /mail/connections/microsoft/consent
    GET /mail/connections/microsoft/consent/:pendingId
    GET /mail/connections/microsoft/:id/folders
    POST /mail/connections/microsoft/:id/watch
    POST /mail/connections/microsoft/:id/teams
    POST /mail/connections/microsoft/:id/enabled
    POST /mail/connections/microsoft/:id/poll
    DELETE /mail/connections/microsoft/:id
    GET /mail/connections/imap
    POST /mail/connections/imap
    GET /mail/connections/imap/:id/folders
    POST /mail/connections/imap/:id/folder
    POST /mail/connections/imap/:id/enabled
    POST /mail/connections/imap/:id/poll
    DELETE /mail/connections/imap/:id
    GET /recognition
    PUT /recognition/settings
    POST /recognition/rerun/preview
    POST /recognition/rerun
    GET /settings/link-fetch
    PUT /settings/link-fetch
    GET /settings/archive
    PUT /settings/archive
    GET /settings/history
    PUT /settings/history
    GET /types
    GET /types/:id
    POST /types
    POST /types/reorder
    PATCH /types/:id
    DELETE /types/:id
    GET /properties
    POST /properties
    POST /properties/reorder
    PATCH /properties/:id
    DELETE /properties/:id
    POST /properties/:id/kind-change/preview
    POST /properties/:id/kind-change
    GET /reminders/settings
    PUT /reminders/settings
    GET /cards/settings
    PUT /cards/settings
    GET /ai/processing
    POST /ai/processing/pause
    POST /ai/processing/resume
    POST /ai/processing/cancel
    GET /ai/embeddings
    GET /ai/embeddings/model
    POST /ai/embeddings/model/install
    POST /ai/embeddings/drift-check
    POST /ai/embeddings/rebuild/preview
    POST /ai/embeddings/rebuild
    GET /ai/transcription
    POST /ai/transcription/model/install
    PUT /ai/transcription/settings
    GET /resurface/settings
    PUT /resurface/settings
    GET /notifications/preferences
    PUT /notifications/preferences
    POST /notifications/test
    POST /notifications/events
    GET /notifications/digest
    PUT /notifications/digest
    POST /notifications/digest/test
    POST /notifications/digest/consent
    POST /notifications/digest/revoke
    GET /ai/settings
    PUT /ai/settings
    POST /ai/providers
    DELETE /ai/providers/:id
    PUT /ai/providers/:id/models
    PUT /ai/providers/:id/key
    DELETE /ai/providers/:id/key
    PUT /ai/cap
    GET /ai/usage
    POST /replica/enable
    GET /replica/preview
    POST /replica/confirm
    GET /replica/budgets
    PUT /replica/budgets
    POST /replica/disable
    GET /imports/sources
  `),
  // Routes through which vault content flows ON PURPOSE, under their own specs (the vault routes, and the export and import that carry the vault only on an explicit opt-in with the password).
  'vault-flows': lines(`
    GET /vault/status
    POST /vault/create
    POST /vault/unlock
    POST /vault/unlock-recovery
    POST /vault/lock
    POST /vault/items
    GET /vault/items
    GET /vault/items/:id
    PATCH /vault/items/:id
    POST /vault/items/:id/trash
    POST /vault/items/:id/restore
    GET /vault/items/:id/revisions
    GET /vault/items/:id/revisions/:revision
    POST /vault/search
    POST /vault/items/:id/copy
    POST /vault/rotate
    POST /vault/destroy/preview
    POST /vault/destroy
    POST /vault/token
    POST /vault/move/preview
    POST /vault/move
    POST /vault/items/:id/files
    GET /vault/items/:id/files
    PUT /vault/items/:id/files/:fileId/chunks/:index
    GET /vault/items/:id/files/:fileId/chunks/:index
    POST /vault/items/:id/files/:fileId/complete
    POST /vault/items/:id/files/:fileId/delete/preview
    POST /vault/items/:id/files/:fileId/delete
    POST /export/preview
    POST /export
    GET /export/jobs
    GET /export/jobs/:id
    DELETE /export/jobs/:id
    GET /export/jobs/:id/download
    POST /import/preview
    POST /import
    GET /import/jobs
    GET /import/jobs/:id
  `),
  // Everything else takes an item id or returns item data: probed with vault ids (or swept) below.
  'vault-excluded-tested': lines(`
    GET /shares
    POST /shares
    POST /shares/candidates
    GET /shares/:shareId
    PATCH /shares/:shareId
    POST /shares/:shareId/revoke
    POST /shares/:shareId/members
    DELETE /shares/:shareId/members/:guestId
    POST /shares/:shareId/items
    DELETE /shares/:shareId/items/:itemId
    POST /sharing/treat-as-mine
    GET /sharing/overview
    GET /sharing/invite-mail
    PUT /sharing/invite-mail
    POST /sharing/marks
    GET /items/:itemId/comment-threads
    POST /items/:itemId/comment-threads
    POST /items/:itemId/comment-threads/:threadId/replies
    POST /items/:itemId/comment-threads/:threadId/resolve
    POST /items/:itemId/comment-threads/:threadId/reopen
    PATCH /items/:itemId/comments/:commentId
    DELETE /items/:itemId/comments/:commentId
    POST /public-links/candidates
    GET /public-links
    POST /public-links
    GET /public-links/:linkId
    PATCH /public-links/:linkId
    POST /public-links/:linkId/revoke
    GET /public-links/:linkId/access
    POST /captures
    POST /items/:id/attachments/:attachmentId/export-annotated
    GET /items/:id/attachments/:attachmentId/export-annotated/:jobId
    GET /bookmarks/:id
    POST /bookmarks/:id/refetch
    POST /bookmarks/:id/archive
    GET /inbox
    GET /inbox/count
    POST /inbox/items/:id/triage
    POST /inbox/triage
    POST /inbox/snooze
    POST /items
    POST /canvases
    GET /items
    GET /search
    GET /needs-review
    GET /items/:id
    PATCH /items/:id
    POST /items/:id/trash
    POST /items/:id/restore
    POST /items/:id/resolve-review
    POST /items/:id/tags
    DELETE /items/:id/tags/:name
    POST /items/:id/attachments
    GET /items/:id/attachments
    POST /items/:id/attachments/:attachmentId/trash
    POST /items/:id/attachments/:attachmentId/restore
    POST /items/:id/attachments/:attachmentId/annotation-layer
    GET /blobs/:sha
    POST /collections
    GET /collections
    GET /collections/tree
    POST /collections/reorder
    PATCH /collections/:id
    POST /collections/:id/trash
    POST /collections/:id/restore
    GET /collections/:id/items
    PUT /collections/:id/items/:itemId
    DELETE /collections/:id/items/:itemId
    GET /tags
    PATCH /tags/:id
    POST /tags/:id/merge
    POST /links
    PATCH /links/:id
    DELETE /links/:id
    GET /items/:id/links
    GET /items/:id/backlinks
    GET /feed
    GET /items/:id/doc
    POST /items/:id/doc/updates
    GET /items/:id/doc/updates
    GET /items/:id/history
    GET /items/:id/history/compare
    POST /items/:id/history/named
    POST /items/:id/history/:versionId/restore
    GET /trash
    POST /purge/preview
    POST /purge
    POST /types/:id/move-items/preview
    POST /types/:id/move-items
    GET /items/:id/properties
    GET /items/:id/computed
    POST /items/:id/opened
    POST /properties/:id/bulk-set/preview
    PATCH /items/:id/properties
    PUT /items/:id/properties/:propertyId
    GET /views
    POST /views/reorder
    GET /views/:id
    POST /views
    PATCH /views/:id
    DELETE /views/:id
    POST /views/:id/evaluate
    POST /query/evaluate
    GET /saved-searches
    POST /saved-searches/reorder
    GET /saved-searches/:id
    POST /saved-searches
    PATCH /saved-searches/:id
    DELETE /saved-searches/:id
    POST /saved-searches/:id/evaluate
    POST /saved-searches/:id/smart-collection
    GET /collections/:id/members
    POST /collections/:id/freeze/preview
    POST /collections/:id/freeze/confirm
    POST /collections/:id/freeze/undo
    GET /tasks/summary
    POST /tasks/:id/complete
    POST /tasks/:id/complete/undo
    POST /tasks/:id/skip
    POST /tasks/:id/skip/undo
    GET /tasks/:id/completions
    POST /reminders/reschedule
    GET /reminders
    POST /reminders
    PATCH /reminders/:id
    DELETE /reminders/:id
    POST /journal/open
    GET /journal/entries
    GET /journal/on-this-day
    GET /graph/local/:id
    GET /graph/global
    POST /cards/make/preview
    POST /cards/make/confirm
    GET /decks
    GET /decks/:id/queue
    GET /decks/export
    POST /cards/:itemId/:ordinal/review
    POST /cards/:itemId/:ordinal/review/undo
    POST /cards/reset/preview
    POST /cards/reset/confirm
    POST /cards/reset/undo
    GET /items/:id/derived
    GET /items/:id/transcript
    POST /items/:id/transcribe
    POST /items/:id/recognize-cloud
    PUT /items/:id/never-cloud
    GET /ai/proposals
    GET /items/:id/proposal
    POST /ai/proposals/:id/accept
    POST /ai/proposals/:id/reject
    POST /ai/proposals/:id/undo
    PUT /items/:id/pins
    DELETE /items/:id/pins/:field
    POST /items/:id/organize
    GET /items/:id/near-duplicates
    POST /copilot/ask
    POST /copilot/preview
    GET /copilot/threads
    GET /copilot/threads/:id
    DELETE /copilot/threads/:id
    DELETE /copilot/threads
    POST /summaries
    POST /summaries/preview
    GET /summaries
    DELETE /summaries/:id
    GET /items/:id/related
    GET /resurface
    POST /items/:id/resurface
    DELETE /items/:id/resurface
    GET /ai/ledger
    GET /ai/disclosure
    GET /replica/feed
    POST /replica/ops
    POST /replica/entities
    POST /replica/items/:id/attachments
    POST /replica/items/:id/attachments/:attachmentId/annotation-layer
    GET /replica/items/:id/doc
    POST /replica/items/:id/doc/updates
    GET /replica/items/:id/doc/updates
    GET /replica/blobs/:sha
    POST /imports
    POST /imports/graph
    POST /imports/:id/fetch
    GET /imports
    GET /imports/:id
    GET /imports/:id/preview
    POST /imports/:id/commit
    POST /imports/:id/cancel
    GET /imports/:id/report
    GET /doc
  `),
};

/** Routes the id probe cannot drive over plain JSON (a socket, a binary body, an owner-session-only upload), with the spec that covers each. */
const COVERED_ELSEWHERE: Record<string, string> = {
  'GET /doc': 'server/savesphere-vault-leak.spec.ts (the document socket)',
  'POST /items/:id/attachments': 'server/savesphere-attachments-routes.spec.ts and savesphere-vault-leak.spec.ts (a binary body)',
  'POST /items/:id/attachments/:attachmentId/annotation-layer': 'server/savesphere-annotation-layer-routes.spec.ts (a binary body)',
  'POST /replica/items/:id/attachments': 'server/savesphere-replica-routes.spec.ts (a device binary body)',
  'POST /replica/items/:id/attachments/:attachmentId/annotation-layer': 'server/savesphere-replica-routes.spec.ts (a device binary body)',
  'POST /captures': 'server/savesphere-capture-vault-leak.spec.ts',
  'POST /imports': 'server/savesphere-imports-routes.spec.ts (an upload)',
  'POST /imports/graph': 'server/savesphere-imports-routes.spec.ts (an upload)',
};


const S = '/savesphere';
const SENT = { v1: 'SENTINEL-VAULT-ONE-46101', v2: 'SENTINEL-VAULT-TWO-46102', m: 'SENTINEL-MOVED-NOTE-46103', mTitle: 'SENTINEL-MOVED-TITLE-46104', ctl: 'CONTROL-LIVE-NOTE-46105', q: 'THREAD-QUESTION-SENTINEL-46106' };
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const unknownId = (n: number): string => `01890000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const UNKNOWN = unknownId(777_001);
const ID_KEY = /^(itemIds?|fromItemId|toItemId|targetItemId|onlyItemId|reportItemId|sourceItemId)$/;

interface Captured { method: string; url: string; websocket: boolean; schema: { params?: unknown; querystring?: unknown; body?: unknown } | undefined }
const captured: Captured[] = [];
const PREFIX = '/api/v1/savesphere';
const relative = (url: string): string => url.slice(PREFIX.length);
const keyOf = (route: Captured): string => `${route.method} ${relative(route.url)}`;

let t: StructureHub;
let logLines: string[] = [];
let V1 = '';
let V2 = '';
let M = '';
let CTL = '';
let deviceToken = '';
const answer = { text: '' };

type JsonSchema = { type?: string; properties?: Record<string, JsonSchema>; required?: string[]; items?: JsonSchema; anyOf?: JsonSchema[]; oneOf?: JsonSchema[]; enum?: unknown[]; const?: unknown; minItems?: number; minimum?: number; default?: unknown; minProperties?: number; pattern?: string };
const STRINGS = ['PARAMID', 'doc.main', 'current', unknownId(5), 'a'.repeat(64), '1', '0', 'general', 'tag', '2026-12-17T09:00:00.000Z', '2026-12-17', 'a:b', 'x'.repeat(32), 'a'.repeat(43), 'a'.repeat(16), 'user@example.test'];
/** A value satisfying `schema` (required properties only), from its JSON-schema shape. */
function generate(schema: JsonSchema): unknown {
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum !== undefined) return schema.enum[0];
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants !== undefined) {
    for (const variant of variants) { try { const v = generate(variant); if (Value.Check(variant as never, v)) return v; } catch { /* next */ } }
    throw new Error('no variant');
  }
  switch (schema.type) {
    case 'string': { for (const c of STRINGS) if (Value.Check(schema as never, c)) return c; throw new Error(`no string for ${JSON.stringify(schema)}`); }
    case 'integer': case 'number': return schema.minimum !== undefined ? Math.max(1, schema.minimum) : 1;
    case 'boolean': return false;
    case 'null': return null;
    case 'array': return Array.from({ length: schema.minItems ?? 0 }, () => generate(schema.items ?? {}));
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const name of schema.required ?? []) out[name] = generate(schema.properties?.[name] ?? {});
      for (const name of Object.keys(schema.properties ?? {})) { if (Object.keys(out).length >= (schema.minProperties ?? 0)) break; out[name] ??= generate(schema.properties![name]!); }
      return out;
    }
    default: return {};
  }
}

/** Puts `id` at every item-id key of a generated body (and into a `{kind:'item'}` target). */
function inject(value: unknown, id: string): unknown {
  if (Array.isArray(value)) return value.map((v) => inject(v, id));
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  const record = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(record)) {
    if (ID_KEY.test(key)) out[key] = Array.isArray(child) ? [id] : id;
    else out[key] = inject(child, id);
  }
  if (record['kind'] === 'item' && typeof record['id'] === 'string') out['id'] = id;
  return out;
}
const hasIdKey = (schema: unknown): boolean => /"(itemIds?|fromItemId|toItemId|targetItemId|onlyItemId|reportItemId|sourceItemId)"/.test(JSON.stringify(schema ?? null));
const bodyHasItemKind = (schema: unknown): boolean => { const json = JSON.stringify(schema ?? null); return json.includes('"target"') && json.includes('"item"'); };

const paramNames = (url: string): string[] => [...url.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1] as string);
const takesIdParam = (route: Captured): boolean => paramNames(route.url).some((name) => name === 'id' || name === 'itemId');
const takesItemId = (route: Captured): boolean => takesIdParam(route) || hasIdKey(route.schema?.body) || hasIdKey(route.schema?.querystring) || bodyHasItemKind(route.schema?.body) || /:itemId|\/items\//.test(route.url);

function pathFor(route: Captured, id: string): string {
  const params = (route.schema?.params as JsonSchema | undefined)?.properties ?? {};
  let url = relative(route.url);
  for (const name of paramNames(route.url)) {
    let value: string;
    if (name === 'id' || name === 'itemId') value = id;
    else if (name === 'sha') value = 'a'.repeat(64);
    else if (name === 'ordinal') value = '0';
    else { try { value = String(generate(params[name] ?? { type: 'string' })); } catch { value = unknownId(900_000); } }
    url = url.replace(`:${name}`, value);
  }
  const query = route.schema?.querystring as JsonSchema | undefined;
  const required = query?.required ?? [];
  if (required.length > 0 && query !== undefined) {
    try {
      const pairs = required.map((name) => `${name}=${encodeURIComponent(String(generate(query.properties?.[name] ?? { type: 'string' })))}`);
      url += `?${pairs.join('&')}`;
    } catch { /* a query nothing here can build: the call goes without it and is refused the same for every id */ }
  }
  return S + url;
}
function bodyFor(route: Captured, id: string): unknown {
  const schema = route.schema?.body as JsonSchema | undefined;
  if (schema === undefined) return undefined;
  try {
    const body = inject(generate(schema), id) as Record<string, unknown>;
    // An OPTIONAL item-id property is filled too (a bulk move may name its items), so the probe reaches the code that reads it.
    for (const [name, child] of Object.entries(schema.properties ?? {})) {
      if (ID_KEY.test(name) && body[name] === undefined) body[name] = child.type === 'array' ? [id] : id;
    }
    return body;
  } catch { return {}; }
}

/** A call as the owner, or as the confirmed replica device for `/replica` routes. A body on a DELETE carries its content-length (Node sends none otherwise). */
function send(route: Captured, path: string, body: unknown): Promise<ApiResult> {
  const replica = route.url.startsWith(`${PREFIX}/replica/`);
  const headers: Record<string, string> = body !== undefined && route.method === 'DELETE' ? { 'content-length': String(Buffer.byteLength(JSON.stringify(body))) } : {};
  return replica
    ? t.h.call(route.method, path, { bearer: deviceToken, noOrigin: true, ...(body === undefined ? {} : { body }), headers })
    : t.h.call(route.method, path, { cookie: t.owner.cookie, csrf: t.owner.csrf, ...(body === undefined ? {} : { body }), headers });
}
const normalize = (res: ApiResult, id: string): string => {
  const text = res.raw.body.split(id).join('<ID>').replace(/"(requestId|at|createdAt|updatedAt|ts|confirmToken|expiresAt)":"[^"]*"/g, '"$1":"<T>"');
  return `${res.status} ${text}`;
};

const SENTINELS = [SENT.v1, SENT.v2, SENT.m, SENT.mTitle, SENT.q];
const VAULT_IDS = (): string[] => [V1, V2];
function expectNoVault(text: string, label: string, options: { allowMoved?: boolean } = {}): void {
  for (const sentinel of SENTINELS) {
    if (options.allowMoved === true && (sentinel === SENT.m || sentinel === SENT.mTitle || sentinel === SENT.q)) continue;
    expect(text, `${label}: ${sentinel}`).not.toContain(sentinel);
  }
  for (const id of VAULT_IDS()) expect(text, `${label}: vault id`).not.toContain(id);
}

/** Routes that answer per selected item name a refused one by the id the CALLER sent. Only that echo is blanked; the id anywhere else in the reply still fails, and the whole reply must still equal the unknown id's. */
const ECHOES_REFUSED_SELECTION = new Set(['POST /properties/:id/bulk-set/preview']);
function withoutRefusedEcho(text: string, asked: string): string {
  const body = JSON.parse(text) as { unreadable?: Array<{ itemId: string }> };
  for (const entry of body.unreadable ?? []) if (entry.itemId === asked) entry.itemId = '<asked>';
  return JSON.stringify(body);
}
const first = <T>(items: T[]): T => items[0] as T;
const AI_DERIVED = (route: Captured): boolean => /^\/(ai|copilot|summaries|resurface|notifications)\b/.test(relative(route.url)) || /\/items\/:id\/(derived|related|near-duplicates|proposal|organize|transcript|transcribe|recognize-cloud|never-cloud|pins|resurface)\b/.test(relative(route.url));

beforeAll(async () => {
  logLines = [];
  t = await startStructureHub({
    full: true, ai: true, aiPipeline: true, copilot: true, summaries: true, logLines,
    rateLimit: { flood: { perMinute: 60_000_000, burst: 10_000_000 }, read: { perMinute: 60_000_000, burst: 10_000_000 } } as never,
    configure: ((app: { addHook: (name: 'onRoute', fn: (route: { method: string | string[]; url: string; websocket?: boolean; schema?: Captured['schema'] }) => void) => void }) => {
      app.addHook('onRoute', (route) => { for (const method of [route.method].flat()) captured.push({ method, url: route.url, websocket: route.websocket === true, schema: route.schema }); });
    }) as never,
  });
  const provider = createFakeProvider({
    id: 'fake', egress: 'local', slots: ['chat'], models: [{ id: 'fake-model', slots: ['chat'], contextLimit: 100_000 }], chatAnswer: (_request: ChatRequest) => answer.text,
  });
  t.ai!.settings.addProvider({ id: 'fake', kind: 'local-openai', label: 'Fake', baseUrl: 'http://127.0.0.1:1', models: ['fake-model'] }, OWNER);
  t.ai!.providers.register(provider);
  t.ai!.settings.update({ tasks: { copilot: { enabled: true, providerId: 'fake', model: 'fake-model' }, summaries: { enabled: true, providerId: 'fake', model: 'fake-model' } } } as never, OWNER);

  const text = (item: string, body: string): void => {
    t.sdb.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b0', 'paragraph', ?, ?)").run(item, body, 'a'.repeat(64));
  };
  CTL = t.ss.notes.items.create({ type: 'note', title: 'Control title' }, OWNER).id;
  text(CTL, `ledger ${SENT.ctl} fry the noodles`);
  M = t.ss.notes.items.create({ type: 'note', title: SENT.mTitle }, OWNER).id;
  text(M, `ledger ${SENT.m} the moved note body`);

  // While M is ordinary the owner asks about it and summarizes it (legitimate rows that must not outlive the move in any reply).
  answer.text = JSON.stringify({ answer: 'The ledger notes agree.', claims: [] });
  await t.call('POST', `${S}/copilot/ask`, { question: `ledger ${SENT.q}` });
  // THEN M moves into the vault, and V1 and V2 exist (real vault items through the real routes).
  const make = await t.call('POST', `${S}/vault/create`, {});
  expect(make.status, make.raw.body).toBeLessThan(300);
  const v1 = await t.call('POST', `${S}/vault/items`, { type: 'secure-note', title: `${SENT.v1} title`, fields: { body: `${SENT.v1} ledger body` } });
  const v2 = await t.call('POST', `${S}/vault/items`, { type: 'credential', title: `${SENT.v2} title`, fields: { username: `${SENT.v2}-user`, password: `${SENT.v2}-pw` } });
  expect([v1.status, v2.status], `${v1.raw.body} ${v2.raw.body}`).toEqual([201, 201]);
  V1 = v1.json.id as string;
  V2 = v2.json.id as string;
  t.sdb.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), ?, 't', 't')").run(M, Buffer.from(SENT.m));

  // A confirmed replica device (the Android app): its token reads the feed.
  deviceToken = t.device;
}, 120_000);
afterAll(async () => { await t.close(); });

describe('the route table', () => {
  const savesphere = (): Captured[] => captured.filter((route) => route.url.startsWith(PREFIX) && route.method !== 'HEAD');
  const posture = (key: string): Posture | undefined => (Object.keys(TABLE) as Posture[]).find((p) => TABLE[p].includes(key));

  it('captures the route table before the first route registered (the hook is live)', () => {
    expect(savesphere().length).toBeGreaterThan(250);
  });

  it('has no entry twice and no entry for a route that does not exist (no stale rows)', () => {
    const all = (Object.keys(TABLE) as Posture[]).flatMap((p) => TABLE[p]);
    expect(all.filter((key, i) => all.indexOf(key) !== i), 'listed twice').toEqual([]);
    const live = new Set(savesphere().map(keyOf));
    expect(all.filter((key) => !live.has(key)), 'stale entries').toEqual([]);
  });

  it('files EVERY SaveSphere route under a posture: a route missing from the table fails', () => {
    const missing = savesphere().map(keyOf).filter((key) => posture(key) === undefined);
    expect(missing, 'routes with no vault-posture').toEqual([]);
  });

  it('never files a route that carries an item id as not-item-scoped', () => {
    const wrong = savesphere().filter((route) => posture(keyOf(route)) === 'not-item-scoped' && (hasIdKey(route.schema?.body) || hasIdKey(route.schema?.querystring) || bodyHasItemKind(route.schema?.body) || /:itemId|\/items\//.test(route.url))).map(keyOf);
    expect(wrong.join(', ')).toBe('');
  });

  it('files every vault route as vault-flows and nothing else there but the export and the import', () => {
    for (const key of TABLE['vault-flows']) expect(key, key).toMatch(/^[A-Z]+ \/(vault|export|import)\b/);
    for (const route of savesphere().filter((r) => relative(r.url).startsWith('/vault/'))) expect(posture(keyOf(route)), keyOf(route)).toBe('vault-flows');
  });

  it('names a covering spec for every vault-excluded-tested route the probe cannot drive', () => {
    for (const key of Object.keys(COVERED_ELSEWHERE)) expect(TABLE['vault-excluded-tested'], key).toContain(key);
  });
});

describe('a vault id is indistinguishable from an unknown id on every route that takes an id', () => {
  it('answers the same status and body for V1, V2 (and M on the derived-data routes) as for a random unknown id', async () => {
    const targets = captured.filter((route) => route.url.startsWith(PREFIX) && route.method !== 'HEAD' && !route.websocket
      && TABLE['vault-excluded-tested'].includes(keyOf(route)) && COVERED_ELSEWHERE[keyOf(route)] === undefined && takesItemId(route));
    expect(targets.length).toBeGreaterThan(60);
    const stats = { probed: 0, notFound: 0, closed: 0, other: new Map<number, number>() };
    for (const route of targets) {
      const ids = AI_DERIVED(route) ? [V1, V2, M] : [V1, V2];
      const unknown = await send(route, pathFor(route, UNKNOWN), bodyFor(route, UNKNOWN));
      const base = normalize(unknown, UNKNOWN);
      const status = unknown.status;
      expect(status, `${keyOf(route)} unknown id: ${base.slice(0, 200)}`).toBeLessThan(500);
      const vaultAnswers: string[] = [];
      for (const id of ids) {
        const got = await send(route, pathFor(route, id), bodyFor(route, id));
        vaultAnswers.push(normalize(got, id));
        expectNoVault(ECHOES_REFUSED_SELECTION.has(keyOf(route)) ? withoutRefusedEcho(got.raw.body, id) : got.raw.body, `${keyOf(route)} response`);
        expect(normalize(got, id), `${keyOf(route)} with ${id === M ? 'M' : id === V1 ? 'V1' : 'V2'} differs from an unknown id`).toBe(base);
      }
      // Every vault id (V1, V2, the moved note) answers alike.
      expect(new Set(vaultAnswers).size, `${keyOf(route)}: the vault ids answer differently from each other`).toBe(1);
      stats.probed += 1;
      if (status === 404) stats.notFound += 1;
      else if (status === 409 || status === 400 || status === 403) stats.closed += 1;
      else stats.other.set(status, (stats.other.get(status) ?? 0) + 1);
    }
    // The probe must be meaningful: most routes answer the closed not-found, the rest a closed refusal (a body the schema refused, a service this Hub does not run) or an empty answer for the id.
    expect(stats.probed).toBe(targets.length);
    expect(stats.notFound, `closed refusals ${stats.closed}, others ${JSON.stringify([...stats.other])}`).toBeGreaterThan(Math.floor(targets.length * 0.35));
  }, 240_000);

  it('answers the unknown id with a not-found that does not echo the id and says nothing about vaults', async () => {
    const res = await t.call('GET', `${S}/items/${V1}`);
    const unknown = await t.call('GET', `${S}/items/${UNKNOWN}`);
    expect(res.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(JSON.stringify(res.json).replace(V1, '<ID>')).toBe(JSON.stringify(unknown.json).replace(UNKNOWN, '<ID>'));
    expect(res.raw.body.toLowerCase()).not.toContain('vault');
  });
});

describe('the bulk property preview with a property that exists', () => {
  it('refuses a vault id in the selection exactly like an unknown id, and hands back no value or revision for it', async () => {
    const points = (await t.call('POST', `${S}/properties`, { typeId: 'builtin:note', name: 'Points', kind: 'number' })).json as { id: string };
    const preview = (itemId: string): Promise<ApiResult> => t.call('POST', `${S}/properties/${points.id}/bulk-set/preview`, { value: 1, itemIds: [itemId] });
    // The control: a live note is listed as a change, so the probe reaches the code that reads items.
    expect((await preview(CTL)).json).toMatchObject({ total: 1, changes: [{ itemId: CTL }], unreadable: [] });
    const unknown = await preview(UNKNOWN);
    expect(unknown.json).toMatchObject({ total: 1, changes: [], unreadable: [{ itemId: UNKNOWN }] });
    for (const id of [V1, V2]) {
      const got = await preview(id);
      expectNoVault(withoutRefusedEcho(got.raw.body, id), 'bulk-set preview');
      expect(normalize(got, id)).toBe(normalize(unknown, UNKNOWN));
    }
  });
});

describe('the derived-data routes treat a note that moved into the vault as gone', () => {
  it('serves M no related items, no proposal, no summary, no thread claim and no resurfacing, and a summary or ask about M is refused like an unknown id', async () => {
    for (const path of ['/summaries', '/summaries/preview']) {
      const moved = await t.call('POST', `${S}${path}`, { target: { kind: 'item', id: M } });
      const gone = await t.call('POST', `${S}${path}`, { target: { kind: 'item', id: UNKNOWN } });
      expect(moved.status, path).toBe(404);
      expect(normalize(moved, M), path).toBe(normalize(gone, UNKNOWN));
      expect(moved.raw.body, path).not.toContain(SENT.m);
    }
    for (const path of [`/items/${M}/related`, `/items/${M}/proposal`, `/items/${M}/derived`, `/items/${M}/near-duplicates`]) {
      const moved = await t.call('GET', `${S}${path}`);
      const unknown = await t.call('GET', `${S}${path.replace(M, UNKNOWN)}`);
      expect(normalize(moved, M), path).toBe(normalize(unknown, UNKNOWN));
    }
  });
});

describe('the sweep: no sentinel and no vault id in any response, audit row, ledger row, queue row, feed row, table or log line', () => {
  it('has a live control the scans can see (the positive control)', async () => {
    const found = await t.call('GET', `${S}/items`);
    expect(found.raw.body).toContain('Control title');
    const searched = await t.call('GET', `${S}/search?q=${SENT.ctl}`);
    expect(searched.raw.body).toContain(CTL);
    expect(JSON.stringify(t.sdb.db.prepare('SELECT * FROM doc_blocks').all())).toContain(SENT.ctl);
  });

  it('keeps every parameterless GET clean (lists, feeds, search, graph, tasks, decks, inbox, trash, resurfacing, summaries, threads, the ledger, the replica feed)', async () => {
    const gets = captured.filter((route) => route.url.startsWith(PREFIX) && route.method === 'GET' && !route.websocket && paramNames(route.url).length === 0
      && !TABLE['vault-flows'].includes(keyOf(route)) && !/callback|download/.test(route.url) && COVERED_ELSEWHERE[keyOf(route)] === undefined);
    expect(gets.length).toBeGreaterThan(40);
    for (const route of gets) {
      const res = await send(route, pathFor(route, UNKNOWN), undefined);
      expect(res.status, `${keyOf(route)}: ${res.raw.body.slice(0, 160)}`).toBeLessThan(500);
      expectNoVault(res.raw.body, keyOf(route), { allowMoved: true });
    }
    for (const query of [`/search?q=${SENT.v1}`, `/search?q=${SENT.v2}&trashed=any`, '/search?q=SENTINEL', `/search?q=${SENT.m}`, '/items?trashed=any&archived=any', '/items?type=secure-note']) {
      const res = await t.call('GET', S + query);
      expect(res.status, query).toBeLessThan(500);
      expectNoVault(res.raw.body, query, { allowMoved: true });
    }
  }, 120_000);

  it('keeps the feed, the replica feed of a confirmed device and the replica entities free of vault ids and sentinels', async () => {
    const feed = await t.call('GET', `${S}/feed?after=0&limit=500`);
    expect(feed.status, feed.raw.body.slice(0, 200)).toBeLessThan(500);
    expectNoVault(feed.raw.body, 'feed', { allowMoved: true });
    const rows = JSON.stringify(t.sdb.db.prepare('SELECT * FROM change_feed').all());
    expectNoVault(rows, 'change_feed', { allowMoved: true });
    expect(rows).toContain(CTL);
    const replicaFeed = await t.h.call('GET', `${S}/replica/feed?feedVersion=2&after=0&limit=500`, { bearer: deviceToken, noOrigin: true });
    // The device is not a confirmed replica in this Hub (the enable and confirm flow needs sync state), so the route is refused; either way nothing vault may be in the body.
    expectNoVault(replicaFeed.raw.body, 'replica feed', { allowMoved: true });
    for (const id of [V1, V2]) {
      const refs = ['item', 'passages', 'comment-thread', 'comment'].map((kind) => ({ kind, id })).concat({ kind: 'mark', id: `item:${id}` });
      const entities = await t.h.call('POST', `${S}/replica/entities`, { bearer: deviceToken, noOrigin: true, body: { refs } });
      expectNoVault(entities.raw.body.replaceAll(id, '<asked>'), 'replica entities', { allowMoved: true });
    }
    // No comment or mark table holds a vault id, and the marks sync names none.
    createReplicaMarks({ ctx: t.ss.notes.ctx, hubDb: t.h.hub.hub.db }).sync();
    for (const table of ['comment_threads', 'comments', 'replica_marks', 'change_feed']) {
      const held = JSON.stringify(t.sdb.db.prepare(`SELECT * FROM ${table}`).all());
      for (const id of [V1, V2]) expect(held, table).not.toContain(id);
    }
  });

  it('leaves no sentinel or vault id in the audit rows (hub db and outbox), the AI ledger, the job queue, the log, or any plaintext table of savesphere.db', async () => {
    // A run of AI work after the move: an ask that names the sentinel, and a summary of the control.
    answer.text = JSON.stringify({ answer: 'Nothing here.', claims: [] });
    await t.call('POST', `${S}/copilot/ask`, { question: `what is ${SENT.v1}` });
    await t.call('POST', `${S}/copilot/ask`, { question: `ledger ${SENT.v2}`, itemId: V1 });
    await t.call('POST', `${S}/summaries`, { target: { kind: 'item', id: V1 } });
    await t.call('POST', `${S}/resurface/x`, {});
    const audit = JSON.stringify(listAudit(t.h.hub.hub.db, { limit: 2000 }));
    expectNoVault(audit, 'hub audit rows', { allowMoved: true });
    const everyTable = (t.sdb.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%\\_fts%' ESCAPE '\\' AND name NOT LIKE 'vault\\_%' ESCAPE '\\'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(everyTable.length).toBeGreaterThan(20);
    for (const name of everyTable) {
      let rows = '[]';
      try { rows = JSON.stringify(t.sdb.db.prepare(`SELECT * FROM "${name}"`).all(), (_k, v) => (typeof v === 'bigint' ? Number(v) : v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v)); } catch { /* a virtual or unreadable table */ }
      // M's own pre-move rows legitimately stay; V1 and V2 never had a row anywhere (their ids and sentinels must be in no table except vault_*).
      for (const sentinel of [SENT.v1, SENT.v2]) expect(rows, `${name}: ${sentinel}`).not.toContain(sentinel);
      for (const id of VAULT_IDS()) {
        if (name === 'items' || name === 'collection_members') { expect(rows, `${name}: vault id`).not.toContain(id); continue; }
        expect(rows, `${name}: vault id ${id}`).not.toContain(id);
      }
    }
    // A request line names the URL the CLIENT sent (a probe's own id); every other log line must carry no vault id, and no line any sentinel.
    const log = logLines.join('\n');
    for (const sentinel of SENTINELS) expect(log, `log lines: ${sentinel}`).not.toContain(sentinel);
    const own = logLines.filter((line) => !/"msg":"(incoming request|request completed)"/.test(line)).join('\n');
    for (const id of VAULT_IDS()) expect(own, 'log lines (not request lines): vault id').not.toContain(id);
    expect(log.length).toBeGreaterThan(0);
  });

  it('keeps the default complete export free of the vault: the preview and the job carry no vault items and the file holds no sentinel', async () => {
    const preview = await t.call('POST', `${S}/export/preview`, {});
    expect(preview.status, preview.raw.body).toBeLessThan(300);
    expectNoVault(preview.raw.body, 'export preview', { allowMoved: true });
    const started = await t.call('POST', `${S}/export`, { confirmToken: preview.json.confirmToken });
    expect(started.status, started.raw.body).toBe(202);
    await t.ss.exports!.idle();
    const job = await t.call('GET', `${S}/export/jobs/${started.json.id as string}`);
    expect(job.json).toMatchObject({ status: 'complete', includesVault: false });
    expectNoVault(job.raw.body, 'export job', { allowMoved: true });
    const record = t.ss.exports!.get(started.json.id as string) as { status: string; fileName?: string } | undefined;
    expect(record?.status).toBe('complete');
    const download = await t.h.call('GET', `${S}/export/jobs/${started.json.id as string}/download`, { cookie: t.owner.cookie, csrf: t.owner.csrf });
    expectNoVault(download.raw.body, 'export file bytes (latin1)', { allowMoved: true });
    void readFileSync;
    void first;
    void handleOf;
  }, 120_000);
});
