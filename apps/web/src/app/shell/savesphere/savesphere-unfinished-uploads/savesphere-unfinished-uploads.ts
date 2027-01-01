import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import type { UploadOpenSession } from '@dude-devtools/contracts/hub';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { formatBytes } from '../../../core/savesphere/savesphere-view-model';

/**
 * Uploads the Hub still holds unfinished (for example after a page reload). Resume asks for the same file again and continues only when every chunk the Hub
 * holds matches it; Discard is two steps and removes the staged bytes. A resumed upload becomes a File item (the session does not record what it was for).
 */
@Component({
  selector: 'app-savesphere-unfinished-uploads',
  templateUrl: './savesphere-unfinished-uploads.html',
})
export class SaveSphereUnfinishedUploads {
  private readonly store = inject(SaveSphereStore);
  protected readonly sessions = signal<readonly UploadOpenSession[]>([]);
  protected readonly confirming = signal<string | null>(null);
  protected readonly busy = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  private request = 0;

  constructor() {
    // Reload when a job starts, ends or is dismissed (not on every progress step).
    const jobs = computed(() => this.store.uploads().map((job) => `${job.key}:${job.phase}`).join());
    effect(() => {
      jobs();
      untracked(() => void this.reload());
    });
  }

  private async reload(): Promise<void> {
    const mine = ++this.request;
    try {
      const sessions = await this.store.openUploads();
      if (mine === this.request) this.sessions.set(sessions);
    } catch {
      if (mine === this.request) this.sessions.set([]);
    }
  }

  protected label(session: UploadOpenSession): string {
    const done = Math.floor((session.receivedBytes / session.size) * 100);
    return `${session.name ?? 'Unnamed file'}, ${formatBytes(session.size)}, ${done}% sent`;
  }

  protected async resume(session: UploadOpenSession, event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file === undefined) return;
    this.busy.set(session.uploadId);
    this.error.set(null);
    this.error.set(await this.store.resumeOpenUpload(session, file));
    this.busy.set(null);
  }

  protected async discard(session: UploadOpenSession): Promise<void> {
    this.confirming.set(null);
    this.busy.set(session.uploadId);
    this.error.set(await this.store.discardOpenUpload(session.uploadId));
    this.busy.set(null);
    await this.reload();
  }
}
