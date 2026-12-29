// Spike 1052: which routes accept which credential today. Temporary Hub in a temp directory; nothing real is touched.
// The dummy-input generator is copied from apps/hub/src/server/route-gating.spec.ts.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { Value } from 'typebox/value';
import { createSession } from '../../../../../apps/hub/src/auth/sessions.js';
import { ensureLayout } from '../../../../../apps/hub/src/config/data-dir.js';
import { openSaveSphereDb } from '../../../../../apps/hub/src/savesphere-db/open.js';
import { findGatingException } from '../../../../../apps/hub/src/security/route-gating-allowlist.js';
import { startAuthHub } from '../../../../../apps/hub/src/server/auth-test-helpers.js';
import { enrolled } from '../../../../../apps/hub/src/server/device-test-helpers.js';
import { makeWebRoot, request, tempDir } from '../../../../../apps/hub/src/server/test-helpers.js';

interface CapturedRoute { method: string; url: string; websocket: boolean; schema: { params?: unknown; querystring?: unknown; body?: unknown } | undefined }
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const STRING_CANDIDATES = [
  'PARAMID', '123e4567-e89b-42d3-a456-426614174000', 'a'.repeat(43), 'a'.repeat(64), 'a'.repeat(86), '1', '0', 'AAAA-AAAA-AAAA-AAAA', 'abc-def',
  '2026-10-27T00:00:00.000Z', '2026-10-27', 'markdown-doc:m1', 'a:b', 'a.b', 'general', 'dude-1', 'a'.repeat(20), 'a'.repeat(8), '0123456789abcdef', 'a'.repeat(16), 'a'.repeat(32), 'f'.repeat(40), 'x'.repeat(32), 'meta.1', 'user@example.com', 'https://example.com/', '08:00',
];

type JsonSchema = { type?: string; properties?: Record<string, JsonSchema>; required?: string[]; items?: JsonSchema; anyOf?: JsonSchema[]; oneOf?: JsonSchema[]; enum?: unknown[]; const?: unknown; minItems?: number; minimum?: number; default?: unknown; minLength?: number; minProperties?: number };

/** A value that satisfies `schema`, built from its JSON-schema shape (required properties only). `Value.Create` cannot do this for pattern and unique-array schemas. */
function generate(schema: JsonSchema): unknown {
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum !== undefined) return schema.enum[0];
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants !== undefined) {
    for (const variant of variants) { try { const v = generate(variant); if (Value.Check(variant as never, v)) return v; } catch { /* next variant */ } }
    throw new Error('no variant could be generated');
  }
  switch (schema.type) {
    case 'string': {
      for (const candidate of STRING_CANDIDATES) if (Value.Check(schema as never, candidate)) return candidate;
      throw new Error(`no string candidate satisfies ${JSON.stringify(schema)}`);
    }
    case 'integer': case 'number': return schema.minimum !== undefined ? Math.max(1, schema.minimum) : 1;
    case 'boolean': return false;
    case 'null': return null;
    case 'array': {
      const count = schema.minItems ?? 0;
      return Array.from({ length: count }, () => generate(schema.items ?? {}));
    }
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const name of schema.required ?? []) out[name] = generate(schema.properties?.[name] ?? {});
      // An all-optional object that must not be empty (`minProperties`) gets its first optional properties.
      for (const name of Object.keys(schema.properties ?? {})) { if (Object.keys(out).length >= (schema.minProperties ?? 0)) break; out[name] ??= generate(schema.properties![name]!); }
      return out;
    }
    default: return {};
  }
}

/** A schema-valid dummy for a route's params, query or body, or undefined when the route declares none. Throws when the schema cannot be satisfied, so a route is never probed with input that fails validation before authentication. */
function dummyFor(schema: unknown): unknown {
  if (schema === undefined) return undefined;
  const value = generate(schema as JsonSchema);
  if (!Value.Check(schema as never, value)) throw new Error(`generated input does not satisfy ${JSON.stringify(schema).slice(0, 200)}`);
  return value;
}

function concretePath(route: CapturedRoute): string {
  const params = (dummyFor(route.schema?.params) ?? {}) as Record<string, unknown>;
  const raw = route.url.replace(/:([A-Za-z]+)/g, (_m, name: string) => encodeURIComponent(String(params[name] ?? 'PARAMID')));
  const query = dummyFor(route.schema?.querystring);
  if (query === undefined || typeof query !== 'object' || query === null) return raw;
  const search = new URLSearchParams(Object.entries(query as Record<string, unknown>).map(([k, v]) => [k, String(v)])).toString();
  return search === '' ? raw : `${raw}?${search}`;
}


it('records, per route, what a device token, an owner bearer and a non-stepped-up owner cookie get', async () => {
  const routes: CapturedRoute[] = [];
  const root = tempDir('spike-identity-');
  const opened = openSaveSphereDb(ensureLayout(root));
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const h = await startAuthHub({
    dataRoot: root, config: { webRoot: makeWebRoot() }, ingest: { db: opened.store.db },
    rateLimit: { flood: { perMinute: 600_000, burst: 100_000 } },
    configure: (app: any) => app.addHook('onRoute', (r: any) => { for (const method of [r.method].flat()) routes.push({ method, url: r.url, websocket: r.websocket === true, schema: r.schema }); }),
  });
  const owner = await h.signIn();
  const { token: deviceTok, device } = await enrolled(h, owner);
  const db = h.hub.hub.db;
  const host = `localhost:${h.hub.port}`;
  const send = async (route: CapturedRoute, headers: Record<string, string>) => {
    const body = MUTATING.has(route.method) ? dummyFor(route.schema?.body) : undefined;
    const all: Record<string, string> = { host, ...headers };
    if (body !== undefined) { all['content-type'] = 'application/json'; all['content-length'] = String(Buffer.byteLength(JSON.stringify(body))); }
    return request(h.hub.port, h.hub.tls.certPem, concretePath(route), { method: route.method, headers: all, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  };
  const rows: Array<{ route: string; device: number; bearer: number; cookie: number; cookieStepUp: boolean }> = [];
  for (const route of routes) {
    if (route.websocket || route.method === 'HEAD' || findGatingException(route.method, route.url) !== undefined) continue;
    const d = await send(route, { authorization: `Bearer ${deviceTok}` });
    // A fresh session per probe: some routes end the session that calls them.
    const b = createSession(db, { ownerId: h.ownerId, kind: 'bearer', deviceId: device.deviceId, now: h.clock.t });
    const br = await send(route, { authorization: `Bearer ${b.token}` });
    const c = createSession(db, { ownerId: h.ownerId, kind: 'cookie', now: h.clock.t, steppedUp: false });
    const cr = await send(route, { cookie: `__Host-dude_session=${c.token}`, origin: `https://${host}`, 'x-dude-csrf': c.csrfToken! });
    rows.push({ route: `${route.method} ${route.url}`, device: d.status, bearer: br.status, cookie: cr.status, cookieStepUp: cr.status === 403 && cr.body.includes('step-up-required') });
  }
  await h.close();
  opened.store.close();
  const passed = (s: number) => s !== 401 && s !== 403;
  const list = (f: (r: typeof rows[number]) => boolean) => rows.filter(f).map((r) => r.route).sort();
  const summary = {
    probed: rows.length,
    deviceTokenAccepted: list((r) => passed(r.device)),
    ownerBearerAccepted: list((r) => passed(r.bearer)).length,
    ownerBearerRefused: list((r) => !passed(r.bearer)),
    stepUpGatedAtPreHandler: list((r) => r.cookieStepUp),
  };
  writeFileSync(path.join(import.meta.dirname, 'route-credentials.json'), JSON.stringify(summary, null, 1) + '\n');
});
