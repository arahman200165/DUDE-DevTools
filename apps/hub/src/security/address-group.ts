import { isIPv6 } from 'node:net';
import { normalizePeerAddress } from './trusted-proxy.js';

/**
 * The key a per-address allowance is counted under: an IPv4 address as it is (mapped spellings unwrapped), an IPv6 address as its /64, which one client commonly holds whole.
 * Anything unreadable is its own group.
 */
export function addressGroup(address: string): string {
  const plain = normalizePeerAddress(address);
  if (!isIPv6(plain)) return plain;
  const [head = '', tail] = plain.toLowerCase().split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  // A trailing dotted quad stands for two hextets.
  const width = left.length + right.length + ([...left, ...right].some((part) => part.includes('.')) ? 1 : 0);
  const zeros = tail === undefined ? [] : Array<string>(Math.max(0, 8 - width)).fill('0');
  return `${[...left, ...zeros, ...right].slice(0, 4).map((part) => part.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
