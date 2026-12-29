/** Yjs-level cases against the real Hub doc store: partial edit, rewrite, IDs, offline owner, pending, spoofed client, restore, conflict copy. */
import * as Y from 'yjs';
import { splitBlock } from '@dude-devtools/savesphere-doc';
import { addParagraph, replica, type Replica } from '../../../../../apps/hub/src/savesphere/docs/doc-test-helpers.js';
import { apply, done, expect, fixture, judge, materialize, snapshotDoc, type Actor, type DocFixture, type Options, ALL } from './prov.js';

const block = (r: Replica, index: number): Y.XmlElement => r.doc.getXmlFragment('content').get(index) as Y.XmlElement;
const text = (r: Replica, index: number): Y.XmlText => block(r, index).get(0) as Y.XmlText;
const open = (f: DocFixture, id: string): Replica => replica(Y.encodeStateAsUpdate(snapshotDoc(f, id)));
const push = (f: DocFixture, id: string, updates: Uint8Array[], actor: Actor, options: Options = ALL): void => { for (const u of updates) apply(f, id, u, actor, options); };

/** A note with two owner paragraphs. */
function seed(id: string): DocFixture {
  const f = fixture();
  f.note(id);
  const owner = open(f, id);
  push(f, id, owner.edit((c) => { addParagraph(c, 'o1', 'Owner line about the quarterly budget review.'); addParagraph(c, 'o2', 'Owner second paragraph, untouched by anyone.'); }), 'owner');
  return f;
}

const SECRET = 'GUESTSECRET crimson otter 7731';

{
  console.log('-- guest types inside an owner block, one keystroke per update');
  const f = seed('a');
  const guest = open(f, 'a');
  for (let i = 0; i < SECRET.length; i++) push(f, 'a', guest.edit(() => text(guest, 0).insert(11 + i, SECRET[i]!)), 'guest');
  const flags = materialize(f, 'a');
  expect('edited owner block is flagged', flags[0]!.exact);
  expect('other owner block is not flagged', flags[1]!.exact || flags[1]!.ledger, false);
  judge(f, 'a', 'guest edits part of an owner block', SECRET);

  console.log('-- owner later deletes the guest words and writes their own');
  const owner = open(f, 'a');
  push(f, 'a', owner.edit(() => { text(owner, 0).delete(11, SECRET.length); text(owner, 0).insert(11, 'rewritten by me '); }), 'owner');
  const rewritten = materialize(f, 'a');
  expect('mark cleared once no guest character survives', rewritten[0]!.exact || rewritten[0]!.ledger, false);
}

{
  console.log('-- whole guest block; owner splits it mid-secret (Y-level splitBlock), with and without carry/ledger');
  for (const [name, options, leak] of [['exact ranges only', { carry: false, ledger: false }, true], ['ranges + carry', { carry: true, ledger: false }, false]] as const) {
    const f = seed('s');
    const guest = open(f, 's');
    push(f, 's', guest.edit((c) => { addParagraph(c, 'g1', `Intro words then ${SECRET} and the end.`); }), 'guest', options);
    const owner = open(f, 's');
    push(f, 's', owner.edit(() => { splitBlock(block(owner, 2), 22); }), 'owner', options);
    materialize(f, 's', options);
    judge(f, 's', `split: ${name}`, 'crimson otter 7731', leak);
  }
}

{
  console.log('-- guest inserts a block reusing an owner block ID (repair renames the later one)');
  const f = seed('d');
  const guest = open(f, 'd');
  push(f, 'd', guest.edit((c) => { addParagraph(c, 'o1', SECRET, 0); }), 'guest');
  f.store.applyUpdate('d', Y.encodeStateAsUpdate(guest.doc), null); // cache is warm; a reload repairs
  const reopened = materialize(f, 'd');
  judge(f, 'd', 'duplicate block ID, guest copy first', SECRET);
  expect('both same-ID rows share one flag until repair (over-taint, not a leak)', reopened.filter((r) => r.blockId === 'o1').every((r) => r.exact));
}

{
  console.log('-- owner replica edits offline, guest edits the same block, owner merges afterwards');
  const f = seed('m');
  const offline = open(f, 'm');
  const guest = open(f, 'm');
  push(f, 'm', guest.edit(() => text(guest, 0).insert(40, ` ${SECRET} `)), 'guest');
  push(f, 'm', offline.edit(() => { splitBlock(block(offline, 0), 20); text(offline, 0).insert(0, 'Offline: '); }), 'owner');
  materialize(f, 'm');
  judge(f, 'm', 'concurrent offline split plus guest insert', SECRET);
  console.log('-- owner replica then re-sends its whole state (it now holds guest structs)');
  Y.applyUpdate(offline.doc, Y.encodeStateAsUpdate(snapshotDoc(f, 'm')));
  apply(f, 'm', Y.encodeStateAsUpdate(offline.doc), 'owner');
  materialize(f, 'm');
  judge(f, 'm', 'full-state re-send does not re-attribute', SECRET);
}

{
  console.log('-- guest update with a gap: pending, then integrated by a later writer');
  const f = seed('p');
  const guest = open(f, 'p');
  const first = guest.edit((c) => { addParagraph(c, 'g1', 'first '); });
  const second = guest.edit((c) => { ((c.get(2) as Y.XmlElement).get(0) as Y.XmlText).insert(6, SECRET); });
  push(f, 'p', second, 'guest');
  push(f, 'p', first, 'owner'); // worst case: the missing part arrives under another writer
  materialize(f, 'p');
  judge(f, 'p', 'pending guest structs keep their author (recorded at receipt)', SECRET);
}

{
  console.log('-- guest writes under the OWNER client ID (a hostile writer picks its clientID)');
  const f = seed('c');
  const owner = open(f, 'c');
  push(f, 'c', owner.edit((c) => { addParagraph(c, 'o3', 'mine'); }), 'owner');
  const forged = new Y.Doc();
  forged.clientID = owner.doc.clientID;
  Y.applyUpdate(forged, Y.encodeStateAsUpdate(owner.doc));
  forged.clientID = owner.doc.clientID;
  const out: Uint8Array[] = [];
  forged.on('update', (u: Uint8Array) => out.push(u));
  (((forged.getXmlFragment('content').get(2) as Y.XmlElement).get(0)) as Y.XmlText).insert(4, ` ${SECRET}`);
  push(f, 'c', out, 'guest');
  materialize(f, 'c');
  judge(f, 'c', 'forged client ID is still attributed (by receipt)', SECRET);
  push(f, 'c', owner.edit(() => text(owner, 2).insert(4, ' owner keeps typing')), 'owner');
  const lost = !JSON.stringify(snapshotDoc(f, 'c').getXmlFragment('content').toString()).includes('owner keeps typing');
  expect('AS BUILT: the owner edit that collides with the forged clocks is silently dropped', lost);
  const known = Y.decodeStateVector(f.store.stateVector('c'));
  const refuse = out.some((u) => (Y.decodeUpdate(u).structs as any[]).some((s) => known.has(s.id.client)));
  expect('guard (guest may only write client IDs it introduced, with no clock gap) would refuse it', refuse);
}

{
  console.log('-- version restore: a snapshot with guest text is restored after the guest text was removed');
  for (const [name, options, leak] of [['ranges + carry, no ledger', { carry: true, ledger: false }, true], ['with ledger', ALL, false]] as const) {
    const f = seed('r');
    const guest = open(f, 'r');
    push(f, 'r', guest.edit((c) => { addParagraph(c, 'g1', SECRET); }), 'guest', options);
    const version = f.store.createSnapshot('r', 'named');
    const owner = open(f, 'r');
    push(f, 'r', owner.edit((c) => c.delete(2, 1)), 'owner', options);
    f.store.restoreSnapshot('r', version);
    materialize(f, 'r', options);
    judge(f, 'r', `restore: ${name}`, SECRET, leak);
  }
}

{
  console.log('-- conflict copy: copyDoc keeps struct IDs but the ranges are keyed by document');
  const f = seed('cc');
  const guest = open(f, 'cc');
  push(f, 'cc', guest.edit((c) => { addParagraph(c, 'g1', SECRET); addParagraph(c, 'g2', 'pin 4821'); }), 'guest');
  f.note('copy');
  f.store.copyDoc('cc', 'copy');
  materialize(f, 'copy');
  judge(f, 'copy', 'conflict copy, long secret (ledger saves it)', SECRET);
  judge(f, 'copy', 'conflict copy, short secret, ranges NOT copied', 'pin 4821', true);
  f.db.prepare("INSERT INTO guest_ranges SELECT 'note-body:copy', client, clock_from, clock_to, source FROM guest_ranges WHERE doc_id = 'note-body:cc'").run();
  materialize(f, 'copy');
  judge(f, 'copy', 'conflict copy, short secret, ranges copied with the document', 'pin 4821');
}

{
  console.log('-- guest deletes owner characters (composes words without typing any)');
  const f = seed('del');
  const guest = open(f, 'del');
  push(f, 'del', guest.edit(() => text(guest, 0).delete(0, 17)), 'guest');
  const flags = materialize(f, 'del');
  expect('a deletion alone leaves the block unflagged', flags[0]!.exact || flags[0]!.ledger, false);
}

{
  console.log('-- cost of the ledger: a guest uses an ordinary phrase; an unrelated owner note uses it too, later');
  const f = seed('g1note');
  const guest = open(f, 'g1note');
  push(f, 'g1note', guest.edit((c) => { addParagraph(c, 'g1', 'See you at the meeting on Monday.'); }), 'guest');
  f.note('unrelated');
  push(f, 'unrelated', open(f, 'unrelated').edit((c) => { addParagraph(c, 'u1', 'Minutes: decided at the meeting on budgets.'); }), 'owner');
  const flags = materialize(f, 'unrelated');
  expect('OVER-TAINT: an owner block in another note is flagged by a shared 16-character phrase', flags[0]!.ledger);
}

done();
