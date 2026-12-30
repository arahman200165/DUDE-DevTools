import { SAVESPHERE_COMMENT_LIMITS } from '@dude-devtools/contracts/hub';
import { canvasRoute, isElementId, itemRoute } from '../item-route';
import { ReplicaError, type ReplicaCommentThread, type ReplicaItemType } from '../types';

/**
 * The pure view model of comments on Android (32-SS6, Milestone 1083; PD-276). Threads come from the replica, so they are read and written offline. Native code never runs Yjs, so a text anchor is located by its
 * quote in the item's derived passages; a jump that cannot be made is simply not offered.
 */

export const COMMENT_BODY_MAX = SAVESPHERE_COMMENT_LIMITS.bodyMax;

export interface Passage { readonly blockId: string; readonly text: string }

export interface AnchorView {
  /** Where the thread is, in words; null for a thread on the whole item. */
  readonly label: string | null;
  readonly jump: { readonly label: string; readonly kind: 'block'; readonly blockId: string } | { readonly label: string; readonly kind: 'route'; readonly route: string } | null;
}

export function pdfRoute(itemId: string, attachmentId: string, page: number): string {
  return `/savesphere/pdf?item=${encodeURIComponent(itemId)}&attachment=${encodeURIComponent(attachmentId)}&page=${page}`;
}

export function anchorView(thread: ReplicaCommentThread, item: { readonly id: string; readonly type: ReplicaItemType }, passages: readonly Passage[], viewablePdfs: ReadonlySet<string>): AnchorView {
  const { anchor } = thread;
  const orphaned = thread.orphaned ? ' (the commented part is gone)' : '';
  if (anchor.kind === 'item') return { label: null, jump: null };
  if (anchor.kind === 'pdf') {
    const open = !thread.orphaned && viewablePdfs.has(anchor.attachmentId);
    return { label: `On page ${anchor.page + 1} of a PDF${orphaned}`, jump: open ? { kind: 'route', label: `Go to page ${anchor.page + 1}`, route: pdfRoute(item.id, anchor.attachmentId, anchor.page) } : null };
  }
  if (anchor.kind === 'text') {
    const needle = thread.quote.split('\n')[0]!.trim();
    const found = thread.orphaned || needle === '' ? undefined : passages.find((p) => p.text.includes(needle));
    return { label: `On a passage${orphaned}`, jump: found === undefined || item.type === 'canvas' ? null : { kind: 'block', label: 'Go to the passage', blockId: found.blockId } };
  }
  if (anchor.kind === 'ink') return { label: `On a drawing${orphaned}`, jump: thread.orphaned || item.type === 'canvas' ? null : { kind: 'block', label: 'Go to the drawing', blockId: anchor.blockId } };
  const element = 'elementId' in anchor && isElementId(anchor.elementId) ? anchor.elementId : null;
  const jump: AnchorView['jump'] = thread.orphaned || item.type !== 'canvas' ? null
    : { kind: 'route', label: element === null ? 'Open the canvas' : 'Go to the element', route: element === null ? canvasRoute(item.id) : itemRoute('canvas', item.id, element) };
  return { label: `${element === null ? 'At a point on the canvas' : 'On a canvas element'}${orphaned}`, jump };
}

/** Open threads first, then resolved ones; each in the order they were made (the replica's order). */
export const splitThreads = (threads: readonly ReplicaCommentThread[]): { readonly open: readonly ReplicaCommentThread[]; readonly resolved: readonly ReplicaCommentThread[] } =>
  ({ open: threads.filter((t) => t.resolved === null), resolved: threads.filter((t) => t.resolved !== null) });

export const canPost = (body: string): boolean => body.trim() !== '' && body.length <= COMMENT_BODY_MAX;

export function authorLine(comment: ReplicaCommentThread['comments'][number]): string {
  const who = comment.mine ? 'You' : comment.author.kind === 'guest' ? `${comment.author.name} (guest)` : comment.author.name;
  const when = new Date(comment.createdAt).toLocaleString();
  return [who, when, ...(comment.editedAt === null ? [] : ['edited']), ...(comment.pending ? ['waiting to sync'] : [])].join(' · ');
}

/** A replica refusal is already a fixed sentence about this device; anything else is not repeated. */
export const commentError = (error: unknown): string => (error instanceof ReplicaError ? error.message : 'The comment could not be saved on this phone. Try again.');
