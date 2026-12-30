import { randomBytes } from 'node:crypto';
import type { DigestFailureCode } from '@dude-devtools/contracts/hub';
import type { OpenedMailSend } from '../mail/mail-send-access.js';
import { MimeError, isSafeHeaderValue, isSafeMailAddress, rfc5322Date } from '../notify/digest/mime-builder.js';
import { SEND_TIMEOUT_MS, classifySend, codeOfFetchError, codeOfTokenError, isAllowedSendUrl, readErrorBody, reasonWords } from '../notify/digest/send-failure.js';
import type { SendResult } from '../notify/digest/send-failure.js';

/**
 * The guest invite email (32-SS6, Milestone 1079, PD-269). Its own MIME and senders, so the digest's still cannot name a recipient. Both addresses pass the digest's strict grammar, the subject and the body are
 * constants, and the only variable text is the one-time link, which is checked to be a plain `https` or `http` address with the invite fragment. Plain text only. Failures are closed codes.
 */
export const INVITE_SUBJECT = 'You have been invited to a DUDE-DevTools share';

const LINK = /^https?:\/\/[A-Za-z0-9.\-[\]:]+(?:\/[A-Za-z0-9._~\-/]*)?#invite=[A-Za-z0-9_-]{1,200}$/;

export function inviteText(link: string): string {
  if (!LINK.test(link)) throw new MimeError('body');
  return [
    'Someone has shared content with you from their DUDE-DevTools Hub.', '',
    'Open this link and sign in with the Google account for this email address:', link, '',
    'The link works once and for 7 days. If you did not expect this message, ignore it.', '',
  ].join('\r\n');
}

export function buildInviteMime(input: { from: string; to: string; link: string; now: Date; random?: (size: number) => Buffer }): Buffer {
  if (!isSafeMailAddress(input.from) || !isSafeMailAddress(input.to)) throw new MimeError('address');
  const random = input.random ?? randomBytes;
  const headers = [
    `From: <${input.from}>`,
    `To: <${input.to}>`,
    `Subject: ${INVITE_SUBJECT}`,
    `Date: ${rfc5322Date(input.now)}`,
    `Message-ID: <${random(16).toString('hex')}@${input.from.slice(input.from.indexOf('@') + 1)}>`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ];
  const body = Buffer.from(inviteText(input.link), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n').replace(/\r\n$/, '');
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}\r\n`, 'utf8');
}

const HOSTS = { gmail: 'gmail.googleapis.com', microsoft: 'graph.microsoft.com' } as const;
const SCOPE_WORDS = ['insufficientpermissions', 'access_token_scope_insufficient', 'errorinsufficientpermissions', 'erroraccessdenied', 'accessdenied', 'scope'];

export async function sendInvite(opened: OpenedMailSend, input: { to: string; link: string; now: Date; timeoutMs?: number | undefined; random?: ((size: number) => Buffer) | undefined }): Promise<SendResult> {
  let url: string;
  let body: string;
  try {
    if (opened.provider === 'gmail') {
      url = `${opened.apiBase}/messages/send`;
      body = JSON.stringify({ raw: buildInviteMime({ from: opened.address, to: input.to, link: input.link, now: input.now, ...(input.random === undefined ? {} : { random: input.random }) }).toString('base64url') });
    } else {
      if (!isSafeMailAddress(input.to) || !isSafeHeaderValue(INVITE_SUBJECT)) return { status: 'failed', code: 'rejected' };
      url = `${opened.apiBase}/me/sendMail`;
      // Not kept in Sent Items: the message holds a live link.
      body = JSON.stringify({ message: { subject: INVITE_SUBJECT, body: { contentType: 'Text', content: inviteText(input.link) }, toRecipients: [{ emailAddress: { address: input.to } }] }, saveToSentItems: false });
    }
  } catch (error) {
    return { status: 'failed', code: error instanceof MimeError ? 'rejected' : 'internal' };
  }
  if (!isAllowedSendUrl(url, HOSTS[opened.provider])) return { status: 'failed', code: 'internal' };
  const attempt = async (forceRefresh: boolean): Promise<SendResult | 'unauthorized'> => {
    let token: string;
    try { token = await opened.getToken(forceRefresh ? { forceRefresh: true } : undefined); } catch (error) { return { status: 'failed', code: codeOfTokenError(error) }; }
    let response: Response;
    try {
      response = await opened.fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(input.timeoutMs ?? SEND_TIMEOUT_MS),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' }, body,
      });
    } catch (error) {
      return { status: 'failed', code: codeOfFetchError(error) };
    }
    if (response.ok) { try { await response.body?.cancel(); } catch { /* best effort */ } return { status: 'sent' }; }
    if (response.status === 401) { try { await response.body?.cancel(); } catch { /* best effort */ } return 'unauthorized'; }
    const code: DigestFailureCode = classifySend(response.status, reasonWords(await readErrorBody(response)), SCOPE_WORDS);
    return { status: 'failed', code };
  };
  const first = await attempt(false);
  if (first !== 'unauthorized') return first;
  const second = await attempt(true);
  return second === 'unauthorized' ? { status: 'failed', code: 'reauthorize-needed' } : second;
}
