import { describe, expect, it } from 'vitest';
import { MimeError, buildMimeMessage, isSafeHeaderValue, isSafeMailAddress, rfc5322Date } from './mime-builder.js';

/** Header safety (32-SS5, Milestone 1041; PD-260): a value that fails its check throws, it is never cleaned up and sent, and the recipient is the sender. */
const NOW = new Date('2026-12-17T10:00:00Z');
const fixed = (size: number): Buffer => Buffer.alloc(size, 0xab);
const build = (overrides: Partial<Parameters<typeof buildMimeMessage>[0]> = {}): string =>
  buildMimeMessage({ address: 'owner@example.test', subject: 'DUDE-DevTools digest: 3 things need your attention', text: 'Body text\r\n', html: '<p>Body</p>', now: NOW, random: fixed, ...overrides }).toString('utf8');
const headersOf = (message: string): string[] => message.split('\r\n\r\n')[0]!.split('\r\n');

describe('buildMimeMessage', () => {
  it('has the recipient equal to the sender and nothing else addressed', () => {
    const headers = headersOf(build());
    expect(headers).toContain('From: <owner@example.test>');
    expect(headers).toContain('To: <owner@example.test>');
    expect(headers.filter((h) => /^(cc|bcc|reply-to|sender):/i.test(h))).toEqual([]);
    expect(headers).toContain('Date: Thu, 17 Dec 2026 10:00:00 +0000');
    expect(headers).toContain('Auto-Submitted: auto-generated');
  });

  it('carries both bodies as base64 so no line of the body can start a header', () => {
    const message = build({ text: 'Bcc: attacker@example.test\r\n\r\nX-Injected: 1' });
    expect(message).not.toContain('Bcc: attacker');
    const decoded = [...message.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)].map((m) => Buffer.from(m[1]!.replace(/\r\n/g, ''), 'base64').toString('utf8'));
    expect(decoded[0]).toContain('Bcc: attacker@example.test');
    expect(decoded[1]).toBe('<p>Body</p>');
  });

  it('fuzz: CR, LF and friends in the address, the subject or any header path throw and never produce a message', () => {
    const injections = ['\r\nBcc: attacker@example.test', '\nBcc: attacker@example.test', '\rX: y', '\u0000', '\u2028Bcc: a@b.test', ' <attacker@example.test>', ',attacker@example.test', ';x', '"x"', '\\', '<', '>'];
    for (const injection of injections) {
      expect(() => build({ address: `owner${injection}@example.test` })).toThrow(MimeError);
      expect(() => build({ address: `owner@example.test${injection}` })).toThrow(MimeError);
      expect(() => build({ address: `owner@exam${injection}ple.test` })).toThrow(MimeError);
    }
    // A subject is a header VALUE: printable punctuation is fine there, a control or non-ASCII character is not.
    for (const injection of ['\r\nBcc: attacker@example.test', '\nBcc: x', '\rX: y', '\u0000', '\u2028Bcc: a@b.test', '\t', 'é']) expect(() => build({ subject: `Digest${injection}` })).toThrow(MimeError);
    expect(() => build({ address: 'Owner Name <owner@example.test>' })).toThrow(MimeError);
    expect(() => build({ address: 'a@b.test, c@d.test' })).toThrow(MimeError);
    expect(() => build({ address: 'owner@localhost' })).toThrow(MimeError);
    expect(() => build({ address: '' })).toThrow(MimeError);
    expect(() => build({ text: '' })).toThrow(MimeError);
  });

  it('uses fresh random ids by default', () => {
    const a = buildMimeMessage({ address: 'owner@example.test', subject: 'S', text: 't', html: 'h', now: NOW }).toString();
    const b = buildMimeMessage({ address: 'owner@example.test', subject: 'S', text: 't', html: 'h', now: NOW }).toString();
    expect(/^Message-ID: (.*)$/m.exec(a)![1]).not.toBe(/^Message-ID: (.*)$/m.exec(b)![1]);
  });
});

describe('the checks', () => {
  it('isSafeMailAddress is strict', () => {
    expect(isSafeMailAddress('first.last+tag@sub.example.test')).toBe(true);
    for (const bad of ['a@b', 'a..b@example.test', 'a@exa mple.test', 'a@-example.test', `${'a'.repeat(65)}@example.test`, 5, null]) expect(isSafeMailAddress(bad)).toBe(false);
  });
  it('isSafeHeaderValue is printable ASCII only', () => {
    expect(isSafeHeaderValue('Plain subject: 3')).toBe(true);
    for (const bad of ['', 'é', 'a\tb', 'a\nb', 'x'.repeat(201)]) expect(isSafeHeaderValue(bad)).toBe(false);
  });
  it('rfc5322Date is UTC', () => {
    expect(rfc5322Date(new Date('2026-01-02T03:04:05Z'))).toBe('Fri, 02 Jan 2026 03:04:05 +0000');
  });
});
