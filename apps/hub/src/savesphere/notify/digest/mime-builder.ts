import { randomBytes } from 'node:crypto';

/**
 * RFC 5322 assembly of the digest (32-SS5, Milestone 1041; PD-260). EVERY header value is a constant or derived from VALIDATED configuration, and nothing the owner typed can reach a header:
 * - `From` and `To` are the SAME bare address (`<local@domain>`, never a display name, so no owner display name can ever be there), taken from the provider's answer for the connected account and accepted only by a STRICT address
 *   grammar that has no room for CR, LF, NUL, a space, an angle bracket, a quote, a comma, a semicolon or a backslash;
 * - `Subject` is the template's constant (plus an integer), checked to be printable ASCII;
 * - `Date` is generated from the clock, `Message-ID` from random bytes and the address's own domain, the MIME boundary from random bytes.
 * Any value that fails its check THROWS `MimeError` and no message is built: a header is never "cleaned up" and sent. The recipient is the sender by construction: there is one address parameter.
 */
export class MimeError extends Error {
  constructor(readonly field: 'address' | 'subject' | 'body') {
    super(`The digest message cannot be built (${field}).`);
    this.name = 'MimeError';
  }
}

const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const ADDRESS = new RegExp(`^[A-Za-z0-9._%+-]{1,64}@${LABEL}(?:\\.${LABEL})+$`);

/** True for a plain `local@domain` mailbox of at most 254 characters, in the strict grammar above. */
export const isSafeMailAddress = (value: unknown): value is string => typeof value === 'string' && value.length <= 254 && ADDRESS.test(value) && !value.includes('..');

const HEADER_VALUE = /^[\x20-\x7e]{1,200}$/;
/** Printable ASCII only: a CR, LF, NUL or any other control or non-ASCII character is refused, never stripped. */
export const isSafeHeaderValue = (value: unknown): value is string => typeof value === 'string' && HEADER_VALUE.test(value);

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const two = (n: number): string => String(n).padStart(2, '0');

/** An RFC 5322 date in UTC (`Thu, 17 Dec 2026 10:00:00 +0000`). */
export function rfc5322Date(at: Date): string {
  return `${DAYS[at.getUTCDay()]}, ${two(at.getUTCDate())} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()} ${two(at.getUTCHours())}:${two(at.getUTCMinutes())}:${two(at.getUTCSeconds())} +0000`;
}

const wrap76 = (base64: string): string => base64.replace(/(.{76})/g, '$1\r\n').replace(/\r\n$/, '');
const part = (type: string, body: string): string => `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(Buffer.from(body, 'utf8').toString('base64'))}\r\n`;

export interface MimeInput {
  /** The connected account's own address: the From AND the To. */
  address: string;
  subject: string;
  text: string;
  html: string;
  now: Date;
  /** A spec seam: fixed random bytes (16) for the Message-ID and the boundary. */
  random?: (size: number) => Buffer;
}

/** The message as bytes (CRLF line endings), `multipart/alternative` with a text part and an HTML part. */
export function buildMimeMessage(input: MimeInput): Buffer {
  if (!isSafeMailAddress(input.address)) throw new MimeError('address');
  if (!isSafeHeaderValue(input.subject)) throw new MimeError('subject');
  if (typeof input.text !== 'string' || typeof input.html !== 'string' || input.text.length === 0 || input.html.length === 0) throw new MimeError('body');
  const random = input.random ?? randomBytes;
  const domain = input.address.slice(input.address.indexOf('@') + 1);
  const messageId = `<${random(16).toString('hex')}@${domain}>`;
  const boundary = `dude-${random(16).toString('hex')}`;
  const headers = [
    `From: <${input.address}>`,
    `To: <${input.address}>`,
    `Subject: ${input.subject}`,
    `Date: ${rfc5322Date(input.now)}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const body = [
    `--${boundary}\r\n${part('text/plain', input.text)}`,
    `--${boundary}\r\n${part('text/html', input.html)}`,
    `--${boundary}--\r\n`,
  ].join('');
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}`, 'utf8');
}
