import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { SaveSphereAttachmentFiles } from '../../../core/savesphere/savesphere-attachment-files';
import { toAttachmentRow, type AttachmentRowModel } from '../../../core/savesphere/savesphere-attachments';
import { formatBytes, itemTitle } from '../../../core/savesphere/savesphere-view-model';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { PdfBytesError, PDF_BYTES_MESSAGES, SaveSpherePdfBytes, type PdfBytesProgress } from '../../../core/savesphere/pdf/savesphere-pdf-bytes';
import { isPdfMediaType, pdfJumpFromQuery } from '../../../core/savesphere/pdf/savesphere-pdf-open';
import { SaveSpherePdfReader } from '../savesphere-pdf-reader/savesphere-pdf-reader';
import { SaveSpherePdfExport } from './savesphere-pdf-export';
import { ItemCommentsPanel } from '../../../shared/components/item-comments/item-comments-panel';
import { injectOwnerItemComments } from '../comments/owner-item-comments';
import { recordOpenedItem } from '../record-opened';

type BytesState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly progress: PdfBytesProgress | null }
  | { readonly status: 'ready'; readonly bytes: Uint8Array }
  | { readonly status: 'failed'; readonly message: string };

/**
 * `/savesphere/:itemId/pdf/:attachmentId` -- the PDF viewer page (32-SS4, Milestone 977, PD-225; inside shell exception #15, under the SaveSphere destination). A PDF `file` item and a PDF attachment
 * of a note both open here. It reads the item and its attachments through `SaveSphereStore` like the detail does, fetches the bytes as authenticated data (`SaveSpherePdfBytes`: the owner's cookie
 * on the Hub web build, the replica over IPC on the desktop copy; progress shown, cancelled when the page is left, never a navigation to the blob), and hands them to the lazy reader. The
 * download link (or the desktop's Save) and the way back to the item stay on this page. A removed file is not loaded; a file that is not a PDF says so and offers the download.
 */
@Component({
  selector: 'app-savesphere-pdf-page',
  imports: [RouterLink, SaveSpherePdfReader, SaveSpherePdfExport, ItemCommentsPanel],
  templateUrl: './savesphere-pdf-page.html',
})
export class SaveSpherePdfPage {
  protected readonly store = inject(SaveSphereStore);
  private readonly route = inject(ActivatedRoute);
  private readonly bytesService = inject(SaveSpherePdfBytes);
  protected readonly files = inject(SaveSphereAttachmentFiles);

  protected readonly itemId = toSignal(this.route.paramMap.pipe(map((params) => params.get('itemId'))), { initialValue: this.route.snapshot.paramMap.get('itemId') });
  protected readonly attachmentId = toSignal(this.route.paramMap.pipe(map((params) => params.get('attachmentId'))), { initialValue: this.route.snapshot.paramMap.get('attachmentId') });

  /** Where a search result opened this page (`?page=4&annotation=<id>`, Milestone 988), read strictly: anything else opens the PDF at its start. */
  protected readonly jump = toSignal(this.route.queryParamMap.pipe(map((params) => pdfJumpFromQuery((name) => params.get(name)))), { initialValue: pdfJumpFromQuery((name) => this.route.snapshot.queryParamMap.get(name)) });

  /** The item's comments (PD-276), and the thread a link from the item page asked for. */
  protected readonly comments = injectOwnerItemComments(() => this.itemId());
  protected readonly focusThread = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('comment'))), { initialValue: this.route.snapshot.queryParamMap.get('comment') });
  protected readonly canComment = computed(() => this.store.detailItem()?.trashedAt == null);

  protected readonly attachment = computed(() => {
    const id = this.attachmentId();
    return this.store.attachments().data.find((a) => a.id === id) ?? null;
  });
  protected readonly row = computed(() => {
    const attachment = this.attachment();
    return attachment === null ? null : toAttachmentRow(attachment, this.store.attachmentContext());
  });
  protected readonly title = computed(() => {
    const item = this.store.detailItem();
    return item === null ? 'PDF' : itemTitle(item);
  });
  protected readonly itemLoaded = computed(() => this.store.detailItem()?.id === this.itemId() && this.store.detailStatus() === 'loaded');
  /** What the page says instead of the reader: still loading, not found, not a PDF, removed. */
  protected readonly blocked = computed(() => {
    if (this.store.detailStatus() === 'error') return { kind: 'error' as const, text: this.store.detailError()?.message ?? 'The item could not be loaded.' };
    if (!this.itemLoaded() || this.store.attachments().status === 'loading' || this.store.attachments().status === 'idle') return { kind: 'loading' as const, text: 'Loading the file…' };
    if (this.store.attachments().status === 'error') return { kind: 'error' as const, text: this.store.attachments().error?.message ?? 'The files could not be loaded.' };
    const attachment = this.attachment();
    if (attachment === null) return { kind: 'missing' as const, text: 'This item has no such file.' };
    if (!isPdfMediaType(attachment.mediaType)) return { kind: 'not-pdf' as const, text: 'This file is not a PDF, so the viewer cannot show it.' };
    if (attachment.trashedAt !== null) return { kind: 'removed' as const, text: 'This file was removed. Restore it from the item to open it.' };
    return null;
  });
  protected readonly bytes = signal<BytesState>({ status: 'idle' });
  protected readonly progressText = computed(() => {
    const state = this.bytes();
    if (state.status !== 'loading' || state.progress === null) return 'Reading the file…';
    const { loaded, total } = state.progress;
    return total === null ? `Reading the file… ${formatBytes(loaded)}` : `Reading the file… ${formatBytes(loaded)} of ${formatBytes(total)}`;
  });
  protected readonly progressValue = computed(() => {
    const state = this.bytes();
    return state.status === 'loading' && state.progress?.total ? Math.round((state.progress.loaded / state.progress.total) * 100) : null;
  });

  private controller: AbortController | null = null;
  private loadedKey: string | null = null;

  constructor() {
    recordOpenedItem(this.itemId);
    effect(() => {
      const id = this.itemId();
      if (id !== null) untracked(() => { if (this.store.detailItem()?.id !== id || this.store.detailStatus() === 'error') void this.store.openItem(id); });
    });
    // Fetch once per file: the key is the attachment and its content hash, so a live refresh of the list does not read it again.
    effect(() => {
      const row = this.row();
      const attachment = this.attachment();
      const blocked = this.blocked();
      const key = row === null || attachment === null || blocked !== null ? null : `${attachment.id}:${attachment.sha256}`;
      untracked(() => {
        if (key === this.loadedKey) return;
        this.cancel();
        this.loadedKey = key;
        if (key !== null && row !== null && attachment !== null) void this.fetch(row, attachment.size);
        else this.bytes.set({ status: 'idle' });
      });
    });
    inject(DestroyRef).onDestroy(() => this.cancel());
  }

  private cancel(): void {
    this.controller?.abort();
    this.controller = null;
  }

  private async fetch(row: AttachmentRowModel, size: number): Promise<void> {
    const controller = new AbortController();
    this.controller = controller;
    this.bytes.set({ status: 'loading', progress: null });
    try {
      const bytes = await this.bytesService.load(row, size, { signal: controller.signal, onProgress: (progress) => { if (!controller.signal.aborted) this.bytes.set({ status: 'loading', progress }); } });
      if (!controller.signal.aborted) this.bytes.set({ status: 'ready', bytes });
    } catch (error) {
      if (controller.signal.aborted) return;
      this.bytes.set({ status: 'failed', message: error instanceof PdfBytesError ? error.message : PDF_BYTES_MESSAGES.network });
    }
  }

  protected retry(): void {
    this.loadedKey = null;
    const row = this.row();
    const attachment = this.attachment();
    if (row !== null && attachment !== null && this.blocked() === null) {
      this.loadedKey = `${attachment.id}:${attachment.sha256}`;
      void this.fetch(row, attachment.size);
    }
  }

  protected reloadItem(): void {
    const id = this.itemId();
    if (id !== null) void this.store.openItem(id);
  }

  protected save(): void {
    const row = this.row();
    if (row !== null) void this.files.save(row.id);
  }
}
