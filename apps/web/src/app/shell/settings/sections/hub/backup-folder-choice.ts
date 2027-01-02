import { Injectable, signal } from '@angular/core';

/**
 * The backup folder last picked in the native dialog. Main keeps exactly one for the elevated session and the setup wizard and Hub maintenance share that session,
 * so both show this one value: neither can add a folder it is not showing.
 */
@Injectable({ providedIn: 'root' })
export class BackupFolderChoice {
  readonly folder = signal<string | null>(null);
}
