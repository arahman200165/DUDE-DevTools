import { describe, expect, it } from 'vitest';
import { DIGEST_EXAMPLE_COUNTS, DIGEST_LINK_PATH, buildDigestMessage, validateDigestHubUrl } from './digest-template.js';

/** The fixed template (32-SS5, Milestone 1041; PD-260, PD-264): counts and one link, nothing else can reach the message. */
const HUB = 'https://hub.example.test';
const HOSTILE = [
  'Secret title SENTINEL-TITLE', '<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', 'line1\r\nBcc: attacker@example.test', 'javascript:alert(1)', '{{constructor}}', '${process.env.HOME}', "'; DROP TABLE items;--",
];

describe('buildDigestMessage', () => {
  it('builds one fixed message with only the kinds that have a count, one link and no item text', () => {
    const message = buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl: HUB });
    if (typeof message === 'string') throw new Error(message);
    expect(message.total).toBe(14);
    expect(message.subject).toBe('DUDE-DevTools digest: 14 things need your attention');
    expect(message.link).toBe(`${HUB}${DIGEST_LINK_PATH}`);
    expect(message.text.split('\r\n').filter((line) => line.includes('http'))).toEqual([`Open DUDE-DevTools: ${HUB}/app`]);
    expect(message.html).toContain(`<a href="${HUB}/app">`);
    expect(message.text).toContain('counts only, never titles');
  });

  it('leaves out a kind whose count is zero, and says "1 thing needs" for one', () => {
    const message = buildDigestMessage({ counts: { reminder: 1 }, hubUrl: HUB });
    if (typeof message === 'string') throw new Error(message);
    expect(message.subject).toBe('DUDE-DevTools digest: 1 thing needs your attention');
    expect(message.text.split('\r\n').filter((line) => line.startsWith('- '))).toHaveLength(1);
  });

  it('marks a test send in the subject and the body', () => {
    const message = buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl: HUB, test: true });
    if (typeof message === 'string') throw new Error(message);
    expect(message.subject).toBe('DUDE-DevTools digest (test)');
    expect(message.text).toContain('This is a test of the email digest');
  });

  it('never builds an empty digest, and never one without a usable link', () => {
    expect(buildDigestMessage({ counts: {}, hubUrl: HUB })).toBe('nothing-to-send');
    expect(buildDigestMessage({ counts: { reminder: 0, task: -4, cards: Number.NaN, review: 'x' }, hubUrl: HUB })).toBe('nothing-to-send');
    expect(buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl: undefined })).toBe('no-hub-url');
    expect(buildDigestMessage({ counts: DIGEST_EXAMPLE_COUNTS, hubUrl: 'ftp://hub.example.test' })).toBe('no-hub-url');
  });

  it('fuzz: no hostile string passed through any entry point reaches the subject, the text or the HTML', () => {
    const attempts: unknown[] = [];
    for (const hostile of HOSTILE) {
      attempts.push(
        { counts: { reminder: hostile, task: hostile, cards: hostile, review: hostile }, hubUrl: HUB },
        { counts: { reminder: 3, [hostile]: 9, title: hostile, items: [hostile] }, hubUrl: HUB },
        { counts: { reminder: 3 }, hubUrl: hostile },
        { counts: { reminder: 3 }, hubUrl: `${HUB}/${hostile}` },
        { counts: { reminder: 3 }, hubUrl: `https://${hostile}` },
        { counts: Object.assign(Object.create({ reminder: hostile }), { task: 1 }), hubUrl: HUB },
        { counts: { reminder: { toString: () => hostile }, task: 1 }, hubUrl: HUB, test: hostile },
      );
    }
    for (const attempt of attempts) {
      const message = buildDigestMessage(attempt as never);
      if (typeof message === 'string') continue;
      const everything = `${message.subject}\n${message.text}\n${message.html}`;
      // A path made of URL-legal characters is just a path on the Hub's own https origin (the scheme and host stay fixed); everything else must be absent.
      for (const hostile of HOSTILE) if (!everything.includes(`https://hub.example.test/${hostile}/app`)) expect(everything).not.toContain(hostile);
      expect(message.link.startsWith('https://hub.example.test')).toBe(true);
      expect(message.html).not.toMatch(/<(?!\/?(?:html|body|p|ul|li|a)[ >]|!doctype)/);
      expect(everything).not.toMatch(/SENTINEL/);
      expect(message.subject).toMatch(/^[\x20-\x7e]+$/);
    }
  });
});

describe('validateDigestHubUrl', () => {
  it('accepts an http(s) origin with an optional path and drops a trailing slash', () => {
    expect(validateDigestHubUrl('https://hub.example.test/')).toBe('https://hub.example.test');
    expect(validateDigestHubUrl('https://hub.example.test:8443/dude/')).toBe('https://hub.example.test:8443/dude');
    expect(validateDigestHubUrl('http://192.168.1.5:8080')).toBe('http://192.168.1.5:8080');
  });

  it('refuses credentials, a query, a fragment, a control or markup character, a CRLF, a non-http scheme and a long value', () => {
    for (const bad of [
      'https://user:pw@hub.example.test', 'https://hub.example.test/?a=1', 'https://hub.example.test/#x', 'https://hub.example.test/a b', 'https://hub.example.test/"', 'https://hub.example.test/<x>',
      'https://hub.example.test/\r\nBcc: a@b.test', 'https://hub.example.test/\u0000', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://x.test', '', `https://hub.example.test/${'a'.repeat(300)}`, 'https://hub.example.test/é', 42, null, undefined,
    ]) expect(validateDigestHubUrl(bad)).toBeNull();
  });
});
