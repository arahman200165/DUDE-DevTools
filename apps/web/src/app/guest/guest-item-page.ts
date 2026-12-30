import { ChangeDetectionStrategy, Component, ElementRef, booleanAttribute, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { HubApiError } from '@dude-devtools/api-client/errors';
import type { SaveSphereGuestItemDetail } from '@dude-devtools/contracts/hub/savesphere-guest-view.schema';
import { guestUrls } from './guest-api';
import { GuestItemActions } from './edit/guest-item-actions';
import { GuestNoteEditor } from './edit/guest-note-editor';
import { GuestProperties } from './edit/guest-properties';
import { GUEST_CONTENT, type GuestFile } from './guest-content';
import { ITEM_TYPE_LABELS, dayLabel, fromBase64, valueLabel } from './guest-labels';
import { GuestFiles } from './readers/guest-files';
import { GuestHistory } from './readers/guest-history';
import { GuestNoteView } from './readers/guest-note-view';
import { GuestPresence } from './guest-presence';
import { guestItemComments, GuestComments } from './guest-comments';
import { ItemCommentsPanel } from '../shared/components/item-comments/item-comments-panel';
import type { ItemCommentsState } from '../shared/components/item-comments/item-comments.state';

/** The item types whose body is a note (a file has none; a canvas has its own reader). */
const BODY_TYPES: readonly string[] = ['note', 'bookmark', 'task', 'person', 'event'];
/** Types with saved versions the Hub lists (a bookmark, file and canvas have none). */
const HISTORY_TYPES: readonly string[] = ['note', 'task', 'person', 'event'];
/** The most linked titles asked for one by one (a saved version may name items the live links no longer do). */
const TITLE_LOOKUPS = 20;

/** One shared item (32-SS6, Milestone 1064, PD-278): its details, links, files and, by type, its reader, or its editor and controls where the guest may change it (1071). Each is its own lazy chunk. */
@Component({
  selector: 'guest-item-page',
  imports: [RouterLink, GuestFiles, GuestHistory, GuestItemActions, GuestNoteEditor, GuestNoteView, GuestPresence, GuestProperties, ItemCommentsPanel],
  templateUrl: './guest-item-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestItemPage {
  protected readonly content = inject(GUEST_CONTENT);
  private readonly router = inject(Router);
  private readonly commentsGateway = inject(GuestComments);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private generation = 0;

  readonly itemId = input.required<string>();
  /** The share the guest came from, for the way back. */
  readonly share = input<string | undefined>(undefined);
  /** A block to show (a search result or a link to a block). */
  readonly block = input<string | undefined>(undefined);
  /** Drawn inside another page (a public link to one item), which has the way back itself. */
  readonly embedded = input(false, { transform: booleanAttribute });

  protected readonly item = signal<SaveSphereGuestItemDetail | null>(null);
  protected readonly body = signal<Uint8Array | null>(null);
  protected readonly bodyError = signal<string | null>(null);
  protected readonly files = signal<readonly GuestFile[]>([]);
  protected readonly filesError = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly historyOpen = signal(false);
  protected readonly propertiesOpen = signal(false);
  /** The item's comments; null on a public link's page, which never shows them. */
  protected readonly comments = signal<ItemCommentsState | null>(null);
  protected readonly itemBase = computed(() => {
    const item = this.item();
    return item === null ? null : this.content.itemLink(item.id);
  });
  protected readonly canComment = computed(() => this.item()?.capabilities.includes('comment') === true);
  /** Why the page was read again under the guest's hands. */
  protected readonly notice = signal<string | null>(null);
  protected readonly typeLabels = ITEM_TYPE_LABELS;
  protected readonly dayLabel = dayLabel;
  protected readonly valueLabel = valueLabel;
  protected readonly urls = guestUrls;

  protected readonly images = computed<ReadonlyMap<string, string>>(() => new Map(this.files().flatMap((file) => (file.sha256 === undefined ? [] : [[file.sha256, file.id] as const]))));
  protected readonly hasBody = computed(() => BODY_TYPES.includes(this.item()?.type ?? ''));
  /** A signed-in guest with a change to make here; a public link's page never has one. */
  protected readonly canChange = computed(() => !this.content.isPublic && (this.item()?.capabilities.some((c) => ['edit', 'add', 'move', 'trash', 'organize', 'tasks'].includes(c)) ?? false));
  protected readonly canEditBody = computed(() => !this.content.isPublic && this.hasBody() && this.item()?.capabilities.includes('edit') === true);
  protected readonly canOrganize = computed(() => !this.content.isPublic && this.item()?.capabilities.includes('organize') === true);
  protected readonly canDownload = computed(() => this.item()?.capabilities.includes('download') === true);
  protected readonly canHistory = computed(() => {
    const item = this.item();
    return item !== null && HISTORY_TYPES.includes(item.type) && item.capabilities.includes('history');
  });
  /** The bookmark's address as a link, only for a web address. */
  protected readonly bookmarkHref = computed(() => {
    const url = this.item()?.bookmark?.url;
    if (url === undefined) return null;
    try {
      return ['http:', 'https:'].includes(new URL(url).protocol) ? url : null;
    } catch {
      return null;
    }
  });
  /** The titles of linked items this guest may see; anything else reads "Private item". */
  protected readonly resolveTitle = computed(() => {
    const known = new Map((this.item()?.links ?? []).flatMap((link) => ('itemId' in link.target ? [[link.target.itemId, link.target.title] as const] : [])));
    const asked = new Map<string, Promise<string | null>>();
    return (targetItemId: string): string | null | Promise<string | null> => {
      const title = known.get(targetItemId);
      if (title !== undefined) return title;
      let answer = asked.get(targetItemId);
      if (answer === undefined) {
        if (asked.size >= TITLE_LOOKUPS) return null;
        answer = this.content.item(targetItemId).then((found) => found.title, () => null);
        asked.set(targetItemId, answer);
      }
      return answer;
    };
  });

  constructor() {
    effect(() => {
      this.itemId();
      untracked(() => {
        this.notice.set(null);
        void this.load();
      });
    });
    // Each item opened moves focus to its title, once it is drawn.
    effect(() => this.heading()?.nativeElement.focus());
  }

  protected async load(): Promise<void> {
    const generation = ++this.generation;
    const itemId = this.itemId();
    this.item.set(null);
    this.body.set(null);
    this.bodyError.set(null);
    this.files.set([]);
    this.filesError.set(null);
    this.error.set(null);
    this.historyOpen.set(false);
    this.propertiesOpen.set(false);
    this.comments.set(null);
    let item: SaveSphereGuestItemDetail;
    try {
      item = await this.content.item(itemId);
    } catch (error) {
      if (generation === this.generation) this.error.set(this.content.failed(error));
      return;
    }
    if (generation !== this.generation) return;
    // The files come first: the note's images are found among them.
    try {
      const attachments = await this.content.attachments(itemId);
      if (generation !== this.generation) return;
      this.files.set(attachments);
    } catch (error) {
      if (generation !== this.generation) return;
      this.filesError.set(this.content.failed(error));
    }
    this.item.set(item);
    if (!this.content.isPublic) {
      this.comments.set(guestItemComments(item.id, this.commentsGateway, this.content));
    }
    // An editor reads the body over its own socket.
    if (BODY_TYPES.includes(item.type) && !this.canEditBody()) await this.loadBody();
  }

  /** Reads the item and its files again after a change, leaving what is open (an editor above all) in place. */
  protected async refresh(): Promise<void> {
    const generation = this.generation;
    const itemId = this.itemId();
    try {
      const item = await this.content.item(itemId);
      const files = await this.content.attachments(itemId);
      if (generation !== this.generation) return;
      this.files.set(files);
      this.item.set(item);
      // What may be read of the comments follows the capabilities.
      void this.comments()?.refresh();
      // No longer editable: the reader takes the editor's place.
      if (this.hasBody() && !this.canEditBody() && this.body() === null) await this.loadBody();
    } catch (error) {
      if (generation !== this.generation) return;
      const message = this.content.failed(error);
      // Anything but "not there" leaves the page as it is: an editor may hold changes not yet saved.
      if (!(error instanceof HubApiError && error.status === 404)) return this.notice.set(message);
      // The change took the item out of what is shared, or access ended.
      this.item.set(null);
      this.error.set(message);
    }
  }

  protected accessChanged(): void {
    this.notice.set('What you can do here changed, so the page was read again. Changes the Hub had not confirmed were dropped.');
    void this.load();
  }

  protected left(): void {
    void this.router.navigate(this.content.listLink(this.share()));
  }

  protected async loadBody(): Promise<void> {
    const generation = this.generation;
    this.bodyError.set(null);
    try {
      const document = await this.content.document(this.itemId());
      if (generation === this.generation) this.body.set(fromBase64(document.stateBase64));
    } catch (error) {
      if (generation !== this.generation) return;
      // An item that never had a body answers as missing.
      if (error instanceof HubApiError && error.status === 404) return;
      this.bodyError.set(error instanceof HubApiError && error.status === 409 ? error.message : this.content.failed(error));
    }
  }
}
