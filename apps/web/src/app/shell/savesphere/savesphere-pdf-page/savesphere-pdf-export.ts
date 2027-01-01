import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSpherePdfExportStatus } from '@dude-devtools/contracts/hub';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';

/** How often a pending export is asked about, and how long the page keeps asking before it says the Hub is still working. */
const POLL_MS = 1_500;
const POLL_LIMIT = 200;

type ExportView =
  | { readonly kind: 'idle' }
  | { readonly kind: 'working' }
  | { readonly kind: 'done'; readonly itemId: string; readonly flatten: boolean }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'slow' };

/**
 * "Export annotated copy" of the PDF viewer page (32-SS4, Milestone 980, PD-227, PD-235; inside shell exception #15). The owner asks the Hub for a NEW item "(annotated)" holding this PDF with its annotations written
 * in as real PDF annotations, or with Flatten burned into the pages; the original is never changed. The page only asks (`SAVESPHERE.exportAnnotatedPdf`), shows that the Hub is working, polls the request's
 * state, and links to the new item when it is done. A refusal (an encrypted file, a hostile one, no annotations yet, too large) is the Hub's fixed sentence, never a stack or a name. It renders on the Hub web build
 * and the desktop copy (where the port method exists) and never as an automatic action: nothing exports until the button is pressed.
 */
@Component({
  selector: 'app-savesphere-pdf-export',
  imports: [RouterLink],
  templateUrl: './savesphere-pdf-export.html',
})
export class SaveSpherePdfExport {
  readonly itemId = input.required<string>();
  readonly attachmentId = input.required<string>();

  private readonly port = inject(SAVESPHERE);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly available = computed(() => this.port.exportAnnotatedPdf !== undefined && this.port.getPdfExport !== undefined);
  protected readonly flatten = signal(false);
  protected readonly view = signal<ExportView>({ kind: 'idle' });
  private timer: ReturnType<typeof setTimeout> | undefined;
  private run = 0;

  constructor() {
    this.destroyRef.onDestroy(() => { this.run += 1; if (this.timer !== undefined) clearTimeout(this.timer); });
  }

  protected setFlatten(event: Event): void {
    this.flatten.set((event.target as HTMLInputElement).checked);
    if (this.view().kind !== 'working') this.view.set({ kind: 'idle' });
  }

  protected async start(): Promise<void> {
    const exportCopy = this.port.exportAnnotatedPdf;
    if (exportCopy === undefined || this.view().kind === 'working') return;
    const run = (this.run += 1);
    this.view.set({ kind: 'working' });
    try {
      const status = await exportCopy.call(this.port, this.itemId(), this.attachmentId(), { flatten: this.flatten() });
      if (run === this.run) this.settle(status, run, 0);
    } catch (error) {
      if (run === this.run) this.view.set({ kind: 'failed', message: error instanceof SaveSphereError ? error.message : 'The copy could not be requested. Try again.' });
    }
  }

  private settle(status: SaveSpherePdfExportStatus, run: number, polls: number): void {
    if (status.state === 'done' && status.itemId !== null) { this.view.set({ kind: 'done', itemId: status.itemId, flatten: status.flatten }); return; }
    if (status.state === 'failed') { this.view.set({ kind: 'failed', message: status.message ?? 'The annotated copy was not made.' }); return; }
    if (polls >= POLL_LIMIT || status.jobId === null) { this.view.set({ kind: 'slow' }); return; }
    const jobId = status.jobId;
    this.timer = setTimeout(() => void this.poll(jobId, run, polls + 1), POLL_MS);
  }

  private async poll(jobId: string, run: number, polls: number): Promise<void> {
    const read = this.port.getPdfExport;
    if (read === undefined || run !== this.run) return;
    try {
      const status = await read.call(this.port, this.itemId(), this.attachmentId(), jobId);
      if (run === this.run) this.settle(status, run, polls);
    } catch (error) {
      if (run === this.run) this.view.set({ kind: 'failed', message: error instanceof SaveSphereError && error.kind === 'not-found' ? 'The Hub no longer has this request. Ask for the copy again.' : 'The state of the copy could not be read. Try again.' });
    }
  }

  protected dismiss(): void {
    this.run += 1;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.view.set({ kind: 'idle' });
  }
}
