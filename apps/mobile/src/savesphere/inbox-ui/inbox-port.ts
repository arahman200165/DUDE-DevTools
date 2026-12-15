import type { MobileReplica } from '../replica';
import type { CollectionRow } from '../query';
import type { InboxCountRow, InboxListQuery, InboxPageRow } from '../inbox-reads';
import type { InboxTriageOutcomeRow, InboxTriageRequest } from '../inbox-triage';
import { ReplicaError } from '../types';
import { StructureUiError, STRUCTURE_UNAVAILABLE, mapStructureError } from '../structure-ui/errors';
import type { TrashedSnapshot } from './inbox-model';

/**
 * The inbox port of the Android screen (32-SS5, Milestone 1022; PD-261): the ONE seam the inbox screen and the SaveSphere home badge read and write through, the Android twin of the web's desktop inbox adapter over
 * `window.dude.savesphere`. An async surface over `runtime.replica` (`inboxReads`, `inboxTriage` and the collection and tag reads) that turns every refusal into the shared typed `StructureUiError` with a FIXED sentence (no
 * replica or user text). Nothing here reaches the network or the Hub: a triage is written to this phone and queued, the existing foreground sync carries it (PD-096: no background sync). A screen with no runtime gets the
 * `unavailable` port, which rejects everything the same way.
 */

export type ReplicaForInbox = Pick<MobileReplica, 'inboxReads' | 'inboxTriage' | 'listCollections' | 'listTags' | 'restoreItem' | 'editItem'>;

export interface NotebookOption { readonly id: string; readonly name: string; readonly depth: number }

export interface InboxPort {
  readonly available: boolean;
  list(query: InboxListQuery): Promise<InboxPageRow>;
  count(): Promise<InboxCountRow>;
  /** The live notebooks and collections an item can be filed into (a smart collection is its saved search and takes no member), in tree order. */
  notebooks(): Promise<readonly NotebookOption[]>;
  tags(): Promise<readonly string[]>;
  triage(itemIds: readonly string[], request: InboxTriageRequest): Promise<InboxTriageOutcomeRow>;
  /** Puts trashed items back: restores each from the trash, then re-enters the inbox at its original time and reason (and snooze). */
  undoTrash(items: readonly TrashedSnapshot[]): Promise<void>;
}

/** The refusals the inbox can hit, in the words of the inbox (the structure screens' sentences name tasks and reminders). */
const REASONS: Readonly<Record<string, { kind: StructureUiError['kind']; message: string }>> = {
  'not-found': { kind: 'not-found', message: 'That item, notebook or collection is not on this phone any more.' },
  'unknown-item': { kind: 'not-found', message: 'That item is not on this phone any more.' },
  invalid: { kind: 'rejected', message: 'That is not valid. Check the tag names or the snooze time (it must be in the future and within a year).' },
  limit: { kind: 'rejected', message: 'That is over a limit: an item holds at most 50 tags and belongs to at most 50 notebooks and collections.' },
  'hub-only': { kind: 'rejected', message: 'That one needs the Hub.' },
};

function mapInboxError(error: unknown): StructureUiError {
  if (error instanceof ReplicaError) {
    const known = REASONS[error.code];
    if (known !== undefined) return new StructureUiError(known.kind, known.message, error.code);
  }
  return mapStructureError(error);
}

async function run<T>(call: () => Promise<T>): Promise<T> {
  try { return await call(); } catch (error) { throw mapInboxError(error); }
}

/** Collections in tree order (siblings in their given order) with their depth, so a chooser can indent; an orphan is shown at the top level. */
export function notebookOptions(collections: readonly CollectionRow[]): readonly NotebookOption[] {
  const live = collections.filter(collection => collection.trashedAt === null && !collection.smart);
  const ids = new Set(live.map(collection => collection.id));
  const children = new Map<string | null, CollectionRow[]>();
  for (const collection of live) {
    const parent = collection.parentId !== null && ids.has(collection.parentId) ? collection.parentId : null;
    (children.get(parent) ?? children.set(parent, []).get(parent)!).push(collection);
  }
  const out: NotebookOption[] = [];
  const visit = (parent: string | null, depth: number, path: ReadonlySet<string>): void => {
    for (const collection of children.get(parent) ?? []) {
      if (path.has(collection.id)) continue;
      out.push({ id: collection.id, name: collection.name, depth });
      visit(collection.id, depth + 1, new Set([...path, collection.id]));
    }
  };
  visit(null, 0, new Set());
  return out;
}

export function createInboxPort(replica: ReplicaForInbox): InboxPort {
  return {
    available: true,
    list: query => run(() => replica.inboxReads.list(query)),
    count: () => run(() => replica.inboxReads.count()),
    notebooks: () => run(async () => notebookOptions(await replica.listCollections())),
    tags: () => run(async () => (await replica.listTags()).map(tag => tag.name)),
    triage: (itemIds, request) => run(() => replica.inboxTriage.triage(itemIds, request)),
    undoTrash: items => run(async () => {
      for (const item of items) {
        await replica.restoreItem(item.id);
        if (item.inboxAt !== null && item.inboxReason !== null) {
          await replica.editItem(item.id, { inboxAt: item.inboxAt, inboxReason: item.inboxReason, ...(item.snoozedUntil === null ? {} : { snoozedUntil: item.snoozedUntil }) });
        }
      }
    }),
  };
}

/** The port of a screen with no SaveSphere runtime: every call rejects `unavailable`. */
export function unavailableInboxPort(): InboxPort {
  const reject = (): Promise<never> => Promise.reject(new StructureUiError('unavailable', STRUCTURE_UNAVAILABLE));
  return { available: false, list: reject, count: reject, notebooks: reject, tags: reject, triage: reject, undoTrash: reject };
}
