import type { DigestMessage } from './digest-template.js';
import { MimeError, buildMimeMessage } from './mime-builder.js';
import { SEND_TIMEOUT_MS, classifySend, codeOfFetchError, codeOfTokenError, isAllowedSendUrl, readErrorBody, reasonWords } from './send-failure.js';
import type { SendResult } from './send-failure.js';

/**
 * The Gmail sender of the email digest (32-SS5, Milestone 1041; PD-260): ONE call, `POST <api base>/messages/send` with `{ raw: <base64url RFC 822> }` and the SEND grant's access token, on the fixed host
 * `gmail.googleapis.com`. The function takes **no recipient parameter**: `accountAddress` is both the From and the To of the message the MIME builder makes, so a send to anyone else cannot be expressed. Redirects are refused,
 * the call has a timeout, the response is read only for closed reason words, and every failure is a closed code (never Google's text, the token or the address). A 401 asks the token source for ONE forced refresh and retries once.
 */
export const GMAIL_SEND_HOST = 'gmail.googleapis.com';

export interface GmailSendInput {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** `https://gmail.googleapis.com/gmail/v1/users/me` (a spec seam replaces it with a loopback fake). */
  apiBase: string;
  getToken: (options?: { forceRefresh?: boolean }) => Promise<string>;
  /** The connected account's own address, as the provider reported it. */
  accountAddress: string;
  message: Pick<DigestMessage, 'subject' | 'text' | 'html'>;
  now: Date;
  timeoutMs?: number;
  random?: (size: number) => Buffer;
}

const SCOPE_WORDS = ['insufficientpermissions', 'access_token_scope_insufficient', 'insufficient authentication scopes', 'scope'];

export async function sendDigestViaGmail(input: GmailSendInput): Promise<SendResult> {
  let raw: string;
  try {
    raw = buildMimeMessage({ address: input.accountAddress, subject: input.message.subject, text: input.message.text, html: input.message.html, now: input.now, ...(input.random === undefined ? {} : { random: input.random }) }).toString('base64url');
  } catch (error) {
    return { status: 'failed', code: error instanceof MimeError ? 'rejected' : 'internal' };
  }
  const url = `${input.apiBase}/messages/send`;
  if (!isAllowedSendUrl(url, GMAIL_SEND_HOST)) return { status: 'failed', code: 'internal' };
  const attempt = async (forceRefresh: boolean): Promise<SendResult | 'unauthorized'> => {
    let token: string;
    try { token = await input.getToken(forceRefresh ? { forceRefresh: true } : undefined); } catch (error) { return { status: 'failed', code: codeOfTokenError(error) }; }
    let response: Response;
    try {
      response = await input.fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(input.timeoutMs ?? SEND_TIMEOUT_MS),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ raw }),
      });
    } catch (error) {
      return { status: 'failed', code: codeOfFetchError(error) };
    }
    if (response.ok) { try { await response.body?.cancel(); } catch { /* best effort */ } return { status: 'sent' }; }
    if (response.status === 401) { try { await response.body?.cancel(); } catch { /* best effort */ } return 'unauthorized'; }
    return { status: 'failed', code: classifySend(response.status, reasonWords(await readErrorBody(response)), SCOPE_WORDS) };
  };
  const first = await attempt(false);
  if (first !== 'unauthorized') return first;
  const second = await attempt(true);
  return second === 'unauthorized' ? { status: 'failed', code: 'reauthorize-needed' } : second;
}
