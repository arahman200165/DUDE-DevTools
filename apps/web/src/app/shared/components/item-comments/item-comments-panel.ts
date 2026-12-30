import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereComment, SaveSphereCommentThread } from '@dude-devtools/contracts/hub/savesphere-comments.schema';
import type { CommentTextSelection, ItemCommentsState } from './item-comments.state';

const BODY_MAX = 10_000;
const PREVIEW_MAX = 80;

/**
 * An item's comment threads (32-SS6, Milestone 1074, PD-276): the thread on the item and the anchored ones, replies, resolve and reopen, editing one's own comment, and deleting (one's own, or any as the
 * owner) behind a confirmation. Used by the guest item page and the owner's item page; it reads and writes only through its `ItemCommentsState`.
 */
@Component({
  selector: 'app-item-comments',
  imports: [RouterLink],
  template: `
    <section aria-labelledby="item-comments-heading" class="rounded-sm border border-border bg-panel p-3 text-sm">
      <h2 id="item-comments-heading" tabindex="-1" class="text-sm font-semibold text-text">Comments</h2>
      <p role="status" class="sr-only">{{ state().announcement() }}</p>
      @if (state().error(); as message) {
        <div role="alert" class="mt-2 flex flex-wrap items-center gap-2">
          <p class="text-error">{{ message }}</p>
          <button type="button" class="dude-chip dude-chip-off" (click)="state().refresh()">Reload comments</button>
        </div>
      }

      @if (state().threads() === null) {
        @if (!state().error()) {
          <p class="mt-2 text-text-muted">Loading comments…</p>
        }
      } @else {
        @if (shown().length === 0) {
          <p class="mt-2 text-text-muted">{{ resolvedCount() > 0 ? 'No open comments.' : 'No comments yet.' }}</p>
        }
        <ul class="mt-2 flex flex-col gap-3">
          @for (thread of shown(); track thread.id) {
            <li tabindex="-1" class="rounded-sm border p-2" [class]="state().active() === thread.id ? 'border-accent' : 'border-border'" [attr.data-thread]="thread.id" [attr.aria-label]="describe(thread)">
              <p class="text-xs text-text-muted">{{ anchorLabel(thread) }}</p>
              @if (thread.quote) {
                <blockquote class="mt-1 max-h-24 overflow-y-auto border-l-2 border-border pl-2 text-xs whitespace-pre-wrap break-words text-text">{{ thread.quote }}</blockquote>
              }
              @if (thread.orphaned) {
                <p class="mt-1 text-xs text-text">{{ thread.anchor.kind === 'text' ? 'The text this was about is no longer in the note.' : 'What this was about is no longer in the item.' }}</p>
              } @else if (state().located().has(thread.id)) {
                <button type="button" class="mt-1 dude-chip dude-chip-off" (click)="state().show(thread.id)">{{ goLabel(thread) }}</button>
              } @else if (links().get(thread.id); as link) {
                <a class="mt-1 inline-block dude-chip dude-chip-off" [routerLink]="link" [queryParams]="{ comment: thread.id }">{{ goLabel(thread) }}</a>
              }
              @if (thread.resolved; as resolved) {
                <p class="mt-1 text-xs text-text-muted">Resolved by {{ resolved.by.name }}</p>
              }

              <ul class="mt-2 flex flex-col gap-2">
                @for (comment of thread.comments; track comment.id) {
                  <li class="border-t border-border pt-2">
                    <p class="text-xs text-text-muted">
                      <span class="font-semibold text-text">{{ comment.author.name }}</span>@if (comment.author.kind === 'owner') { (owner)} · <time [attr.datetime]="comment.createdAt">{{ when(comment.createdAt) }}</time>@if (comment.editedAt) { · edited}
                    </p>
                    @if (editing() === comment.id) {
                      <label class="sr-only" [attr.for]="'comment-edit-' + comment.id">Edit your comment</label>
                      <textarea [id]="'comment-edit-' + comment.id" rows="3" [attr.maxlength]="max" class="dude-input mt-1 w-full" [value]="editDraft()" (input)="editDraft.set(value($event))" (keydown)="onKey($event, saveEdit, comment)"></textarea>
                      <div class="mt-1 flex gap-1">
                        <button type="button" class="dude-chip dude-chip-on" [disabled]="state().busy() || editDraft().trim() === ''" (click)="saveEdit(comment)">Save</button>
                        <button type="button" class="dude-chip dude-chip-off" (click)="editing.set(null)">Cancel</button>
                      </div>
                    } @else {
                      <p class="mt-0.5 whitespace-pre-wrap break-words text-text">{{ comment.body }}</p>
                      @if (confirming() === comment.id) {
                        <div role="group" aria-label="Confirm delete" class="mt-1 flex flex-wrap items-center gap-2">
                          <p class="text-xs text-text">Delete this comment by {{ comment.author.name }}? This cannot be undone.</p>
                          <button type="button" class="dude-chip dude-chip-on" [disabled]="state().busy()" (click)="confirmDelete(thread, comment)">Delete comment</button>
                          <button type="button" class="dude-chip dude-chip-off" data-cancel-delete (click)="confirming.set(null)">Cancel</button>
                        </div>
                      } @else if ((comment.mine && canComment()) || ownerMode()) {
                        <div class="mt-1 flex gap-1">
                          @if (comment.mine && canComment()) {
                            <button type="button" class="dude-chip dude-chip-off" [attr.aria-label]="'Edit comment by ' + comment.author.name" (click)="startEdit(comment)">Edit</button>
                          }
                          <button type="button" class="dude-chip dude-chip-off" [attr.aria-label]="'Delete comment by ' + comment.author.name" (click)="askDelete(comment)">Delete</button>
                        </div>
                      }
                    }
                  </li>
                }
              </ul>

              @if (canComment()) {
                <label class="sr-only" [attr.for]="'comment-reply-' + thread.id">Reply</label>
                <textarea [id]="'comment-reply-' + thread.id" rows="1" [attr.maxlength]="max" placeholder="Reply…" class="dude-input mt-2 w-full" [value]="replies()[thread.id] ?? ''" (input)="setReply(thread.id, value($event))" (keydown)="onKey($event, sendReply, thread)"></textarea>
                <div class="mt-1 flex gap-1">
                  <button type="button" class="dude-chip dude-chip-on" [disabled]="state().busy() || !(replies()[thread.id] ?? '').trim()" (click)="sendReply(thread)">Reply</button>
                  <button type="button" class="dude-chip dude-chip-off" [disabled]="state().busy()" (click)="state().setResolved(thread.id, thread.resolved === null)">{{ thread.resolved ? 'Reopen' : 'Resolve' }}</button>
                </div>
              }
            </li>
          }
        </ul>
        @if (resolvedCount() > 0) {
          <button type="button" class="mt-2 dude-chip dude-chip-off" [attr.aria-expanded]="showResolved()" (click)="showResolved.set(!showResolved())">Resolved ({{ resolvedCount() }})</button>
        }

        @if (canComment()) {
          <div class="mt-3 border-t border-border pt-2">
            @if (state().target(); as chosen) {
              <p class="text-xs text-text">Commenting on {{ chosen.about }}@if (chosen.detail) {: “{{ chosen.detail }}”}</p>
              <button type="button" class="mt-1 dude-chip dude-chip-off" (click)="state().target.set(null)">Comment on the whole item instead</button>
            } @else if (state().selection(); as selected) {
              <button type="button" class="dude-chip dude-chip-off" (mousedown)="$event.preventDefault()" (click)="useSelection(selected)">Comment on selected text “{{ preview(selected) }}”</button>
            }
            @if (state().drawings() > 0) {
              <button type="button" class="ml-1 dude-chip" [class]="state().marking() ? 'dude-chip-on' : 'dude-chip-off'" [attr.aria-pressed]="state().marking()" (click)="state().marking.set(!state().marking())">Comment on a drawing area</button>
            }
            <label class="mt-2 block text-xs text-text-muted" for="item-comments-new">Comment on {{ state().target()?.about ?? 'this item' }}</label>
            <textarea id="item-comments-new" rows="3" [attr.maxlength]="max" class="dude-input mt-1 w-full" [value]="draft()" (input)="draft.set(value($event))" (keydown)="onKey($event, send, null)"></textarea>
            <button type="button" class="mt-1 dude-chip dude-chip-on" [disabled]="state().busy() || draft().trim() === ''" (click)="send()">Add comment</button>
          </div>
        }
      }
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ItemCommentsPanel {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly state = input.required<ItemCommentsState>();
  /** May start, answer, resolve and change their own. */
  readonly canComment = input(false);
  /** The owner may delete anyone's comment. */
  readonly ownerMode = input(false);
  /** The item's own page, when its PDF and canvas pages are reached from here; null elsewhere. */
  readonly itemLink = input<readonly string[] | null>(null);

  protected readonly max = BODY_MAX;
  protected readonly draft = signal('');
  protected readonly replies = signal<Record<string, string>>({});
  protected readonly editing = signal<string | null>(null);
  protected readonly editDraft = signal('');
  protected readonly confirming = signal<string | null>(null);
  protected readonly showResolved = signal(false);
  protected readonly resolvedCount = computed(() => (this.state().threads() ?? []).filter((thread) => thread.resolved !== null).length);
  protected readonly shown = computed(() => (this.state().threads() ?? []).filter((thread) => this.showResolved() || thread.resolved === null));

  /** The page that draws a thread's anchor, when it is not this one. */
  protected readonly links = computed(() => {
    const base = this.itemLink();
    const links = new Map<string, string[]>();
    if (base === null) return links;
    for (const thread of this.state().threads() ?? []) {
      if (thread.orphaned) continue;
      if (thread.anchor.kind === 'pdf') links.set(thread.id, [...base, 'pdf', thread.anchor.attachmentId]);
      else if (thread.anchor.kind === 'canvas') links.set(thread.id, [...base, 'canvas']);
    }
    return links;
  });

  constructor() {
    // Another item's state: nothing typed for the last one carries over.
    effect(() => {
      this.state();
      untracked(() => {
        this.draft.set('');
        this.replies.set({});
        this.editing.set(null);
        this.confirming.set(null);
        this.showResolved.set(false);
      });
    });
    // A target chosen on a surface: on to the box.
    effect(() => {
      if (this.state().proposed() === null) return;
      untracked(() => this.afterRender(() => this.find('#item-comments-new')?.focus()));
    });
    // A highlight clicked in the text brings its thread into view, with the focus.
    effect(() => {
      const request = this.state().activated();
      if (request === null) return;
      untracked(() => {
        if (this.state().threads()?.find((thread) => thread.id === request.threadId)?.resolved) this.showResolved.set(true);
        this.afterRender(() => {
          const found = this.find(`[data-thread="${CSS.escape(request.threadId)}"]`);
          found?.scrollIntoView?.({ block: 'nearest' });
          found?.focus();
        });
      });
    });
  }

  protected anchorLabel(thread: SaveSphereCommentThread): string {
    switch (thread.anchor.kind) {
      case 'text': return 'On text in the note';
      case 'pdf': return `On page ${thread.anchor.page + 1} of a PDF`;
      case 'ink': return 'On an ink drawing';
      case 'canvas': return 'On the canvas';
      default: return 'On this item';
    }
  }

  protected goLabel(thread: SaveSphereCommentThread): string {
    return { item: 'Go to item', text: 'Go to text', pdf: 'Go to page', ink: 'Go to drawing', canvas: 'Go to canvas' }[thread.anchor.kind];
  }

  protected describe(thread: SaveSphereCommentThread): string {
    return `Thread ${this.anchorLabel(thread).toLowerCase()}, started by ${thread.comments[0]?.author.name ?? 'someone'}`;
  }

  protected preview(selection: CommentTextSelection): string {
    return selection.text.length > PREVIEW_MAX ? `${selection.text.slice(0, PREVIEW_MAX)}…` : selection.text;
  }

  protected when(iso: string): string {
    return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  protected value(event: Event): string {
    return (event.target as HTMLTextAreaElement).value;
  }

  /** Ctrl or Cmd with Enter sends what is in the box. */
  protected onKey<T>(event: KeyboardEvent, action: (arg: T) => unknown, arg: T): void {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    void action(arg);
  }

  protected useSelection(selection: CommentTextSelection): void {
    this.state().propose({ anchor: { kind: 'text', from: selection.from, to: selection.to }, about: 'the selected text', detail: this.preview(selection) });
  }

  protected setReply(threadId: string, text: string): void {
    this.replies.update((all) => ({ ...all, [threadId]: text }));
  }

  protected readonly send = async (): Promise<void> => {
    const body = this.draft();
    if (body.trim() === '') return;
    const state = this.state();
    if (await state.create(state.target()?.anchor ?? { kind: 'item' }, body)) {
      this.draft.set('');
      state.target.set(null);
    }
  };

  protected readonly sendReply = async (thread: SaveSphereCommentThread): Promise<void> => {
    const body = this.replies()[thread.id] ?? '';
    if (body.trim() !== '' && (await this.state().reply(thread.id, body))) this.setReply(thread.id, '');
  };

  protected startEdit(comment: SaveSphereComment): void {
    this.confirming.set(null);
    this.editDraft.set(comment.body);
    this.editing.set(comment.id);
    this.afterRender(() => this.find(`#comment-edit-${CSS.escape(comment.id)}`)?.focus());
  }

  protected readonly saveEdit = async (comment: SaveSphereComment): Promise<void> => {
    if (this.editDraft().trim() !== '' && (await this.state().edit(comment.id, this.editDraft()))) this.editing.set(null);
  };

  protected askDelete(comment: SaveSphereComment): void {
    this.editing.set(null);
    this.confirming.set(comment.id);
    this.afterRender(() => this.find('[data-cancel-delete]')?.focus());
  }

  protected async confirmDelete(thread: SaveSphereCommentThread, comment: SaveSphereComment): Promise<void> {
    if (this.confirming() !== comment.id) return;
    if (!(await this.state().remove(thread.id, comment.id))) return;
    this.confirming.set(null);
    this.afterRender(() => this.find('#item-comments-heading')?.focus());
  }

  private find(selector: string): HTMLElement | null {
    return this.element.nativeElement.querySelector<HTMLElement>(selector);
  }

  private afterRender(work: () => void): void {
    afterNextRender(work, { injector: this.injector });
  }
}
