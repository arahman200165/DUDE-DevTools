import { computed, signal } from '@angular/core';
import type { SaveSphereCommentAnchorInput, SaveSphereCommentThread } from '@dude-devtools/contracts/hub/savesphere-comments.schema';

/**
 * One item's comments (32-SS6, Milestone 1074, PD-276), shared by the panel and the note body. It holds no store and knows no transport: the guest app and the owner app each give it a gateway, so it stays
 * free of both. Nothing is kept beyond the page.
 */
export interface CommentsGateway {
  list(itemId: string): Promise<readonly SaveSphereCommentThread[]>;
  create(itemId: string, anchor: SaveSphereCommentAnchorInput, body: string): Promise<SaveSphereCommentThread>;
  reply(itemId: string, threadId: string, body: string): Promise<SaveSphereCommentThread>;
  setResolved(itemId: string, threadId: string, resolved: boolean): Promise<SaveSphereCommentThread>;
  edit(itemId: string, commentId: string, body: string): Promise<SaveSphereCommentThread>;
  /** The thread as it now is, or null when its last comment went and the thread with it. */
  remove(itemId: string, commentId: string): Promise<SaveSphereCommentThread | null>;
}

/** Note text the reader has selected, as `attachCommentHighlights` reports it. */
export interface CommentTextSelection {
  readonly from: string;
  readonly to: string;
  readonly text: string;
}

export class ItemCommentsState {
  /** Null until the first read answers. */
  readonly threads = signal<readonly SaveSphereCommentThread[] | null>(null);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  /** Said politely to a screen reader. */
  readonly announcement = signal('');

  /** The note side: what to highlight, and what the body says back. */
  readonly highlights = computed(() => (this.threads() ?? []).flatMap((thread) =>
    thread.anchor.kind === 'text' && !thread.orphaned ? [{ id: thread.id, from: thread.anchor.from, to: thread.anchor.to, resolved: thread.resolved !== null }] : []));
  readonly located = signal<ReadonlySet<string>>(new Set());
  readonly selection = signal<CommentTextSelection | null>(null);
  readonly active = signal<string | null>(null);
  /** The panel asks the body to show a thread's text. */
  readonly reveal = signal<{ readonly threadId: string } | null>(null);
  /** The body says a highlight was clicked. */
  readonly activated = signal<{ readonly threadId: string } | null>(null);

  private generation = 0;

  constructor(
    readonly itemId: string,
    private readonly gateway: CommentsGateway,
    /** The sentence to show for a failed call, or null when the failure changed the whole page. */
    private readonly failed: (error: unknown) => string | null,
  ) {}

  /** Reads the threads again. A later read or change wins over one that answers late. */
  async refresh(): Promise<void> {
    const generation = ++this.generation;
    try {
      const threads = await this.gateway.list(this.itemId);
      if (generation !== this.generation) return;
      const before = this.threads();
      this.threads.set(threads);
      this.error.set(null);
      const count = (list: readonly SaveSphereCommentThread[]): number => list.reduce((sum, thread) => sum + thread.comments.length, 0);
      if (before !== null && count(threads) > count(before)) this.announcement.set('New comment.');
    } catch (error) {
      if (generation === this.generation) this.error.set(this.failed(error));
    }
  }

  activate(threadId: string): void {
    this.active.set(threadId);
    this.activated.set({ threadId });
  }

  show(threadId: string): void {
    this.active.set(threadId);
    this.reveal.set({ threadId });
  }

  create(anchor: SaveSphereCommentAnchorInput, body: string): Promise<boolean> {
    return this.change(() => this.gateway.create(this.itemId, anchor, body), 'Comment added.');
  }

  reply(threadId: string, body: string): Promise<boolean> {
    return this.change(() => this.gateway.reply(this.itemId, threadId, body), 'Reply added.');
  }

  setResolved(threadId: string, resolved: boolean): Promise<boolean> {
    return this.change(() => this.gateway.setResolved(this.itemId, threadId, resolved), resolved ? 'Thread resolved.' : 'Thread reopened.');
  }

  edit(commentId: string, body: string): Promise<boolean> {
    return this.change(() => this.gateway.edit(this.itemId, commentId, body), 'Comment saved.');
  }

  remove(threadId: string, commentId: string): Promise<boolean> {
    return this.change(() => this.gateway.remove(this.itemId, commentId), 'Comment deleted.', threadId);
  }

  /** Runs one change and draws the thread the Hub answers with. False (the draft is kept) when it failed or another change is running. */
  private async change(call: () => Promise<SaveSphereCommentThread | null>, done: string, threadId?: string): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    this.error.set(null);
    try {
      const thread = await call();
      this.generation++;
      this.threads.update((list) => {
        const current = list ?? [];
        if (thread === null) return current.filter((entry) => entry.id !== threadId);
        return current.some((entry) => entry.id === thread.id) ? current.map((entry) => (entry.id === thread.id ? thread : entry)) : [...current, thread];
      });
      this.announcement.set(done);
      // Anything that changed meanwhile.
      void this.refresh();
      return true;
    } catch (error) {
      this.error.set(this.failed(error));
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}
