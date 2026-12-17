import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { AttachmentRowModel } from '../../../core/savesphere/savesphere-attachments';
import { SaveSphereAttachmentFiles } from '../../../core/savesphere/savesphere-attachment-files';
import { canOpenInPdfViewer, pdfViewerRoute } from '../../../core/savesphere/pdf/savesphere-pdf-open';
import { SaveSphereMediaPlayer } from './savesphere-media-player';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';

/**
 * Shows an attachment in place when the serving policy allows it (Milestone 872, chunk B; `saveSphereBlobServing`): raster images in an `<img>`, audio and
 * video in their native controls (same-origin, the owner's cookie authenticates, `?disposition=inline`), plain text as a link that opens in a tab, and an SVG
 * only as an `<img>` (it is inert there and always a download everywhere else). HTML, PDF and every other type are download-only, so nothing is drawn. A trashed
 * file is not loaded. Nothing the file contains is ever parsed by the page.
 *
 * On the desktop copy (Milestone 878, chunk B2; PD-174) a row has no http link: it says whether the file is on this device or not downloaded (and what opening it
 * needs: the Hub or a larger budget), offers Save (the browser's Save As) and, for the inert media types, Show preview from an object URL read over IPC.
 */
@Component({
  selector: 'app-savesphere-file-preview',
  imports: [StatusGlyph, RouterLink, SaveSphereMediaPlayer],
  templateUrl: './savesphere-file-preview.html',
})
export class SaveSphereFilePreview {
  private readonly files = inject(SaveSphereAttachmentFiles);

  readonly row = input.required<AttachmentRowModel>();
  readonly large = input(false);
  /** The item that owns the file; needed to link to the PDF viewer (a PDF row without it offers no viewer link). */
  readonly itemId = input<string | null>(null);
  protected readonly failed = signal(false);

  protected readonly state = computed(() => this.files.states().get(this.row().id));
  protected readonly loading = computed(() => this.state()?.status === 'loading');
  protected readonly previewUrl = computed(() => {
    const state = this.state();
    return state?.status === 'previewing' ? state.url : null;
  });
  protected readonly canPreview = computed(() => {
    const r = this.row();
    return r.local !== null && r.local.canOpen && !r.trashed && (r.preview === 'image' || r.preview === 'audio' || r.preview === 'video' || r.preview === 'svg');
  });
  /** The router commands of the PDF viewer for this file, or null when it is not a PDF the viewer can open now. */
  protected readonly pdfLink = computed(() => {
    const id = this.itemId();
    const r = this.row();
    return id !== null && canOpenInPdfViewer(r) ? pdfViewerRoute(id, r.id) : null;
  });
  protected readonly statusText = computed(() => {
    const state = this.state();
    switch (state?.status) {
      case 'loading':
        return state.purpose === 'save' ? 'Reading the file…' : 'Loading the preview…';
      case 'saved':
        return 'Saved. The file was handed to your Save As dialog.';
      case 'failed':
        return state.message;
      default:
        return '';
    }
  });

  protected show(): void { void this.files.preview(this.row().id); }
  protected save(): void { void this.files.save(this.row().id); }
  /** The element could not play or draw the bytes: drop the URL and say so. */
  protected onError(): void { this.files.reportBroken(this.row().id); }
}
