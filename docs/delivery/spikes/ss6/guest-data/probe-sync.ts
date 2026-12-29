/** What travels over the socket besides the gc'd state: the live relay (raw writer updates), the update log, and Yjs pending structs. */
import * as Y from 'yjs';
import { contentFragment } from '@dude-devtools/savesphere-doc';
import { addParagraph, replica } from '../../../../../apps/hub/src/savesphere/docs/doc-test-helpers.js';
import { check, docFixture, done, guestOpen, has } from './lib.js';

const f = docFixture();
f.note('n');
// The guest socket is already open: everything `onApplied` emits is relayed to it byte for byte (doc-socket.ts `stopRelay`).
const relayed: Uint8Array[] = [];
f.store.onApplied((event) => relayed.push(event.update));

// An owner device that was offline: typed a secret, deleted it, kept writing; then pushes the merged update (or the two updates one by one).
const offline = (): { updates: Uint8Array[] } => {
  const device = replica(guestOpen(f, 'n'));
  const typed = device.edit((fragment) => { addParagraph(fragment, 'blockaaaaaaaaaaa', 'SECRET-OFFLINE'); });
  const deleted = device.edit((fragment) => { fragment.delete(fragment.length - 1, 1); });
  const kept = device.edit((fragment) => { addParagraph(fragment, 'blockbbbbbbbbbbb', 'kept'); });
  return { updates: [...typed, ...deleted, ...kept] };
};
f.store.applyUpdate('n', Y.mergeUpdates(offline().updates), 'dev1');
check('guest OPENING the document after the merged push', has(guestOpen(f, 'n'), 'SECRET-OFFLINE'), false);
check('live relay of one merged offline update (Y.mergeUpdates does not gc)', relayed.some((u) => has(u, 'SECRET-OFFLINE')), true);
const log = f.store.pullUpdates('n', 0).updates;
check('update log (`pullUpdates`, the HTTP pull and replica route)', log.some((u) => has(u.update, 'SECRET-OFFLINE')), true);

console.log('-- same, pushed as three separate updates (a replica outbox)');
f.note('m');
relayed.length = 0;
{
  const device = replica(guestOpen(f, 'm'));
  const updates = [
    ...device.edit((fragment) => { addParagraph(fragment, 'blockcccccccccccc', 'SECRET-OUTBOX'); }),
    ...device.edit((fragment) => { fragment.delete(0, 1); }),
  ];
  f.store.batchPush('m', updates, 'dev1');
}
check('live relay of an outbox replay', relayed.some((u) => has(u, 'SECRET-OUTBOX')), true);
check('guest opening afterwards', has(guestOpen(f, 'm'), 'SECRET-OUTBOX'), false);

console.log('-- proposed guest relay: never forward the writer bytes; send the Hub diff since the state vector before the apply');
f.note('p');
{
  const before = f.store.stateVector('p');
  const device = replica(guestOpen(f, 'p'));
  const typed = device.edit((fragment) => { addParagraph(fragment, 'blockddddddddddd', 'SECRET-PROPOSED'); });
  const removed = device.edit((fragment) => { fragment.delete(0, 1); addParagraph(fragment, 'blockeeeeeeeeeee', 'kept text'); });
  f.store.applyUpdate('p', Y.mergeUpdates([...typed, ...removed]), 'dev1');
  const diff = f.store.diffSince('p', before);
  check('Hub diff carries the deleted text', has(diff, 'SECRET-PROPOSED'), false);
  const guest = new Y.Doc();
  Y.applyUpdate(guest, diff);
  check('Hub diff carries the kept text', has(Y.encodeStateAsUpdate(guest), 'kept text'), true);
  // A pure deletion: the state vector does not move, the diff still carries the delete set.
  const sv = f.store.stateVector('p');
  f.store.applyUpdate('p', device.edit((fragment) => { fragment.delete(0, fragment.length); })[0]!, 'dev1');
  Y.applyUpdate(guest, f.store.diffSince('p', sv));
  check('guest still sees content after a pure delete sent as a Hub diff', contentFragment(guest).length > 0, false);
}

console.log('-- pending structs: an update whose dependency has not arrived is kept un-collected and re-encoded');
f.note('q');
{
  const device = replica(guestOpen(f, 'q'));
  const first = device.edit((fragment) => { addParagraph(fragment, 'blockfffffffffff', 'first'); });
  const second = device.edit((fragment) => { addParagraph(fragment, 'blockggggggggggg', 'SECRET-PENDING'); });
  const third = device.edit((fragment) => { fragment.delete(1, 1); });
  f.store.applyUpdate('q', second[0]!, 'dev1');
  f.store.applyUpdate('q', third[0]!, 'dev1');
  check('guest state while `first` is missing carries the deleted text', has(guestOpen(f, 'q'), 'SECRET-PENDING'), true);
  f.store.applyUpdate('q', first[0]!, 'dev1');
  check('guest state after `first` arrives', has(guestOpen(f, 'q'), 'SECRET-PENDING'), false);
}
f.close();
done();
