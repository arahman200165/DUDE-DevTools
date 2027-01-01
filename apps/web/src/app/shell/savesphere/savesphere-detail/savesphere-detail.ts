import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { COLLECTIONS_PER_ITEM_MAX } from '@dude-devtools/savesphere/limits';
import { isShareableItemType } from '@dude-devtools/savesphere/sharing/targets';
import { SaveSphereCaptureStore } from '../../../core/savesphere/savesphere-capture.store';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { MARK_REVIEWED_NEEDS_HUB, reviewReason } from '../../../core/savesphere/savesphere-conflicts';
import { isRecording, parseSeekRequest } from '../../../core/savesphere/savesphere-transcript';
import { originalOf, toAttachmentRow } from '../../../core/savesphere/savesphere-attachments';
import {
  TYPE_LABELS, collectionLabel, formatRelativeTime, itemFlags, toggled, UNTITLED,
} from '../../../core/savesphere/savesphere-view-model';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { ItemCommentsPanel } from '../../../shared/components/item-comments/item-comments-panel';
import { injectOwnerItemComments } from '../comments/owner-item-comments';
import { SaveSphereDerivedData } from '../ai-processing/savesphere-derived-data';
import { SaveSphereTranscriptPanel } from '../transcript/savesphere-transcript-panel';
import { SaveSphereCloudRecognitionPanel } from '../cloud-recognition/savesphere-cloud-recognition-panel';
import { SaveSphereEditor } from '../editor/savesphere-editor';
import { SaveSphereBookmarkPanel } from '../savesphere-bookmark-panel/savesphere-bookmark-panel';
import { SaveSphereExternalEditor } from '../savesphere-external-editor/savesphere-external-editor';
import { SaveSphereAttachmentsPanel } from '../savesphere-attachments-panel/savesphere-attachments-panel';
import { SaveSphereHistoryPanel } from '../savesphere-history-panel/savesphere-history-panel';
import { SaveSphereFilePreview } from '../savesphere-file-preview/savesphere-file-preview';
import { SaveSphereLinksPanel } from '../savesphere-links-panel/savesphere-links-panel';
import { SaveSpherePropertyPanel } from '../properties/savesphere-property-panel/savesphere-property-panel';
import { SaveSphereNotice } from '../savesphere-notice/savesphere-notice';
import { SaveSphereStateChip } from '../savesphere-state-chip/savesphere-state-chip';
import { SaveSphereTagInput } from '../savesphere-tag-input/savesphere-tag-input';
import { SaveSphereSearchesStore } from '../searches/searches.store';
import { SaveSphereRemindersPanel } from '../reminders/savesphere-reminders-panel/savesphere-reminders-panel';
import { SAVESPHERE_REVIEW_PORT } from '../review/review.token';
import { SaveSphereMakeCardsPanel } from '../review/savesphere-make-cards-panel/savesphere-make-cards-panel';
import { SaveSphereLocalGraph } from '../graph/savesphere-local-graph/savesphere-local-graph';
import { SaveSphereTaskPanel } from '../tasks/savesphere-task-panel/savesphere-task-panel';
import { SaveSphereOrganizePanel } from '../inbox-suggestions/savesphere-organize-panel';
import { SaveSphereAskItemPanel } from '../ask/savesphere-ask-item-panel';
import { SaveSphereRelatedPanel } from '../summaries/savesphere-related-panel';
import { SaveSphereSummaryPanel } from '../summaries/savesphere-summary-panel';
import { SaveSphereShareButton } from '../sharing/savesphere-share-button';
import { SaveSphereMoveToVault } from '../vault/savesphere-move-to-vault';
import type { ShareSubject } from '../sharing/share-model';
import { SaveSphereFilingGuard } from '../sharing/savesphere-filing-guard';
import { SaveSphereShareMarks } from '../sharing/savesphere-share-marks';
import { recordOpenedItem } from '../record-opened';

/** Idle time after the last keystroke before a title edit is sent (it is also sent on blur, Enter and when the page is left). */
const TITLE_DEBOUNCE_MS = 800;

/**
 * `/savesphere/:itemId` -- the detail shell (shell exception #15): editable title (at the revision the Hub last confirmed) with the PD-164 save-state chip, pin,
 * archive and trash, tags, collections, links and backlinks, history (`SaveSphereHistoryPanel`, Hub-live only), attachments (`SaveSphereAttachmentsPanel`: list, add with progress, trash and restore, preview, download; a File item shows its file instead of an editor), and the rich-text body (`SaveSphereEditor`, its own lazy chunk through `@defer`, with its own labelled save-state chip next to the details chip). Reads and writes
 * only through `SaveSphereStore`. A trashed item is read-only until restored.
 */
@Component({
  selector: 'app-savesphere-detail',
  imports: [SaveSphereMoveToVault, SaveSphereShareMarks, SaveSphereShareButton, RouterLink, StatusGlyph, SaveSphereNotice, SaveSphereStateChip, SaveSphereEditor, SaveSphereTagInput, SaveSphereLinksPanel, SaveSphereAttachmentsPanel, SaveSphereFilePreview, SaveSphereHistoryPanel, SaveSphereBookmarkPanel, SaveSphereExternalEditor, SaveSpherePropertyPanel, SaveSphereTaskPanel, SaveSphereRemindersPanel, SaveSphereMakeCardsPanel, SaveSphereLocalGraph, SaveSphereDerivedData, SaveSphereTranscriptPanel, SaveSphereCloudRecognitionPanel, SaveSphereOrganizePanel, SaveSphereAskItemPanel, SaveSphereSummaryPanel, SaveSphereRelatedPanel, ItemCommentsPanel],
  templateUrl: './savesphere-detail.html',
})
export class SaveSphereDetail {
  protected readonly store = inject(SaveSphereStore);
  private readonly searches = inject(SaveSphereSearchesStore);
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly filing = inject(SaveSphereFilingGuard);
  /** The open item's comments (PD-276); null where the host has no Hub. */
  protected readonly comments = injectOwnerItemComments(() => this.itemId());

  protected readonly itemId = toSignal(this.route.paramMap.pipe(map((params) => params.get('itemId'))), { initialValue: this.route.snapshot.paramMap.get('itemId') });

  /** Tasks and reminders (32-SS5, Milestone 1016) are Hub web only; their panels are deferred chunks, so a host without the Hub never loads them. */
  protected readonly hubWeb = inject(SaveSphereCaptureStore).available;
  /** The local graph section: Hub web, and a desktop whose replica answers it (Milestone 1103). */
  protected readonly canGraph = this.hubWeb || inject(SAVESPHERE).capabilities.graphLocal === true;
  /** "Make flashcards" is on Hub web and (Milestone 1102) a desktop with the owner bridge. */
  protected readonly canMakeCards = this.hubWeb || ((port) => port.kind === 'desktop' && port.canManage === true)(inject(SAVESPHERE_REVIEW_PORT));
  /** The AI sections: Hub web, and a desktop whose owner bridge answers them (32-SS6, Milestone 1099). */
  protected readonly aiSections = this.hubWeb || inject(HUB_ADMIN).askCopilot !== undefined;
  /** `?remind=<token>` (Ctrl+K "Remind me about this...") opens the "Remind me..." form of the reminders panel; a new token opens it again. */
  protected readonly remindToken = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('remind'))), { initialValue: this.route.snapshot.queryParamMap.get('remind') });

  /** `?cards=<token>` (Ctrl+K "Make flashcards from this note") opens the "Make flashcards" panel; a new token opens it again. */
  protected readonly cardsToken = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('cards'))), { initialValue: this.route.snapshot.queryParamMap.get('cards') });
  /** `?organize=<token>` (Ctrl+K "Organize this item with AI") asks the Hub for a fresh proposal once; the panel removes the token afterwards (Milestone 1032). */
  protected readonly organizeToken = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('organize'))), { initialValue: this.route.snapshot.queryParamMap.get('organize') });
  /** `?ask=<token>` (Ctrl+K "Ask about this item") opens the Ask section once; the panel removes the token afterwards (Milestone 1036). */
  protected readonly askToken = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('ask'))), { initialValue: this.route.snapshot.queryParamMap.get('ask') });
  /** `?summarize=<token>` (Ctrl+K "Summarize this item") opens the Summary section once; `?related=<token>` (Ctrl+K "Show related items") opens Related items (Milestone 1037). The panels remove the token afterwards. */
  protected readonly summarizeToken = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('summarize'))), { initialValue: this.route.snapshot.queryParamMap.get('summarize') });
  protected readonly relatedToken = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('related'))), { initialValue: this.route.snapshot.queryParamMap.get('related') });
  protected readonly graphToken = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('graph'))), { initialValue: this.route.snapshot.queryParamMap.get('graph') });

  /** `?t=<seconds>&a=<attachment>` (a transcript search result, Milestone 1030) moves that recording's player to the moment; bounded and validated (`parseSeekRequest`), so a malformed link just opens the item. */
  protected readonly seek = toSignal(this.route.queryParamMap.pipe(map((params) => parseSeekRequest(params))), { initialValue: parseSeekRequest(this.route.snapshot.queryParamMap) });
  /** Whether the item has a live audio or video file (the Transcript panel is mounted only then). */
  protected readonly hasRecording = computed(() => {
    const attachments = this.store.attachments();
    return attachments.status === 'loaded' && attachments.data.some((a) => a.trashedAt === null && isRecording(a.mediaType, a.name));
  });

  /** Whether the item has a live image or PDF file (the cloud recognition panel is mounted only then, Milestone 1031). */
  protected readonly hasReadablePages = computed(() => {
    const attachments = this.store.attachments();
    return attachments.status === 'loaded' && attachments.data.some((a) => a.trashedAt === null && (/^image\/(png|jpeg|gif)$/.test(a.mediaType) || a.mediaType === 'application/pdf'));
  });

  protected readonly reviewReasonOf = reviewReason;
  protected readonly markReviewedNeedsHub = MARK_REVIEWED_NEEDS_HUB;
  protected readonly itemBase = computed(() => ['/savesphere', this.itemId() ?? '']);
  protected readonly titleDraft = signal('');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly titleInput = viewChild<ElementRef<HTMLInputElement>>('titleInput');
  private lastItemId: string | null = null;
  private titleTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly typeLabel = computed(() => {
    const item = this.store.detailItem();
    return item === null ? '' : TYPE_LABELS[item.type];
  });
  protected readonly flags = computed(() => {
    const item = this.store.detailItem();
    return item === null ? [] : itemFlags(item);
  });
  protected readonly created = computed(() => this.when(this.store.detailItem()?.createdAt));
  protected readonly updated = computed(() => this.when(this.store.detailItem()?.updatedAt));
  /** The collections the item is not in yet, for the "Add to a collection" picker. A smart collection is never offered: its members are what its saved search finds (32-SS5, Milestone 1013, PD-246). */
  protected readonly addableCollections = computed(() => {
    const member = new Set(this.store.detailItem()?.collectionIds ?? []);
    const smart = this.searches.smartIds();
    return this.store.collections().filter((option) => !member.has(option.id) && !smart.has(option.id));
  });
  protected readonly collectionsFull = computed(() => (this.store.detailItem()?.collectionIds.length ?? 0) >= COLLECTIONS_PER_ITEM_MAX);
  /** Saving is idle: nothing queued or in flight, so trash and restore cannot race an edit. */
  protected readonly settled = this.store.saveSettled;

  constructor() {
    recordOpenedItem(this.itemId);
    // Which collections are smart (nothing is read where the host has no Hub).
    this.searches.ensureLoaded();
    // The notebook and tag pickers: the page may be opened by its address, without the list having loaded them.
    this.store.ensureFacetsLoaded();
    effect(() => {
      const id = this.itemId();
      if (id !== null) untracked(() => void this.store.openItem(id));
    });
    effect(() => {
      const item = this.store.detailItem();
      if (item === null) return;
      const sameItem = item.id === this.lastItemId;
      this.lastItemId = item.id;
      // Never overwrite what the owner is typing; adopt the stored title on first load and after a reload.
      if (!sameItem || this.titleInput()?.nativeElement !== document.activeElement) this.titleDraft.set(item.title);
      if (!sameItem) afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector });
    });
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.titleTimer);
      this.commitTitle();
    });
  }

  private when(iso: string | undefined): string {
    return iso === undefined ? '' : formatRelativeTime(iso, Date.now());
  }

  // ---- Title -------------------------------------------------------------------------------------------------------------------------------------------

  protected onTitleInput(event: Event): void {
    this.titleDraft.set((event.target as HTMLInputElement).value);
    clearTimeout(this.titleTimer);
    this.titleTimer = setTimeout(() => this.commitTitle(), TITLE_DEBOUNCE_MS);
  }

  protected commitTitle(): void {
    clearTimeout(this.titleTimer);
    const item = this.store.detailItem();
    if (item === null || !this.store.detailEditable() || this.titleDraft() === item.title) return;
    this.store.editMetadata({ title: this.titleDraft() });
  }

  // ---- Metadata ----------------------------------------------------------------------------------------------------------------------------------------

  protected togglePinned(): void {
    const item = this.store.detailItem();
    if (item !== null) this.store.editMetadata({ pinned: !item.pinned });
  }

  protected toggleArchived(): void {
    const item = this.store.detailItem();
    if (item !== null) this.store.editMetadata({ archived: !item.archived });
  }

  protected setTags(tags: readonly string[]): void {
    this.store.editMetadata({ tags: [...tags] });
  }

  protected collectionName(id: string): string {
    // Until the collections are here an unknown id is not a trashed one.
    if (this.store.collectionsStatus() !== 'loaded' && !this.store.collections().some((option) => option.id === id)) return 'Collection';
    return collectionLabel(this.store.collections(), id);
  }

  protected async addToCollection(event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const id = select.value;
    select.value = '';
    const asked = this.store.detailItem();
    if (id === '' || asked === null) return;
    if (!(await this.filing.confirm({ notebookIds: [id], itemTypes: [asked.type], what: 'this item' }))) return;
    // The page may have moved on, or the item changed, while the question was open.
    const item = this.store.detailItem();
    if (item !== null && item.id === asked.id) this.store.editMetadata({ collectionIds: [...toggled(item.collectionIds, id, true)] });
  }

  protected removeFromCollection(id: string): void {
    const item = this.store.detailItem();
    if (item !== null) this.store.editMetadata({ collectionIds: [...toggled(item.collectionIds, id, false)] });
  }

  /** An AI suggestion was accepted or undone: the title, tags and history show it without the page going back to loading. */
  protected onOrganizeChanged(): void {
    void this.store.refreshAfterOrganization();
  }

  protected reload(): void {
    const id = this.itemId();
    if (id !== null) void this.store.openItem(id);
  }

  protected resolveReview(): void {
    const item = this.store.detailItem();
    if (item !== null) void this.store.resolveReview(item);
  }

  // ---- File item ---------------------------------------------------------------------------------------------------------------------------------------

  /** The file of a File item (its original attachment), shown in place of an editor body. Null while the attachments load or if the Hub holds none. */
  protected readonly originalFile = computed(() => {
    const original = originalOf(this.store.attachments().data);
    return original === null ? null : toAttachmentRow(original, this.store.attachmentContext());
  });

  /** Null where the item can never be shared (PD-271), or is in the trash. */
  protected readonly shareSubject = computed<ShareSubject | null>(() => {
    const item = this.store.detailItem();
    if (item === null || item.trashedAt !== null || !isShareableItemType(item.type)) return null;
    return { name: item.title || UNTITLED, options: [{ label: 'This item', target: { kind: 'item', id: item.id } }] };
  });

  protected readonly untitled = UNTITLED;
}
