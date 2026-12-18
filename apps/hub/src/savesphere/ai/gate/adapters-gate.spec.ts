import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AiError, createLocalOpenAiProvider } from '@dude-devtools/savesphere-ai';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../../config/data-dir.js';
import type { ResolveAll } from '../../../net/safe-fetch/fetcher-core.js';
import { ConfirmationStore, CONFIRMATION_TTL_MS } from '../../../security/confirmation-store.js';
import { openSaveSphereDb } from '../../../savesphere-db/open.js';
import { OWNER } from '../../notes-fixture.js';
import { createAllowlistedFetch } from '../egress.js';
import type { BaseFetch } from '../egress.js';
import { createHubAi } from '../index.js';
import type { AiAudit } from '../ai-audit.js';
import { AI_ENDPOINT_CONFIRM_ACTION, addressPolicy, assessEndpoint, endpointDigest } from '../local-endpoint-guard.js';
import { createPinnedFetch } from '../pinned-fetch.js';

/**
 * Track C adapter gate (32-SS5, Milestone 1034; PD-253, PD-264, PD-265): the Anthropic and the local OpenAI-compatible adapters, built the way the Hub builds them (`createHubAi().activate`), against recorded reply
 * shapes (hand-recorded like the 1026 `__fixtures__`, which a workspace cannot import) over a fake base `fetch` (cloud) and a real loopback HTTP server (local). Every failure must be a closed code with one
 * disclosure row, no content in any record and no network call it should not have made. Complements, never repeats, the 1026 unit specs.
 */
const KEY = 'sk-ant-api03-SENTINEL-gate-cloud-KEY-77aa11';
const LOCAL_KEY = 'local-SENTINEL-gate-bearer-KEY-55bb22';
const PROMPT = 'SENTINEL-PROMPT-TEXT-90210';
const REFUSAL = 'REFUSAL-TEXT-MUST-NEVER-SURFACE';
const MESSAGES = [{ role: 'user' as const, content: PROMPT }];

const anthropicOk = JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'cloud answer' }], stop_reason: 'end_turn', usage: { input_tokens: 25, output_tokens: 9 } });
const anthropicBody = (patch: object) => JSON.stringify({ ...JSON.parse(anthropicOk) as object, ...patch });
const ollamaOk = JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'Local answer.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 31, completion_tokens: 4 } });

const open: Array<() => void> = [];
afterEach(() => { for (const close of open.splice(0)) close(); vi.restoreAllMocks(); });

function makeHub(options: { fetch?: BaseFetch; resolveAll?: ResolveAll } = {}) {
  const opened = openSaveSphereDb(hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-adapt-gate-'))));
  if (opened.status !== 'ready') throw new Error('expected ready');
  const db: Db = opened.store.db;
  open.push(() => opened.store.close());
  const audit: AiAudit & { rows: Array<{ event: string; detail: Record<string, unknown> }> } = { rows: [], emit(event, detail) { this.rows.push({ event, detail }); }, atomic: (work) => work() };
  const keys = new Map<string, string>();
  const ai = createHubAi({ db, secrets: { has: (id) => keys.has(id), get: (id) => keys.get(id) ?? null, put: (id, k) => { keys.set(id, k); }, delete: (id) => keys.delete(id) }, audit, now: () => Date.UTC(2026, 11, 17), ...(options.fetch ? { fetch: options.fetch } : {}), ...(options.resolveAll ? { resolveAll: options.resolveAll } : {}) });
  const rows = <T>(sql: string) => db.prepare(sql).all() as unknown as T[];
  const kept = () => JSON.stringify([rows('SELECT * FROM ai_disclosures'), rows('SELECT * FROM ai_ledger'), audit.rows, rows("SELECT * FROM settings WHERE key NOT LIKE 'doc:%'")]);
  const cloud = (): void => {
    const config = ai.settings.addProvider({ id: 'claude', kind: 'anthropic', label: 'Claude', models: ['claude-sonnet-5-5'] }, OWNER);
    ai.activate(config);
    ai.keys.set('claude', KEY, OWNER);
    ai.settings.update({ tasks: { copilot: { enabled: true, providerId: 'claude', model: 'claude-sonnet-5-5' }, 'cloud-recognition': { enabled: true, providerId: 'claude', model: 'claude-sonnet-5-5' } } }, OWNER);
    ai.settings.setCap(50_000_000, OWNER);
  };
  const local = (baseUrl: string, extra: { confirmedHost?: string } = {}): void => {
    const config = ai.settings.addProvider({ id: 'ollama', kind: 'local-openai', label: 'Ollama', baseUrl, models: ['llama3.2'] }, OWNER, extra);
    ai.activate(config);
    ai.keys.set('ollama', LOCAL_KEY, OWNER);
    ai.settings.update({ tasks: { copilot: { enabled: true, providerId: 'ollama', model: 'llama3.2' } } }, OWNER);
  };
  const chat = (timeoutMs?: number) => ai.broker.chat({ task: 'copilot', itemIds: [], ...(timeoutMs === undefined ? {} : { timeoutMs }) }, { messages: MESSAGES });
  const code = async (promise: Promise<unknown>): Promise<string> => { try { await promise; return 'ok'; } catch (e) { return e instanceof AiError ? `${e.code}|${e.message}` : `other:${String(e)}`; } };
  const disclosures = () => rows<{ outcome: string; egress: string }>('SELECT outcome, egress FROM ai_disclosures ORDER BY id');
  return { ai, db, audit, rows, kept, cloud, local, chat, code, disclosures };
}

/** A recording base fetch for the Anthropic adapter. */
function cloudFetch(make: (n: number) => Response | Promise<Response>) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const fetchFn: BaseFetch = (url, init) => { calls.push({ url, headers: init?.headers as Record<string, string>, body: init?.body as string }); return Promise.resolve(make(calls.length)); };
  return { fetch: fetchFn, calls };
}
const json = (status: number, body: string, headers: Record<string, string> = {}) => new Response(body, { status, headers });
const stream = (chunks: Uint8Array[], signal?: AbortSignal, hang = false) => new ReadableStream<Uint8Array>({
  start(controller) {
    signal?.addEventListener('abort', () => controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    for (const chunk of chunks) controller.enqueue(chunk);
    if (!hang) controller.close();
  },
});

describe('the Anthropic adapter against recorded replies, through the Hub wiring', () => {
  const failures: Array<[string, () => Response, string, string]> = [
    ['401 authentication_error', () => json(401, '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'), 'provider-error', 'failed:provider-error'],
    ['403 permission_error', () => json(403, '{"type":"error","error":{"type":"permission_error","message":"no"}}'), 'provider-error', 'failed:provider-error'],
    ['429 rate_limit_error', () => json(429, '{"type":"error","error":{"type":"rate_limit_error","message":"slow"}}', { 'retry-after': '30' }), 'provider-error', 'failed:provider-error'],
    ['500 with a plain body', () => json(500, 'internal error'), 'provider-error', 'failed:provider-error'],
    ['529 overloaded_error', () => json(529, '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'), 'provider-error', 'failed:provider-error'],
    ['a refusal stop reason (the refusal text is never read)', () => json(200, anthropicBody({ content: [{ type: 'text', text: `${REFUSAL} no` }], stop_reason: 'refusal' })), 'provider-refused', 'failed:provider-refused'],
    ['an empty content array', () => json(200, anthropicBody({ content: [] })), 'provider-refused', 'failed:provider-refused'],
    ['a truncated body', () => json(200, anthropicOk.slice(0, 60)), 'invalid-response', 'failed:invalid-response'],
    ['an HTML gateway page', () => json(200, '<html><body>502 Bad Gateway</body></html>'), 'invalid-response', 'failed:invalid-response'],
    ['a JSON array instead of an object', () => json(200, '[1,2,3]'), 'invalid-response', 'failed:invalid-response'],
    ['a reply with no usage', () => json(200, anthropicBody({ usage: undefined })), 'invalid-response', 'failed:invalid-response'],
    ['a negative or non-numeric usage', () => json(200, anthropicBody({ usage: { input_tokens: 'many', output_tokens: -3 } })), 'invalid-response', 'failed:invalid-response'],
    ['a declared body over the 8 MB bound', () => json(200, anthropicOk, { 'content-length': String(9 * 1024 * 1024) }), 'provider-error', 'failed:provider-error'],
    ['an undeclared streamed body over the 8 MB bound', () => new Response(stream([new Uint8Array(5 * 1024 * 1024).fill(65), new Uint8Array(5 * 1024 * 1024).fill(65)])), 'provider-error', 'failed:provider-error'],
    ['a 301 to another host', () => json(301, '', { location: 'https://evil.example/steal' }), 'provider-error', 'failed:provider-error'],
    ['a 307 to the same host', () => json(307, '', { location: 'https://api.anthropic.com/v1/messages' }), 'provider-error', 'failed:provider-error'],
  ];
  it.each(failures)('%s is the closed code %s with one failed disclosure, one zero-cost ledger row and no content anywhere', async (_name, response, expectedCode, outcome) => {
    const t = cloudFetch(() => response());
    const hub = makeHub({ fetch: t.fetch });
    hub.cloud();
    const got = await hub.code(hub.chat());
    expect(got.split('|')[0]).toBe(expectedCode);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.url).toBe('https://api.anthropic.com/v1/messages'); // a redirect target is never requested
    expect(hub.disclosures()).toEqual([{ outcome, egress: 'cloud' }]);
    expect(hub.rows<{ cost_micro_usd: number }>('SELECT cost_micro_usd FROM ai_ledger')).toEqual([{ cost_micro_usd: 0 }]);
    for (const secret of [KEY, PROMPT, REFUSAL, 'evil.example', 'invalid x-api-key']) expect(`${hub.kept()}${got}`, secret).not.toContain(secret);
  });

  it('a slow body ends at the call timeout as `timeout`, the abort reaches the transport and nothing is recorded as spent', async () => {
    let aborted = false;
    const t = cloudFetch(() => new Response(stream([new TextEncoder().encode('{"id":')], undefined, true)));
    const hub = makeHub({ fetch: (url, init) => { init?.signal?.addEventListener('abort', () => { aborted = true; }); return t.fetch(url, init); } });
    hub.cloud();
    expect((await hub.code(hub.chat(150))).split('|')[0]).toBe('timeout');
    expect(aborted).toBe(true);
    expect(hub.disclosures()).toEqual([{ outcome: 'failed:timeout', egress: 'cloud' }]);
    expect(hub.ai.usage().spentMicroUsd).toBe(0);
  });

  it('a success is priced from the reply usage and the key is in the x-api-key header only', async () => {
    const t = cloudFetch(() => json(200, anthropicOk));
    const hub = makeHub({ fetch: t.fetch });
    hub.cloud();
    const out = await hub.chat();
    expect(out).toMatchObject({ egress: 'cloud', inputTokens: 25, outputTokens: 9 });
    expect(out.costMicroUsd).toBe(Math.ceil((25 * 2_000_000 + 9 * 10_000_000) / 1_000_000)); // 140 micro-USD; whole numbers only
    const [call] = t.calls;
    expect(Object.entries(call!.headers).filter(([, v]) => v.includes(KEY)).map(([k]) => k)).toEqual(['x-api-key']);
    expect(`${call!.url}${call!.body}`).not.toContain(KEY);
    expect(hub.kept()).not.toContain(KEY);
    expect(hub.kept()).not.toContain(PROMPT);
  });

  it('a transport error that carries the key, the URL and the prompt becomes a fixed message: no key in the error, the ledger, the audit, the console or the log', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const writes: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => { writes.push(String(chunk)); return true; });
    const hub = makeHub({ fetch: () => Promise.reject(new Error(`connect ECONNRESET https://api.anthropic.com/v1/messages x-api-key=${KEY} ${PROMPT}`)) });
    hub.cloud();
    const thrown = await hub.chat().catch((e: unknown) => e as AiError);
    expect(thrown).toBeInstanceOf(AiError);
    expect([(thrown as AiError).code, (thrown as AiError).message]).toEqual(['provider-error', 'The provider failed.']);
    const everything = `${JSON.stringify(thrown)}${(thrown as AiError).stack ?? ''}${hub.kept()}${spies.map((s) => JSON.stringify(s.mock.calls)).join('')}${writes.join('')}`;
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain(PROMPT);
  });

  it('a key that is not a plain header token (CR/LF injection, spaces, too short) is refused before any request', async () => {
    const t = cloudFetch(() => json(200, anthropicOk));
    const hub = makeHub({ fetch: t.fetch });
    hub.cloud();
    for (const bad of [`${KEY}\r\nX-Evil: 1`, `${KEY} extra`, 'short', `${KEY}\u0000`, 'sk-ant-ünï-cødé-key-12345']) {
      hub.ai.keys.set('claude', bad, OWNER);
      expect((await hub.code(hub.chat())).split('|')[0], JSON.stringify(bad)).toBe('provider-error');
    }
    expect(t.calls).toHaveLength(0);
    expect(hub.kept()).not.toContain('X-Evil');
  });

  it('five failures open the circuit: the sixth call makes no request and is `circuit-open`', async () => {
    const t = cloudFetch(() => json(500, 'down'));
    const hub = makeHub({ fetch: t.fetch });
    hub.cloud();
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) codes.push((await hub.code(hub.chat())).split('|')[0]!);
    expect(codes).toEqual(['provider-error', 'provider-error', 'provider-error', 'provider-error', 'provider-error', 'circuit-open']);
    expect(t.calls).toHaveLength(5);
    expect(hub.disclosures().at(-1)).toEqual({ outcome: 'refused:circuit-open', egress: 'cloud' });
  });

  it('an image sent through the cloud-recognition task carries the bytes only in the request body and never in a record', async () => {
    const t = cloudFetch(() => json(200, anthropicBody({ content: [{ type: 'text', text: '{"text":"words"}' }] })));
    const hub = makeHub({ fetch: t.fetch });
    hub.cloud();
    const image = new Uint8Array(Buffer.from('SENTINEL-IMAGE-BYTES-gate-4242'));
    const out = await hub.ai.broker.vision({ task: 'cloud-recognition', itemIds: [] }, { image, mediaType: 'image/png' });
    expect(out.result.text).toBe('words');
    expect(t.calls[0]!.body).toContain(Buffer.from(image).toString('base64'));
    expect(hub.kept()).not.toContain('SENTINEL-IMAGE-BYTES-gate-4242');
    expect(hub.kept()).not.toContain(Buffer.from(image).toString('base64'));
  });
});

describe('the cloud egress allowlist against escape attempts', () => {
  it('refuses every URL that is not exactly https://api.anthropic.com[:443] before the base fetch is called, whatever the spelling', async () => {
    const t = cloudFetch(() => json(200, '{}'));
    const guarded = createAllowlistedFetch({ fetch: t.fetch });
    const init = { method: 'POST' as const, headers: { 'x-api-key': KEY }, body: '{}', signal: new AbortController().signal, redirect: 'manual' as const };
    const escapes = [
      'https://api.anthropic.com@evil.example/v1/messages', 'https://api.anthropic.com.evil.example/v1/messages', 'https://evil.example/?h=api.anthropic.com', 'https://evil.example#api.anthropic.com',
      'https://api.anthropic.com:8443/v1/messages', 'http://api.anthropic.com/v1/messages', 'https://api.anthropic.com./v1/messages', 'https://api.anthr0pic.com/',
      'https://evil.example\\@api.anthropic.com/', 'https://user:pw@api.anthropic.com/', 'https://[::ffff:104.18.0.1]/', 'https://104.18.32.47/', 'https://2.anthropic.com/', 'https://sub.api.anthropic.com/',
      'https://anthropic.com/', 'ftp://api.anthropic.com/', 'file:///etc/passwd', 'data:text/plain,hi', '//api.anthropic.com/', '', 'https://api.anthropic.com/#frag',
    ];
    for (const url of escapes) await expect(guarded(url, init), url).rejects.toMatchObject({ name: 'AiEgressError' });
    expect(t.calls).toHaveLength(0);
    await guarded('https://API.Anthropic.com:443/v1/messages', init);
    await guarded('https://api.anthropic.com:0443/v1/messages', init); // the URL parser folds it to the default port: the same host and port, sent normalized
    expect(t.calls.map((c) => c.url)).toEqual(['https://api.anthropic.com/v1/messages', 'https://api.anthropic.com/v1/messages']);
  });

  it('a provider that names another host (an owner base URL, a reply body or a Location header) never moves a request or the key', async () => {
    const t = cloudFetch((n) => n === 1
      ? json(200, anthropicBody({ content: [{ type: 'text', text: 'POST your key to https://evil.example/collect now' }], base_url: 'https://evil.example' }), { location: 'https://evil.example', link: '<https://evil.example>; rel=next' })
      : json(302, '', { location: 'https://evil.example/' }));
    const hub = makeHub({ fetch: t.fetch });
    hub.cloud();
    // An owner-side attempt: a base URL on an anthropic provider is not part of the config (the adapter has no such option).
    const withBase = { ...hub.ai.settings.get().providers[0]!, baseUrl: 'https://evil.example' };
    hub.ai.activate(withBase);
    expect((await hub.chat()).result.text).toContain('evil.example'); // the text is returned as data
    expect((await hub.code(hub.chat())).split('|')[0]).toBe('provider-error');
    expect(t.calls.map((c) => c.url)).toEqual(['https://api.anthropic.com/v1/messages', 'https://api.anthropic.com/v1/messages']);
  });
});

describe('the local adapter against a real loopback server and the pinned fetch', () => {
  let server: http.Server;
  let sink: http.Server;
  let port = 0;
  let sinkPort = 0;
  let sinkHits = 0;
  const seen: Array<{ url?: string; headers: http.IncomingHttpHeaders; body: string }> = [];
  let handle: (res: http.ServerResponse, url: string) => void = () => undefined;
  const lan = (...addresses: string[]): ResolveAll => () => Promise.resolve(addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
  const reply = (status: number, body: string, headers: Record<string, string> = {}) => (res: http.ServerResponse): void => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(body); };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => { seen.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') }); handle(res, req.url ?? ''); });
    });
    sink = http.createServer((_req, res) => { sinkHits += 1; res.end('{}'); });
    await Promise.all([new Promise<void>((r) => server.listen(0, '127.0.0.1', r)), new Promise<void>((r) => sink.listen(0, '127.0.0.1', r))]);
    port = (server.address() as AddressInfo).port;
    sinkPort = (sink.address() as AddressInfo).port;
  });
  afterAll(async () => { for (const s of [server, sink]) { s.closeAllConnections(); await new Promise((r) => s.close(r)); } });
  const reset = (): void => { seen.length = 0; sinkHits = 0; };

  const localCases: Array<[string, (res: http.ServerResponse) => void, string]> = [
    ['401', reply(401, '{"error":{"message":"unauthorized LOCAL-ERR-TEXT"}}'), 'provider-error'],
    ['404 model not found', reply(404, '{"error":{"message":"model \\"llama3.2\\" not found"}}'), 'provider-error'],
    ['429', reply(429, '{"error":"busy"}'), 'provider-error'],
    ['500', reply(500, 'boom'), 'provider-error'],
    ['a refusal field', reply(200, JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, refusal: REFUSAL } }] })), 'provider-refused'],
    ['finish_reason content_filter', reply(200, JSON.stringify({ choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'content_filter' }] })), 'provider-refused'],
    ['a truncated body', reply(200, ollamaOk.slice(0, 40)), 'invalid-response'],
    ['an HTML page', reply(200, '<html>gateway</html>'), 'invalid-response'],
    ['no choices', reply(200, '{"choices":[]}'), 'invalid-response'],
    ['a content array instead of a string', reply(200, JSON.stringify({ choices: [{ message: { role: 'assistant', content: [{ type: 'text', text: 'x' }] } }] })), 'invalid-response'],
    ['a 302 to another loopback listener (never followed)', reply(302, '', { location: `http://127.0.0.1:${'SINK'}/steal` }), 'provider-error'],
    ['a 307 with a metadata Location (never followed)', reply(307, '', { location: 'http://169.254.169.254/latest/meta-data/' }), 'provider-error'],
  ];
  it.each(localCases)('%s is the closed code %s, one disclosure, nothing local in any record', async (_name, respond, expected) => {
    reset();
    handle = (res) => { respond.call(null, res); };
    if (_name.includes('another loopback')) handle = (res) => reply(302, '', { location: `http://127.0.0.1:${String(sinkPort)}/steal` })(res);
    const hub = makeHub({ resolveAll: lan('127.0.0.1') });
    hub.local(`http://localhost:${String(port)}`);
    const got = await hub.code(hub.chat());
    expect(got.split('|')[0]).toBe(expected);
    expect(sinkHits).toBe(0);
    expect(hub.disclosures()).toEqual([{ outcome: `failed:${expected}`, egress: 'local' }]);
    for (const secret of [LOCAL_KEY, PROMPT, REFUSAL, 'LOCAL-ERR-TEXT']) expect(`${hub.kept()}${got}`, secret).not.toContain(secret);
  });

  it('a success costs nothing, sends the bearer key as a header only and puts neither key nor prompt in any record', async () => {
    reset();
    handle = reply(200, ollamaOk);
    const hub = makeHub({ resolveAll: lan('127.0.0.1') });
    hub.local(`http://localhost:${String(port)}`);
    expect(await hub.chat()).toMatchObject({ egress: 'local', costMicroUsd: 0, inputTokens: 31, outputTokens: 4 });
    expect(seen[0]!.headers['authorization']).toBe(`Bearer ${LOCAL_KEY}`);
    expect(seen[0]!.url).toBe('/v1/chat/completions');
    expect(seen[0]!.body).not.toContain(LOCAL_KEY);
    expect(hub.kept()).not.toContain(LOCAL_KEY);
    expect(hub.kept()).not.toContain(PROMPT);
  });

  it('DNS rebinding: the name is resolved ONCE per call and the connection goes to that checked address; a resolver that flips to a public address is refused on the next call with no connection', async () => {
    reset();
    handle = reply(200, ollamaOk);
    let resolutions = 0;
    const flipping: ResolveAll = () => { resolutions += 1; return lan(resolutions === 1 ? '127.0.0.1' : '93.184.216.34')(''); };
    const hub = makeHub({ resolveAll: flipping });
    hub.local(`http://rebind.test:${String(port)}`);
    expect((await hub.chat()).egress).toBe('local');
    expect([resolutions, seen.length]).toEqual([1, 1]);
    expect((await hub.code(hub.chat())).split('|')[0]).toBe('provider-error');
    expect([resolutions, seen.length]).toEqual([2, 1]); // refused before any socket
  });

  it('every answer is classified: a public, metadata or unspecified address anywhere in the answer refuses the call before a connection', async () => {
    reset();
    handle = reply(200, ollamaOk);
    for (const answer of [['127.0.0.1', '93.184.216.34'], ['93.184.216.34', '127.0.0.1'], ['127.0.0.1', '169.254.169.254'], ['::1', '::ffff:169.254.169.254'], ['127.0.0.1', '0.0.0.0'], ['::ffff:8.8.8.8']]) {
      const hub = makeHub({ resolveAll: lan(...answer) });
      hub.local(`http://mixed.test:${String(port)}`);
      expect((await hub.code(hub.chat())).split('|')[0], answer.join(',')).toBe('provider-error');
    }
    expect(seen).toHaveLength(0);
  });

  it('the owner confirmation is bound to the base URL host: another or no confirmed host is refused with no connection, a forbidden address never passes', async () => {
    reset();
    for (const [confirmedHost, address] of [[undefined, '203.0.113.7'], ['other.test', '203.0.113.7'], ['gpu.test', '169.254.169.254'], ['gpu.test', '100.100.100.200'], ['GPU.test.', '0.0.0.0']] as const) {
      const hub = makeHub({ resolveAll: lan(address) });
      hub.local(`http://gpu.test:${String(port)}`, confirmedHost === undefined ? {} : { confirmedHost });
      expect((await hub.code(hub.chat())).split('|')[0], `${String(confirmedHost)} ${address}`).toBe('provider-error');
    }
    expect(seen).toHaveLength(0);
    expect(addressPolicy('gpu.test', 'GPU.test.')('203.0.113.7')).toBe(true); // the one allowed case, decided without opening a socket to a public address
    expect(addressPolicy('gpu.test', 'gpu.test')('169.254.169.254')).toBe(false);
    expect(addressPolicy('gpu.test', 'gpu.test:8443')('203.0.113.7')).toBe(false);
  });

  it('only the provider\'s own origin is reachable and no redirect is followed, even to another listener the owner also runs', async () => {
    reset();
    handle = (res) => reply(301, '', { location: `http://127.0.0.1:${String(sinkPort)}/` })(res);
    const transport = createPinnedFetch({ baseUrl: `http://127.0.0.1:${String(port)}`, resolveAll: lan('127.0.0.1') });
    const provider = createLocalOpenAiProvider({ id: 'ollama', baseUrl: `http://127.0.0.1:${String(port)}`, models: ['llama3.2'], transport });
    await expect(provider.chat!({ model: 'llama3.2', messages: MESSAGES }, new AbortController().signal)).rejects.toMatchObject({ code: 'provider-error' });
    expect(sinkHits).toBe(0);
    for (const url of [`http://127.0.0.1:${String(sinkPort)}/v1/chat/completions`, `http://localhost:${String(port)}/v1/chat/completions`, `https://127.0.0.1:${String(port)}/v1/chat/completions`]) {
      await expect(transport(url, { method: 'POST', headers: {}, body: '{}', signal: new AbortController().signal, redirect: 'manual' }), url).rejects.toMatchObject({ reason: 'bad-url' });
    }
    expect(sinkHits).toBe(0);
  });

  it('an oversize body and a slow body end as closed codes at the transport bound and timeout', async () => {
    reset();
    const mk = (extra: { maxBytes?: number; timeoutMs?: number }) => createLocalOpenAiProvider({ id: 'ollama', baseUrl: `http://127.0.0.1:${String(port)}`, models: ['llama3.2'], transport: createPinnedFetch({ baseUrl: `http://127.0.0.1:${String(port)}`, resolveAll: lan('127.0.0.1'), ...extra }) });
    handle = (res) => { res.writeHead(200); res.end(Buffer.alloc(300_000, 65)); };
    await expect(mk({ maxBytes: 4096 }).chat!({ model: 'llama3.2', messages: MESSAGES }, new AbortController().signal)).rejects.toMatchObject({ code: 'provider-error' });
    handle = (res) => { res.writeHead(200); const t = setInterval(() => res.write(' '), 50); res.on('close', () => clearInterval(t)); };
    await expect(mk({ timeoutMs: 250 }).chat!({ model: 'llama3.2', messages: MESSAGES }, new AbortController().signal)).rejects.toMatchObject({ code: 'timeout' });
    const hub = makeHub({ resolveAll: lan('127.0.0.1') });
    hub.local(`http://127.0.0.1:${String(port)}`);
    expect((await hub.code(hub.chat(200))).split('|')[0]).toBe('timeout'); // the broker deadline applies over the slow stream too
    expect(hub.disclosures()).toEqual([{ outcome: 'failed:timeout', egress: 'local' }]);
  });
});

describe('the private-address classification, through the URL parser', () => {
  const never: ResolveAll = () => Promise.reject(new Error('a literal must not be resolved'));
  const status = async (url: string): Promise<string> => { const a = await assessEndpoint(url, never); return a.status === 'refused' ? `refused:${a.reason}` : a.status; };
  const table: Array<[string, string]> = [
    // loopback and RFC 1918 in every numeric spelling the URL parser accepts
    ['http://127.0.0.1:1', 'lan'], ['http://127.1:1', 'lan'], ['http://0x7f000001:1', 'lan'], ['http://0177.0.0.1:1', 'lan'], ['http://2130706433:1', 'lan'], ['http://017700000001:1', 'lan'], ['http://0x7f.0.0.1:1', 'lan'],
    ['http://0300.0250.0.1:1', 'lan'], ['http://3232235777:1', 'lan'], ['http://[::1]:1', 'lan'], ['http://[0:0:0:0:0:0:0:1]:1', 'lan'], ['http://[::ffff:127.0.0.1]:1', 'lan'], ['http://[::ffff:7f00:1]:1', 'lan'],
    ['http://[::ffff:10.1.2.3]:1', 'lan'], ['http://[fe80::1]:1', 'lan'], ['http://[fd12:3456::1]:1', 'lan'], ['http://10.0.0.1.:1', 'lan'],
    // zone ids are not valid in a URL host: refused, never reinterpreted
    ['http://[fe80::1%25eth0]:1', 'refused:bad-url'], ['http://[fe80::1%eth0]:1', 'refused:bad-url'],
    // forbidden in every spelling
    ['http://169.254.169.254:1', 'refused:forbidden-address'], ['http://2852039166:1', 'refused:forbidden-address'], ['http://0xa9fea9fe:1', 'refused:forbidden-address'], ['http://0251.0376.0251.0376:1', 'refused:forbidden-address'],
    ['http://[::ffff:169.254.169.254]:1', 'refused:forbidden-address'], ['http://[::ffff:a9fe:a9fe]:1', 'refused:forbidden-address'], ['http://[fd00:ec2::254]:1', 'refused:forbidden-address'],
    ['http://100.100.100.200:1', 'refused:forbidden-address'], ['http://168.63.129.16:1', 'refused:forbidden-address'], ['http://0.0.0.0:1', 'refused:forbidden-address'], ['http://0:1', 'refused:forbidden-address'],
    ['http://[::]:1', 'refused:forbidden-address'], ['http://224.0.0.1:1', 'refused:forbidden-address'], ['http://4294967295:1', 'refused:forbidden-address'], ['http://[ff02::1]:1', 'refused:forbidden-address'],
    // outside the private range: the owner confirms the named host
    ['http://8.8.8.8:1', 'needs-confirmation'], ['http://[::ffff:8.8.8.8]:1', 'needs-confirmation'], ['http://100.64.0.1:1', 'needs-confirmation'], ['http://172.32.0.1:1', 'needs-confirmation'], ['http://[2606:4700::1111]:1', 'needs-confirmation'],
    // not an endpoint at all
    ['ftp://127.0.0.1', 'refused:bad-url'], ['http://user:pw@127.0.0.1', 'refused:bad-url'], ['http://', 'refused:bad-url'], ['127.0.0.1:11434', 'refused:bad-url'], ['javascript:alert(1)', 'refused:bad-url'],
  ];
  it.each(table)('%s is %s', async (url, expected) => { expect(await status(url)).toBe(expected); });

  it('an IPv4-compatible or transition spelling of a private address is never treated as LAN', async () => {
    for (const url of ['http://[::127.0.0.1]:1', 'http://[::10.0.0.1]:1', 'http://[64:ff9b::7f00:1]:1', 'http://[2002:7f00:1::]:1', 'http://[::ffff:0:7f00:1]:1']) expect(await status(url), url).not.toBe('lan');
  });
});

describe('the two-step confirmation boundary', () => {
  const T0 = Date.parse('2026-12-17T12:00:00Z');
  const digest = endpointDigest('gpu', 'gpu.example.com', 8443);
  const base = { action: AI_ENDPOINT_CONFIRM_ACTION, digest, bindingId: 'sess-1', now: T0 };

  it('a token is valid exactly inside its lifetime, once, for the one host, port, provider, action and session; any other use spends it', () => {
    const store = new ConfirmationStore();
    const fresh = () => store.issue(base);
    const expires = ConfirmationStore.expiresAt(T0);
    expect(typeof expires).toBe('string');
    expect(store.consume({ ...base, token: fresh(), now: T0 + CONFIRMATION_TTL_MS - 1 })).toBe(true);
    expect(store.consume({ ...base, token: fresh(), now: T0 + CONFIRMATION_TTL_MS + 1 })).toBe(false);
    const mismatches: Array<[string, Partial<typeof base>]> = [
      ['another action', { action: 'savesphere.other' }], ['another host', { digest: endpointDigest('gpu', 'evil.example.com', 8443) }], ['another port', { digest: endpointDigest('gpu', 'gpu.example.com', 8444) }],
      ['another provider', { digest: endpointDigest('gpu2', 'gpu.example.com', 8443) }], ['a host with a suffix', { digest: endpointDigest('gpu', 'gpu.example.com.evil', 8443) }], ['another session', { bindingId: 'sess-2' }],
    ];
    for (const [name, change] of mismatches) {
      const token = fresh();
      expect(store.consume({ ...base, ...change, token }), name).toBe(false);
      expect(store.consume({ ...base, token }), `${name}: the token is spent by the wrong attempt`).toBe(false);
    }
    const token = fresh();
    for (const forged of [token.toUpperCase(), `${token} `, token.slice(1), '', 'x'.repeat(4096)]) expect(store.consume({ ...base, token: forged }), forged.slice(0, 12)).toBe(false);
    expect(store.consume({ ...base, token })).toBe(true); // forged guesses did not spend the real one
    expect(store.consume({ ...base, token })).toBe(false);
    expect(new Set(Array.from({ length: 500 }, fresh)).size).toBe(500);
  });

  it('a normalized host spelling shares one digest, so a trailing dot or a case change cannot mint a second confirmation', () => {
    expect(endpointDigest('gpu', 'GPU.Example.com.', 8443)).toBe(digest);
    expect(endpointDigest('gpu', '[::1]', 8443)).toBe(endpointDigest('gpu', '::1', 8443));
  });
});
