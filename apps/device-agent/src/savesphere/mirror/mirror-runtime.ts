import { MIRROR_METHODS } from '@dude-devtools/contracts';
import type { MirrorAgentMethod, MirrorAgentMethodMap } from '@dude-devtools/contracts';
import type { Db } from '@dude-devtools/sqlite-store';
import { attentionMirrorEntries, forgetMirror, getMirrorCursor, lookupMirrorEntries, lookupMirrorPath, lookupMirrorPaths, mirrorCounts, pageMirrorEntries, recordMirrorEntries, removedMirrorEntries, setMirrorCursor } from '../../store/repos/mirror-journal.repo.js';
import { pageRemovedItems, removedItemsAmong } from './removed-items.js';

/**
 * The Markdown mirror's journal service (32-SS3, Milestone 919 part B, PD-195). Desktop main owns the folder grant, the engine and every file write; the Agent only keeps the durable
 * journal (`mirror_journal`, `mirror_cursor`). Methods are main-only and parsed with the shared `MIRROR_METHODS` grammar. No file text is ever stored or returned.
 */

export class MirrorRuntimeError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'MirrorRuntimeError'; }
}

export interface MirrorRuntimeDeps {
  db: Db;
  /** This device's id; null before the store has an identity. */
  deviceId: () => string | null;
  now?: () => number;
  /** Runs a read over the open replica; null while there is none (then nothing is known to be removed). */
  readReplica?: <T>(fn: (db: Db) => T) => T | null;
}

export interface MirrorRuntime {
  call<M extends MirrorAgentMethod>(method: M, params: unknown): Promise<MirrorAgentMethodMap[M]['result']>;
}

export function createMirrorRuntime(deps: MirrorRuntimeDeps): MirrorRuntime {
  const { db } = deps;
  const now = deps.now ?? ((): number => Date.now());

  function device(): string {
    const id = deps.deviceId();
    if (id === null || id === '') throw new MirrorRuntimeError('no-device', 'This device has no identity yet.');
    return id;
  }

  async function call(method: MirrorAgentMethod, params: unknown): Promise<unknown> {
    const definition = (MIRROR_METHODS as Record<string, { parse: (value: unknown) => { ok: true; params: unknown } | { ok: false; message: string } } | undefined>)[method];
    if (definition === undefined || !Object.prototype.hasOwnProperty.call(MIRROR_METHODS, method)) throw new MirrorRuntimeError('unknown-method', 'Unknown method.');
    const parsed = definition.parse(params);
    if (!parsed.ok) throw new MirrorRuntimeError('invalid-params', parsed.message);
    switch (method) {
      case 'mirror.journal.lookup': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.journal.lookup']['params'];
        return lookupMirrorEntries(db, device(), p.grantId, p.itemIds, p.withBase === true);
      }
      case 'mirror.journal.lookupPaths': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.journal.lookupPaths']['params'];
        return lookupMirrorPaths(db, device(), p.grantId, p.paths);
      }
      case 'mirror.journal.attention': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.journal.attention']['params'];
        return attentionMirrorEntries(db, device(), p.grantId, p.limit);
      }
      case 'mirror.journal.lookupPath': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.journal.lookupPath']['params'];
        return lookupMirrorPath(db, device(), p.grantId, p.path);
      }
      case 'mirror.journal.page': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.journal.page']['params'];
        return pageMirrorEntries(db, device(), p.grantId, p.after, p.limit);
      }
      case 'mirror.journal.record': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.journal.record']['params'];
        return { recorded: recordMirrorEntries(db, device(), p.grantId, p.entries) };
      }
      case 'mirror.journal.forget': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.journal.forget']['params'];
        return { removed: forgetMirror(db, device(), p.grantId, p.itemId) };
      }
      case 'mirror.journal.counts': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.journal.counts']['params'];
        return mirrorCounts(db, device(), p.grantId);
      }
      case 'mirror.journal.removed': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.journal.removed']['params'];
        const ids = deps.readReplica?.((replica) => pageRemovedItems(replica, p.after, p.limit)) ?? [];
        const entries = removedMirrorEntries(db, device(), p.grantId, ids, (others) => deps.readReplica?.((replica) => removedItemsAmong(replica, others)) ?? new Set<string>());
        return { entries, next: ids.length === p.limit ? ids[ids.length - 1] : null };
      }
      case 'mirror.items.removed': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.items.removed']['params'];
        device(); // like every mirror method: a device without an identity answers no-device
        return { itemIds: [...(deps.readReplica?.((replica) => removedItemsAmong(replica, p.itemIds)) ?? [])] };
      }
      case 'mirror.cursor.get': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.cursor.get']['params'];
        return getMirrorCursor(db, device(), p.grantId);
      }
      case 'mirror.cursor.set': {
        const p = parsed.params as MirrorAgentMethodMap['mirror.cursor.set']['params'];
        setMirrorCursor(db, device(), p.grantId, p.cursor, p.done, now());
        return { ok: true as const };
      }
      default: throw new MirrorRuntimeError('unknown-method', 'Unknown method.');
    }
  }

  return { call: call as MirrorRuntime['call'] };
}
