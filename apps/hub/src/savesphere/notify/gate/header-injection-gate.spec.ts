import { afterEach, describe, expect, it } from 'vitest';
import { buildDigestMessage, validateDigestHubUrl, DIGEST_EXAMPLE_COUNTS } from '../digest/digest-template.js';
import { MimeError, buildMimeMessage } from '../digest/mime-builder.js';
import { sendDigestViaGmail } from '../digest/gmail-sender.js';
import { sendDigestViaGraph } from '../digest/graph-sender.js';
import { ADDRESS, HUB, OWNER, openServiceRig, parseMime, sentGraphBodies, sentMimes } from './notify-gate-fixture.js';
import type { ServiceRig } from './notify-gate-fixture.js';

/**
 * Header injection through the two configuration inputs that reach the digest (32-SS5, Milestone 1045, PD-260): the connected account's address (the provider's answer) and the Hub URL (the Hub's own configuration).
 * Both are run through the MIME builder, both senders and the real service with CR, LF, NUL, U+2028/2029, U+0085, bidi controls, very long values and non-ASCII text. The oracle from the PD text: a value is either
 * REFUSED (a closed code, no request to any provider) or produces bytes with exactly the eight fixed headers, one `To` that equals the `From` and the account, and no extra recipient. Nothing is ever cleaned and sent.
 */
const HEADER_NAMES = ['From', 'To', 'Subject', 'Date', 'Message-ID', 'MIME-Version', 'Auto-Submitted', 'Content-Type'];
const CONTROLS = ['\r', '\n', '\r\n', '\n\r', '\u0000', '\u2028', '\u2029', '\u0085', '\u202e', '\u202d', '\u2066', '\u2069', '\u200e', '\u200f', '\u200b', '\ufeff', '\t', '\v', '\f', ' ', '\u00a0', 'é', 'ö', '\uff20', '\u0301', '\ud83d\ude00'];
const EVIL = 'Bcc: evil@example.test';
const NOW = new Date('2026-12-17T10:00:00Z');
const fixedRandom = (size: number): Buffer => Buffer.alloc(size, 0xab);

function hostileAddresses(): string[] {
  const out: string[] = [
    '', ' ', 'owner', '@example.test', 'owner@', 'owner@localhost', 'owner@@example.test', 'a@b@example.test', 'owner@example.test,evil@example.test', 'owner@example.test;evil@example.test', '<owner@example.test>', 'Owner <owner@example.test>',
    '"owner"@example.test', 'owner@[127.0.0.1]', 'owner@example.test.', 'owner@.example.test', 'owner@example..test', 'owner@-example.test', 'owner@example-.test', '%0d%0aBcc:evil@example.test@example.test', 'owner\\@example.test',
    `${'a'.repeat(65)}@example.test`, `owner@${'a'.repeat(64)}.test`, `owner@${'a.'.repeat(130)}test`, `${'a'.repeat(10_000)}@example.test`, `owner@${'a'.repeat(10_000)}.test`, 'ünïcode@example.test', 'owner@exämple.test', 'owner@例え.テスト',
  ];
  for (const c of CONTROLS) out.push(`owner${c}@example.test`, `owner@example.test${c}`, `${c}owner@example.test`, `owner@exa${c}mple.test`, `owner@example.test${c}${EVIL}`, `owner@example.test${c}\r\n${EVIL}`);
  return out;
}

const VALID_ADDRESSES = ['owner@example.test', 'Owner@Example.Test', 'first.last+tag@sub.example.test', 'o_w-n%er@example.co.uk', `${'a'.repeat(64)}@example.test`, 'a@b.cd'];

/** Everything the byte-level contract says about an accepted message. */
function expectSoundMessage(raw: string, address: string): void {
  const { headers, parts } = parseMime(raw);
  expect(headers.map((h) => h.split(':')[0]), 'the header names are exactly the fixed ones, in order').toEqual(HEADER_NAMES);
  for (const line of headers) { expect(line).not.toMatch(/[\r\n\u0000\u2028\u2029\u0085]/); expect(line).toMatch(/^[\x20-\x7e]+$/); }
  expect(headers[0]).toBe(`From: <${address}>`);
  expect(headers[1]).toBe(`To: <${address}>`);
  expect(headers.filter((h) => /^(cc|bcc|reply-to|sender|return-path|x-)/i.test(h))).toEqual([]);
  expect(raw.split('\r\n\r\n')[0]).not.toContain('evil@example.test');
  expect(parts).toHaveLength(2);
}

describe('the account address, byte by byte', () => {
  const message = (address: string): Buffer => buildMimeMessage({ address, subject: 'DUDE-DevTools digest: 3 things need your attention', text: 'Body\r\n', html: '<p>Body</p>', now: NOW, random: fixedRandom });

  it('refuses every hostile address with a MimeError and never produces bytes', () => {
    const hostile = hostileAddresses();
    expect(hostile.length).toBeGreaterThan(150);
    for (const address of hostile) expect(() => message(address), JSON.stringify(address).slice(0, 80)).toThrow(MimeError);
  });

  it('builds only a clean message for every valid address, and the recipient is the sender', () => {
    for (const address of VALID_ADDRESSES) expectSoundMessage(message(address).toString('utf8'), address);
  });

  it('a seeded fuzz of 4,000 composed addresses: it throws, or the eight headers and the single To are exact', () => {
    let seed = 20261218;
    const rand = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
    const atoms = ['owner', 'a', 'x.y', '+tag', '@', 'example.test', 'sub.example.test', '.', '-', '_', '%', ',', ';', '"', '<', '>', '\\', ...CONTROLS, EVIL, '\r\nTo: evil@example.test', '\r\nSubject: pwned'];
    let built = 0;
    for (let n = 0; n < 4000; n += 1) {
      let address = rand() < 0.5 ? 'owner@example.test' : '';
      for (let k = Math.floor(rand() * 4); k > 0; k -= 1) {
        const at = Math.floor(rand() * (address.length + 1));
        address = `${address.slice(0, at)}${atoms[Math.floor(rand() * atoms.length)]!}${address.slice(at)}`;
      }
      let raw: string;
      try { raw = message(address).toString('utf8'); } catch (error) { expect(error).toBeInstanceOf(MimeError); continue; }
      built += 1;
      expect(address).toMatch(/^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]+$/);
      expectSoundMessage(raw, address);
    }
    expect(built).toBeGreaterThan(0);
  });

  it('both senders refuse a hostile address with the closed code `rejected` before any request, and a valid one addresses exactly the account', async () => {
    const calls: string[] = [];
    const fetch = (url: string, init?: RequestInit): Promise<Response> => { calls.push(`${init?.method} ${url}`); return Promise.resolve(new Response('{}', { status: 200 })); };
    const built = buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl: HUB });
    if (typeof built === 'string') throw new Error(built);
    for (const address of hostileAddresses().slice(0, 200)) {
      expect(await sendDigestViaGmail({ fetch, apiBase: 'https://gmail.googleapis.com/gmail/v1/users/me', getToken: () => Promise.resolve('t'), accountAddress: address, message: built, now: NOW })).toEqual({ status: 'failed', code: 'rejected' });
      expect(await sendDigestViaGraph({ fetch, apiBase: 'https://graph.microsoft.com/v1.0', getToken: () => Promise.resolve('t'), accountAddress: address, message: built })).toEqual({ status: 'failed', code: 'rejected' });
    }
    expect(calls).toEqual([]);
  });
});

describe('the Hub URL', () => {
  const refused = (): string[] => {
    const out = [
      '', ' ', 'hub.example.test', '//hub.example.test', 'ftp://hub.example.test', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'https://', 'https://user@hub.example.test', 'https://user:pw@hub.example.test', 'https://hub.example.test@evil.test',
      'https://hub.example.test?x=1', 'https://hub.example.test/#frag', 'https://hub.example.test/a b', 'https://hub.example.test/"onmouseover="x', "https://hub.example.test/'x", 'https://hub.example.test/<script>', 'https://hub.example.test/`', 'https://hub.example.test/{x}',
      'https://hub.example.test/|', 'https://hub.example.test/^', 'https://hub.example.test\\@evil.test', `https://hub.example.test/${'a'.repeat(300)}`, `https://${'a'.repeat(300)}.test`, 'https://hübner.example.test', 'https://hub.example.test/é',
    ];
    for (const c of CONTROLS.filter((x) => x !== '%')) out.push(`https://hub.example.test${c}`, `https://hub.example.test/${c}x`, `https://hub${c}.example.test`, `${c}https://hub.example.test`, `https://hub.example.test/${c}\r\n${EVIL}`);
    return out;
  };

  it('refuses every hostile configured address: no link, so no digest', () => {
    for (const value of refused()) {
      expect(validateDigestHubUrl(value), JSON.stringify(value).slice(0, 80)).toBeNull();
      expect(buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl: value })).toBe('no-hub-url');
    }
  });

  it('an accepted address (even one with percent-encoded CRLF in its path) appears only in the two body parts, as one link, never in a header', () => {
    const accepted = ['https://hub.example.test', 'HTTPS://HUB.EXAMPLE.TEST/', 'https://hub.example.test:8443/dude/', 'http://192.168.1.5:8080', 'http://[::1]:8080', 'https://hub.example.test/%0d%0aBcc:%20evil@example.test', 'https://hub.example.test//evil.test', 'https://hub.example.test/a&b=c'];
    for (const hubUrl of accepted) {
      const message = buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl });
      if (typeof message === 'string') throw new Error(`${hubUrl}: ${message}`);
      const raw = buildMimeMessage({ address: ADDRESS, subject: message.subject, text: message.text, html: message.html, now: NOW, random: fixedRandom }).toString('utf8');
      expectSoundMessage(raw, ADDRESS);
      const { headers, parts } = parseMime(raw);
      expect(headers.join('\n')).not.toMatch(/https?:|evil|hub\.example/i);
      expect(parts[0]!.split('\r\n').filter((line) => /https?:\/\//.test(line))).toEqual([`Open DUDE-DevTools: ${message.link}`]);
      expect(parts[1]!.match(/href="([^"]*)"/g)).toEqual([`href="${message.link.replace(/&/g, '&amp;')}"`]);
      expect(message.link).toMatch(/^https?:\/\/[\x21-\x7e]+\/app$/);
    }
  });

  it('a seeded fuzz of 4,000 composed addresses: refused, or a single clean link on a fixed scheme and a plain path', () => {
    let seed = 7;
    const rand = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
    const atoms = ['https://', 'http://', 'hub.example.test', ':8443', '/', '/dude', '%0d%0a', '?', '#', '@', 'user:pw@', '.', ' ', '"', '<', '>', "'", ...CONTROLS, EVIL];
    let accepted = 0;
    for (let n = 0; n < 4000; n += 1) {
      let url = rand() < 0.8 ? 'https://hub.example.test' : '';
      for (let k = Math.floor(rand() * 5); k > 0; k -= 1) url += atoms[Math.floor(rand() * atoms.length)]!;
      const message = buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl: url });
      if (typeof message === 'string') { expect(message).toBe('no-hub-url'); continue; }
      accepted += 1;
      expect(message.link).toMatch(/^https?:\/\/[\x21-\x7e]+\/app$/);
      expect(message.link).not.toMatch(/["'<>\\`{}|^]/);
      expect(`${message.subject}${message.text}${message.html}`).not.toMatch(/Bcc:|\u2028|\u2029|\u0085|\u0000/);
      expect(message.html.match(/<a /g)).toHaveLength(1);
    }
    expect(accepted).toBeGreaterThan(100);
  });
});

describe('through the real service and both providers', () => {
  let rig: ServiceRig | undefined;
  afterEach(() => { rig?.close(); rig = undefined; });

  it('a hostile address from the provider sends nothing, on Gmail and on Graph, for the test send and the scheduled digest alike', async () => {
    rig = openServiceRig();
    for (const accountId of ['g1', 'm1']) {
      rig.world.grants.add(accountId);
      rig.service.update({ enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId }, OWNER);
      for (const address of hostileAddresses().slice(0, 120)) {
        rig.world.address.value = address;
        expect(await rig.service.sendTest(OWNER), JSON.stringify(address).slice(0, 60)).toMatchObject({ sent: false, code: 'rejected' });
      }
    }
    rig.due();
    rig.f.vault.advance(9 * 3_600_000);
    rig.world.address.value = `${ADDRESS}\r\n${EVIL}`;
    expect(await rig.service.runDue()).toEqual({ outcome: 'failed', code: 'rejected' });
    expect(rig.world.wire).toEqual([]);
    expect(rig.sent()).toBe(0);
  });

  it('a valid address is addressed once, from and to itself, on Gmail and on Graph; a hostile Hub address blocks the send with no-hub-url and no request', async () => {
    rig = openServiceRig();
    rig.world.grants.add('m1');
    rig.enable();
    rig.world.address.value = 'Owner+Digest@Example.Test';
    expect(await rig.service.sendTest(OWNER)).toEqual({ sent: true, code: null, provider: 'gmail' });
    expectSoundMessage(sentMimes(rig.world)[0]!.raw, 'Owner+Digest@Example.Test');
    rig.service.update({ enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'm1' }, OWNER);
    expect(await rig.service.sendTest(OWNER)).toEqual({ sent: true, code: null, provider: 'microsoft' });
    expect(sentGraphBodies(rig.world)[0]!.message.toRecipients).toEqual([{ emailAddress: { address: 'Owner+Digest@Example.Test' } }]);
    const before = rig.world.wire.length;
    for (const value of refusedUrlsForService()) {
      rig.world.hub.url = value;
      expect(await rig.service.sendTest(OWNER)).toEqual({ sent: false, code: 'no-hub-url', provider: null });
      expect(() => rig!.service.update({ enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'm1' }, OWNER)).toThrowError(expect.objectContaining({ reason: 'no-hub-url' }));
    }
    expect(rig.world.wire.length).toBe(before);
  });
});

function refusedUrlsForService(): string[] {
  return ['https://hub.example.test\r\nBcc: evil@example.test', 'https://hub.example.test\u2028', 'https://hub.example.test\u0085', 'https://hub.example.test/\u202e', 'https://hub.example.test/\u0000', `https://hub.example.test/${'a'.repeat(500)}`, 'https://hüb.example.test', 'javascript:alert(1)'];
}
