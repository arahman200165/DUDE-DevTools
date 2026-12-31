import { Component, DestroyRef, effect, inject, input, output, untracked } from '@angular/core';
import { VAULT_FILE_SENTENCES, createVaultFiles, formatFileSize, type VaultFiles, type VaultFilesPort, type VaultSinkOpener } from '../../../../core/savesphere/savesphere-vault-files';
import type { SaveSphereError } from '../../../../core/savesphere/savesphere.port';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';

/**
 * The files of the open vault item (32-SS6, Milestone 1088): list, add with progress, download, and delete behind preview and confirm (Destructive-Action
 * Contract, consequence class database-write). Host-neutral: the host passes its `VaultFilesPort`. It lives only while the item is open, so closing or locking
 * drops the list and stops a transfer.
 */
@Component({
  selector: 'app-savesphere-vault-files',
  imports: [StatusGlyph],
  templateUrl: './savesphere-vault-files.html',
})
export class SaveSphereVaultFiles {
  readonly port = input.required<VaultFilesPort>();
  readonly itemId = input.required<string>();
  readonly readOnly = input(false);
  /** Where a download goes; the browser's own save when absent (the desktop app passes its save dialog). */
  readonly openSink = input<VaultSinkOpener>();
  readonly activity = output<void>();
  readonly failed = output<SaveSphereError>();

  private controller: VaultFiles | undefined;
  protected readonly sentences = VAULT_FILE_SENTENCES;
  protected readonly size = formatFileSize;

  /** Made on first use: the port input is not readable in the constructor. */
  protected get vault(): VaultFiles {
    return (this.controller ??= createVaultFiles({ port: this.port(), openSink: this.openSink(), activity: () => this.activity.emit(), failed: (error) => this.failed.emit(error) }));
  }

  /** A transfer is running (the host holds back the actions that would close this panel). */
  busy(): boolean {
    return this.vault.busy();
  }

  constructor() {
    effect(() => {
      const id = this.itemId();
      untracked(() => void this.vault.open(id));
    });
    inject(DestroyRef).onDestroy(() => this.controller?.dispose());
  }

  protected pick(event: Event): void {
    const field = event.target as HTMLInputElement;
    const chosen = Array.from(field.files ?? []);
    field.value = '';
    if (chosen.length > 0) void this.vault.add(chosen);
  }
}
