import { Component, computed, inject, signal } from '@angular/core';
import { toAttachmentRow, removedCount, visibleAttachments, ORIGINAL_CANNOT_BE_REMOVED } from '../../../core/savesphere/savesphere-attachments';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SaveSphereFilePreview } from '../savesphere-file-preview/savesphere-file-preview';
import { SaveSphereUploadList } from '../savesphere-upload-list/savesphere-upload-list';

/**
 * The detail's Attachments section (Milestone 872, chunk B; PD-156, PD-167): the item's files (name, type, size, original or attachment, removed state with
 * a Show removed toggle), add by choosing files or dropping them on the drop zone (the SS1 resumable upload: progress bar, Cancel, Retry that resumes, then
 * the Hub adopts the file), Trash and Restore per attachment, a download link through the blob route and an in-place preview where the serving policy allows.
 * A File item holds only its own file, so it shows no drop zone and says an original leaves with its item. Reads and writes only through `SaveSphereStore`.
 */
@Component({
  selector: 'app-savesphere-attachments-panel',
  imports: [SaveSphereFilePreview, SaveSphereUploadList],
  templateUrl: './savesphere-attachments-panel.html',
})
export class SaveSphereAttachmentsPanel {
  protected readonly store = inject(SaveSphereStore);

  protected readonly showRemoved = signal(false);
  protected readonly dragging = signal(false);

  protected readonly isNote = computed(() => this.store.detailItem()?.type === 'note');
  protected readonly removed = computed(() => removedCount(this.store.attachments().data));
  protected readonly rows = computed(() => visibleAttachments(this.store.attachments().data, this.showRemoved()).map((attachment) => ({ attachment, view: toAttachmentRow(attachment, this.store.attachmentContext()) })));
  protected readonly jobs = computed(() => {
    const id = this.store.detailItem()?.id;
    return this.store.uploads().filter((job) => job.purpose.kind === 'attachment' && job.purpose.itemId === id);
  });
  protected readonly originalSentence = ORIGINAL_CANNOT_BE_REMOVED;

  protected pick(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.add(Array.from(input.files ?? []));
    input.value = '';
  }

  protected onDragOver(event: DragEvent): void {
    if (!this.canAdd() || !(event.dataTransfer?.types ?? []).includes('Files')) return;
    event.preventDefault();
    if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy';
    this.dragging.set(true);
  }

  protected onDragLeave(event: DragEvent): void {
    const zone = event.currentTarget as HTMLElement;
    if (!(event.relatedTarget instanceof Node) || !zone.contains(event.relatedTarget)) this.dragging.set(false);
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
    if (this.canAdd()) this.add(Array.from(event.dataTransfer?.files ?? []));
  }

  protected canAdd(): boolean {
    return this.isNote() && this.store.detailEditable() && this.store.canAttach;
  }

  private add(files: readonly File[]): void {
    for (const file of files) this.store.uploadAttachment(file);
  }
}
