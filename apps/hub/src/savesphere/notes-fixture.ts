import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hubPaths } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { createNotesServices } from './index.js';
import type { SaveSphereActor } from './index.js';

export const OWNER: SaveSphereActor = { kind: 'owner', id: 'owner-1' };
export const DEVICE_A = { kind: 'device', id: 'device-a' } satisfies SaveSphereActor;
export const DEVICE_B = { kind: 'device', id: 'device-b' } satisfies SaveSphereActor;

/** Spec fixture: a real `savesphere.db`, the notes-core services and a controllable clock. Each tick of the clock is one second. */
export function openNotesFixture(start = '2026-10-31T00:00:00.000Z') {
  const paths = hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-notes-')));
  const opened = openSaveSphereDb(paths);
  if (opened.status !== 'ready') throw new Error('expected ready');
  let clock = Date.parse(start);
  const services = createNotesServices({ db: opened.store.db, now: () => clock });
  return {
    db: opened.store.db,
    ...services,
    close: () => opened.store.close(),
    now: () => clock,
    advance: (ms = 1000) => { clock += ms; },
    /** The audit rows appended so far, oldest first. */
    outbox: () => opened.store.db.prepare('SELECT event, actor_kind, actor_id, payload_json FROM audit_outbox ORDER BY id').all() as unknown as { event: string; actor_kind: string; actor_id: string | null; payload_json: string }[],
  };
}
