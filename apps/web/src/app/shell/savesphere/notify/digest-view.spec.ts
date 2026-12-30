import { DIGEST_FAILURE_CODES } from '@dude-devtools/contracts/hub';
import { describe, expect, it } from 'vitest';
import {
  DIGEST_CONSENT_TEXT, DIGEST_FAILURE_WORDS, DIGEST_NEVER_SENT, DIGEST_NOT_SCHEDULED, accountLabel, accountView, digestErrorWords, disabledReasonLine, failureWords, formatDigestTime, lastOutcomeLine,
  lastSendLine, nextSendLine, revokeNote, scheduleLine, testResultLine,
} from './digest-view';
import { digestAccounts, digestState } from './testing/digest-fixtures';

describe('the email digest view model (Milestone 1041)', () => {
  it('has a plain sentence for every closed failure code and nothing else', () => {
    expect(Object.keys(DIGEST_FAILURE_WORDS).sort()).toEqual([...DIGEST_FAILURE_CODES].sort());
    for (const code of DIGEST_FAILURE_CODES) {
      expect(failureWords(code).length, code).toBeGreaterThan(20);
      expect(failureWords(code), code).toMatch(/[.]$/);
    }
    expect(failureWords('send-scope-missing')).toBe('DUDE-DevTools is not allowed to send from this account yet.');
    expect(failureWords('imap-cannot-send')).toBe('IMAP connections cannot send email; use Gmail or Microsoft 365.');
    expect(failureWords('no-hub-url')).toBe('This Hub has no public address, so the digest has no link to give.');
    expect(failureWords('too-many-failures')).toBe('The digest stopped after repeated failures. Save the schedule again or send a test to turn it back on.');
    expect(failureWords('account-mismatch')).toContain('not the account connected');
  });

  it('never repeats an unknown word from the Hub', () => {
    expect(failureWords('Quarterly Salary')).toBe('The digest could not be sent.');
    expect(failureWords(null)).toBe('The digest could not be sent.');
    expect(digestErrorWords('<script>')).toBe('The Hub could not do that. Try again.');
  });

  it('words every refusal and transport code of a failed call', () => {
    expect(digestErrorWords('no-hub-url')).toBe(DIGEST_FAILURE_WORDS['no-hub-url']);
    expect(digestErrorWords('imap-cannot-send')).toBe(DIGEST_FAILURE_WORDS['imap-cannot-send']);
    expect(digestErrorWords('send-scope-missing')).toBe(DIGEST_FAILURE_WORDS['send-scope-missing']);
    expect(digestErrorWords('no-send-account')).toContain('allowed to send');
    expect(digestErrorWords('step-up-required')).toContain('password was not confirmed');
    expect(digestErrorWords('forbidden')).toContain('password was not accepted');
    expect(digestErrorWords('network')).toContain('could not be reached');
    expect(digestErrorWords('unauthorized')).toContain('Sign in again');
  });

  it('keeps the consent text exactly', () => {
    expect(DIGEST_CONSENT_TEXT).toBe('DUDE-DevTools will be able to send email from your account. This digest goes only to yourself and includes no titles or text. The same permission sends share invites only if you also allow invite email.');
  });

  it('formats times in the Hub-reported zone and says nothing for a missing or unreadable one', () => {
    expect(formatDigestTime('2026-12-17T08:00:00.000Z', 'Europe/London', 'en-GB')).toContain('08:00');
    expect(formatDigestTime('2026-12-17T08:00:00.000Z', 'Asia/Tokyo', 'en-GB')).toContain('17:00');
    expect(formatDigestTime('2026-12-17T08:00:00.000Z', 'Not/AZone', 'en-GB')).not.toBeNull();
    expect(formatDigestTime(null, 'Europe/London')).toBeNull();
    expect(formatDigestTime('nonsense', 'Europe/London')).toBeNull();
  });

  it('words the schedule with its time zone', () => {
    expect(scheduleLine({ cadence: 'daily', time: '08:00', weekday: 1 }, 'Europe/London')).toBe('Sent at 08:00 in Europe/London.');
    expect(scheduleLine({ cadence: 'weekly', time: '06:45', weekday: 3 }, 'America/New_York')).toBe('Sent on Wednesday at 06:45 in America/New_York.');
  });

  it('labels an account by provider and the Hub\'s masked hint, never an invented address', () => {
    expect(accountLabel({ provider: 'gmail', accountHint: 'a***@example.com' })).toBe('Gmail, a***@example.com');
    expect(accountLabel({ provider: 'microsoft', accountHint: '' })).toBe('Microsoft 365');
    expect(accountLabel({ provider: 'imap', accountHint: '  ' })).toBe('IMAP');
  });

  it('lists IMAP as disabled with its note, and offers Allow or Stop by the grant', () => {
    const [gmail, graph, imap] = digestAccounts().map(accountView);
    expect(gmail).toMatchObject({ selectable: true, action: 'allow', status: 'Sending not allowed yet', note: null });
    expect(graph).toMatchObject({ selectable: true, action: 'revoke', status: 'Sending allowed' });
    expect(imap).toMatchObject({ selectable: false, action: null, note: 'IMAP connections cannot send email' });
  });

  it('words the last outcome, the next and last send and why it is off', () => {
    const sent = digestState();
    expect(lastOutcomeLine(sent, 'en-GB')).toContain('Last digest sent');
    expect(lastOutcomeLine(digestState({ lastOutcome: null, lastSentAt: null }))).toBe(DIGEST_NEVER_SENT);
    expect(lastOutcomeLine(digestState({ lastOutcome: { at: '2026-12-17T08:00:00.000Z', outcome: 'nothing-to-send', code: null } }))).toContain('nothing was due');
    const failed = lastOutcomeLine(digestState({ lastOutcome: { at: '2026-12-17T08:00:00.000Z', outcome: 'failed', code: 'rate-limited' } }));
    expect(failed).toContain('could not be sent');
    expect(failed).toContain(DIGEST_FAILURE_WORDS['rate-limited']);
    expect(nextSendLine(sent, 'en-GB')).toMatch(/^Next send: .*08:00/);
    expect(nextSendLine(digestState({ nextAt: null }))).toBe(DIGEST_NOT_SCHEDULED);
    expect(lastSendLine(digestState({ lastSentAt: null }))).toBe(DIGEST_NEVER_SENT);
    expect(disabledReasonLine(digestState())).toBeNull();
    expect(disabledReasonLine(digestState({ disabledReason: 'too-many-failures' }))).toBe(DIGEST_FAILURE_WORDS['too-many-failures']);
  });

  it('words a test result and what stopping sending leaves to do', () => {
    expect(testResultLine({ sent: true, code: null, provider: 'gmail' })).toContain('Gmail');
    expect(testResultLine({ sent: false, code: 'send-scope-missing', provider: null })).toContain('not allowed to send');
    expect(revokeNote('microsoft', false)).toContain('app access page');
    expect(revokeNote('gmail', true)).toContain('link the account again for capture');
    expect(revokeNote('gmail', true)).toContain('Google was asked to revoke');
    expect(revokeNote('gmail', false)).toContain('third-party access');
  });
});
