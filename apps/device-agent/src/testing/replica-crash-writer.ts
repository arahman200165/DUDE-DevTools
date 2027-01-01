// Test helper (32-SS6, Milestone 1106): opens a SaveSphere replica in the directory given as argv[2] and writes offline edits forever, printing one line per acknowledged
// item. The replica crash spec bundles this file, spawns it and SIGKILLs it.
import { createMemoryBlobStore } from '../savesphere/blob-store.js';
import { openReplicaDatabase } from '../savesphere/replica-db.js';
import { createSaveSphereReplica } from '../savesphere/replica.js';

const opened = openReplicaDatabase(process.argv[2]);
if (opened.status !== 'ready') {
  console.error(`not ready: ${opened.message}`);
  process.exit(2);
}
const replica = createSaveSphereReplica({ db: opened.db, blobs: createMemoryBlobStore() });

for (let i = 0; ; i++) {
  const item = replica.createItem({ type: 'note', title: `Crash ${i}` });
  replica.appendLocalUpdate(item.id, Uint8Array.from([i % 251, 1, 2, 3]));
  if (i % 5 === 4) replica.trashItem(item.id);
  process.stdout.write(`commit ${item.id} ${i % 5 === 4 ? 'trashed' : 'live'}\n`);
}
