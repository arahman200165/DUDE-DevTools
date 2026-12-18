import { isSafeHeaderValue, isSafeMailAddress } from './mime-builder.js';
import type { DigestMessage } from './digest-template.js';
import { SEND_TIMEOUT_MS, classifySend, codeOfFetchError, codeOfTokenError, isAllowedSendUrl, readErrorBody, reasonWords } from './send-failure.js';
import type { SendResult } from './send-failure.js';

/**
 * The Microsoft Graph sender of the email digest (32-SS5, Milestone 1041; PD-260): ONE call, `POST <api base>/me/sendMail` with a JSON message and the SEND grant's access token, on the fixed host
 * `graph.microsoft.com`. Like the Gmail sender it takes **no recipient parameter**: `accountAddress` (Graph's own answer for the connected account) is the only recipient. The sender is the signed-in account (Graph sets it; this
 * module sets no `from`), the subject is the template's constant, the body is the fixed HTML. Redirects are refused, the call has a timeout, every failure is a closed code, and a 401 asks for ONE forced token refresh and retries once.
 * `saveToSentItems` stays on so the owner can see in their own Sent folder exactly what was sent.
 */
export const GRAPH_SEND_HOST = 'graph.microsoft.com';

export interface GraphSendInput {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** `https://graph.microsoft.com/v1.0` (a spec seam replaces it with a loopback fake). */
  apiBase: string;
  getToken: (options?: { forceRefresh?: boolean }) => Promise<string>;
  accountAddress: string;
  message: Pick<DigestMessage, 'subject' | 'html'>;
  timeoutMs?: number;
}

const SCOPE_WORDS = ['errorinsufficientpermissions', 'erroraccessdenied', 'accessdenied', 'insufficient privileges', 'scope', 'authorization_requestdenied', 'forbidden'];

export async function sendDigestViaGraph(input: GraphSendInput): Promise<SendResult> {
  // The same checks as the MIME builder, so one rule decides what may be an address or a header on every provider.
  if (!isSafeMailAddress(input.accountAddress) || !isSafeHeaderValue(input.message.subject) || input.message.html.length === 0) return { status: 'failed', code: 'rejected' };
  const url = `${input.apiBase}/me/sendMail`;
  if (!isAllowedSendUrl(url, GRAPH_SEND_HOST)) return { status: 'failed', code: 'internal' };
  const body = JSON.stringify({
    message: {
      subject: input.message.subject,
      body: { contentType: 'HTML', content: input.message.html },
      toRecipients: [{ emailAddress: { address: input.accountAddress } }],
    },
    saveToSentItems: true,
  });
  const attempt = async (forceRefresh: boolean): Promise<SendResult | 'unauthorized'> => {
    let token: string;
    try { token = await input.getToken(forceRefresh ? { forceRefresh: true } : undefined); } catch (error) { return { status: 'failed', code: codeOfTokenError(error) }; }
    let response: Response;
    try {
      response = await input.fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(input.timeoutMs ?? SEND_TIMEOUT_MS),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
        body,
      });
    } catch (error) {
      return { status: 'failed', code: codeOfFetchError(error) };
    }
    if (response.status === 202 || response.ok) { try { await response.body?.cancel(); } catch { /* best effort */ } return { status: 'sent' }; }
    if (response.status === 401) { try { await response.body?.cancel(); } catch { /* best effort */ } return 'unauthorized'; }
    return { status: 'failed', code: classifySend(response.status, reasonWords(await readErrorBody(response)), SCOPE_WORDS) };
  };
  const first = await attempt(false);
  if (first !== 'unauthorized') return first;
  const second = await attempt(true);
  return second === 'unauthorized' ? { status: 'failed', code: 'reauthorize-needed' } : second;
}

