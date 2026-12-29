/**
 * Spike 1049 harness. The store is the REAL Hub `createDocStore` over a real `savesphere.db`; "what a guest receives" is exactly the two payloads the document socket
 * sends (`doc-socket.ts`): sync step 2 = `store.diffSince(ref, guestStateVector)` and the live relay = `event.update` from `store.onApplied`.
 */
import * as Y from 'yjs';
import { docFixture, type DocFixture } from '../../../../../apps/hub/src/savesphere/docs/doc-test-helpers.js';
import type { DocRef } from '../../../../../apps/hub/src/savesphere/docs/doc-store.js';

export { docFixture, type DocFixture, type DocRef };

/** Is the UTF-8 form of `secret` anywhere in the bytes? (Yjs writes every string as UTF-8.) */
export const has = (bytes: Uint8Array, secret: string): boolean => Buffer.from(bytes).includes(Buffer.from(secret, 'utf8'));

/** A guest opening the document with an empty replica: the sync step 2 payload. */
export const guestOpen = (f: DocFixture, ref: DocRef): Uint8Array => f.store.diffSince(ref, Y.encodeStateVector(new Y.Doc()));

/** Runs `edit` on an owner client doc (synced from the Hub first) and pushes every transaction's update through `applyUpdate`, as the socket does. Returns the raw updates. */
export function ownerEdit(f: DocFixture, ref: DocRef, client: Y.Doc, edit: () => void): Uint8Array[] {
  const updates: Uint8Array[] = [];
  const capture = (u: Uint8Array): void => { updates.push(u); };
  client.on('update', capture);
  try { edit(); } finally { client.off('update', capture); }
  for (const u of updates) f.store.applyUpdate(ref, u, null);
  return updates;
}

export function ownerClient(f: DocFixture, ref: DocRef): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, guestOpen(f, ref));
  return doc;
}

let failures = 0;
/** Records one observation. `expected` is what the spike found; a different result means the code changed and RESULTS.md is stale. */
export function check(label: string, leaks: boolean, expected: boolean): void {
  const ok = leaks === expected;
  if (!ok) failures += 1;
  console.log(`${ok ? '  ' : '!!'} ${leaks ? 'yes' : 'no '}  ${label}`);
}
export function note(line: string): void { console.log(`     ${line}`); }
export function done(): never { process.exit(failures === 0 ? 0 : 1); }
