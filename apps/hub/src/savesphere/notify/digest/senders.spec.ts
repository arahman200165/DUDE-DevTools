import { describe, expect, it } from 'vitest';
import { DigestSendError } from '../../mail/mail-send-access.js';
import { GMAIL_SEND_HOST, sendDigestViaGmail } from './gmail-sender.js';
import { GRAPH_SEND_HOST, sendDigestViaGraph } from './graph-sender.js';
import { buildDigestMessage, DIGEST_EXAMPLE_COUNTS } from './digest-template.js';

/** Both senders against a fake `fetch` (32-SS5, Milestone 1041): the closed outcomes, one forced refresh on a 401, fixed hosts, no recipient parameter. */
const built = buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl: 'https://hub.example.test' });
if (typeof built === 'string') throw new Error(built);
const ADDRESS = 'owner@example.test';
const GMAIL_BASE = `https://${GMAIL_SEND_HOST}/gmail/v1/users/me`;
const GRAPH_BASE = `https://${GRAPH_SEND_HOST}/v1.0`;
const NOW = new Date('2026-12-17T10:00:00Z');

interface Call { url: string; init: RequestInit }
function fakeFetch(...answers: Array<Response | 'throw-timeout' | 'throw-network'>): { fetch: (url: string, init?: RequestInit) => Promise<Response>; calls: Call[] } {
  const calls: Call[] = [];
  const queue = [...answers];
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url, init: init ?? {} });
      const next = queue.shift() ?? new Response('{}', { status: 200 });
      if (next === 'throw-timeout') return Promise.reject(Object.assign(new Error('t'), { name: 'TimeoutError' }));
      if (next === 'throw-network') return Promise.reject(new TypeError('fetch failed'));
      return Promise.resolve(next);
    },
  };
}
const err = (status: number, body: unknown = {}): Response => new Response(JSON.stringify(body), { status });
const tokens = (): { getToken: (o?: { forceRefresh?: boolean }) => Promise<string>; forced: number } => {
  const state = { forced: 0, getToken: (o?: { forceRefresh?: boolean }): Promise<string> => { if (o?.forceRefresh === true) state.forced += 1; return Promise.resolve(o?.forceRefresh === true ? 'fresh-token' : 'old-token'); } };
  return state;
};

describe('the Gmail sender', () => {
  const run = (f: ReturnType<typeof fakeFetch>, t = tokens(), extra: object = {}) => sendDigestViaGmail({ fetch: f.fetch, apiBase: GMAIL_BASE, getToken: t.getToken, accountAddress: ADDRESS, message: built, now: NOW, ...extra });

  it('posts one message to messages/send addressed to the account itself and nobody else', async () => {
    const f = fakeFetch(new Response('{"id":"1"}', { status: 200 }));
    expect(await run(f)).toEqual({ status: 'sent' });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe(`${GMAIL_BASE}/messages/send`);
    expect(f.calls[0]!.init.method).toBe('POST');
    expect(f.calls[0]!.init.redirect).toBe('error');
    const raw = Buffer.from((JSON.parse(f.calls[0]!.init.body as string) as { raw: string }).raw, 'base64url').toString('utf8');
    expect(raw).toContain(`To: <${ADDRESS}>`);
    expect(raw).toContain(`From: <${ADDRESS}>`);
    expect(raw.match(/^(To|Cc|Bcc):/gim)).toEqual(['To:']);
  });

  it('on a 401 refreshes the token once and retries once; a second 401 is reauthorize-needed', async () => {
    const t = tokens();
    expect(await run(fakeFetch(err(401), new Response('{}', { status: 200 })), t)).toEqual({ status: 'sent' });
    expect(t.forced).toBe(1);
    const t2 = tokens();
    const f = fakeFetch(err(401), err(401));
    expect(await run(f, t2)).toEqual({ status: 'failed', code: 'reauthorize-needed' });
    expect(f.calls).toHaveLength(2);
  });

  it('maps 403 with a scope reason to send-scope-missing, other 403 to rejected, 429 to rate-limited, 5xx to unavailable, 400 to rejected', async () => {
    expect(await run(fakeFetch(err(403, { error: { errors: [{ reason: 'insufficientPermissions' }], message: 'Insufficient Permission' } })))).toEqual({ status: 'failed', code: 'send-scope-missing' });
    expect(await run(fakeFetch(err(403, { error: { message: 'nope' } })))).toEqual({ status: 'failed', code: 'rejected' });
    expect(await run(fakeFetch(err(429)))).toEqual({ status: 'failed', code: 'rate-limited' });
    expect(await run(fakeFetch(err(503)))).toEqual({ status: 'failed', code: 'unavailable' });
    expect(await run(fakeFetch(err(400)))).toEqual({ status: 'failed', code: 'rejected' });
  });

  it('maps a timeout and a network error, and a token source that refuses, to closed codes', async () => {
    expect(await run(fakeFetch('throw-timeout'))).toEqual({ status: 'failed', code: 'timeout' });
    expect(await run(fakeFetch('throw-network'))).toEqual({ status: 'failed', code: 'unavailable' });
    const refusing = { getToken: () => Promise.reject(new DigestSendError('send-scope-missing')) };
    const f = fakeFetch();
    expect(await run(f, refusing as never)).toEqual({ status: 'failed', code: 'send-scope-missing' });
    expect(f.calls).toHaveLength(0);
  });

  it('refuses a hostile address, a foreign host and an insecure URL before any request', async () => {
    const f = fakeFetch();
    expect(await run(f, tokens(), { accountAddress: 'a@example.test\r\nBcc: x@y.test' })).toEqual({ status: 'failed', code: 'rejected' });
    expect(await run(f, tokens(), { apiBase: 'https://evil.example.test/gmail/v1/users/me' })).toEqual({ status: 'failed', code: 'internal' });
    expect(await run(f, tokens(), { apiBase: `http://${GMAIL_SEND_HOST}/gmail/v1/users/me` })).toEqual({ status: 'failed', code: 'internal' });
    expect(f.calls).toHaveLength(0);
  });

  it('never puts the token, the address or the provider text into a result', async () => {
    const result = await run(fakeFetch(err(500, { error: { message: 'Secret provider text owner@example.test old-token' } })));
    expect(JSON.stringify(result)).not.toMatch(/owner@|old-token|Secret/);
  });
});

describe('the Graph sender', () => {
  const run = (f: ReturnType<typeof fakeFetch>, t = tokens(), extra: object = {}) => sendDigestViaGraph({ fetch: f.fetch, apiBase: GRAPH_BASE, getToken: t.getToken, accountAddress: ADDRESS, message: built, ...extra });

  it('posts one sendMail to the account itself, saved to Sent Items, with the fixed html', async () => {
    const f = fakeFetch(new Response(null, { status: 202 }));
    expect(await run(f)).toEqual({ status: 'sent' });
    expect(f.calls[0]!.url).toBe(`${GRAPH_BASE}/me/sendMail`);
    const body = JSON.parse(f.calls[0]!.init.body as string) as { message: { subject: string; toRecipients: Array<{ emailAddress: { address: string } }>; body: { content: string }; ccRecipients?: unknown; from?: unknown }; saveToSentItems: boolean };
    expect(body.message.toRecipients).toEqual([{ emailAddress: { address: ADDRESS } }]);
    expect(body.message.ccRecipients).toBeUndefined();
    expect(body.message.from).toBeUndefined();
    expect(body.message.body.content).toBe(built.html);
    expect(body.saveToSentItems).toBe(true);
  });

  it('refreshes once on a 401 and maps 403 (scope), 429, 5xx and a timeout to closed codes', async () => {
    const t = tokens();
    expect(await run(fakeFetch(err(401), new Response(null, { status: 202 })), t)).toEqual({ status: 'sent' });
    expect(t.forced).toBe(1);
    expect(await run(fakeFetch(err(401), err(401)))).toEqual({ status: 'failed', code: 'reauthorize-needed' });
    expect(await run(fakeFetch(err(403, { error: { code: 'ErrorAccessDenied' } })))).toEqual({ status: 'failed', code: 'send-scope-missing' });
    expect(await run(fakeFetch(err(429)))).toEqual({ status: 'failed', code: 'rate-limited' });
    expect(await run(fakeFetch(err(502)))).toEqual({ status: 'failed', code: 'unavailable' });
    expect(await run(fakeFetch('throw-timeout'))).toEqual({ status: 'failed', code: 'timeout' });
  });

  it('refuses a hostile address, a hostile subject and a foreign host before any request', async () => {
    const f = fakeFetch();
    expect(await run(f, tokens(), { accountAddress: 'a@example.test\r\nBcc: x@y.test' })).toEqual({ status: 'failed', code: 'rejected' });
    expect(await run(f, tokens(), { message: { subject: 'S\r\nBcc: x@y.test', html: '<p>x</p>' } })).toEqual({ status: 'failed', code: 'rejected' });
    expect(await run(f, tokens(), { apiBase: 'https://evil.example.test/v1.0' })).toEqual({ status: 'failed', code: 'internal' });
    expect(f.calls).toHaveLength(0);
  });
});
