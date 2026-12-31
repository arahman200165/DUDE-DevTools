import { Component, inject, input, output } from '@angular/core';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import type { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { createDesktopVaultFilesPort, desktopVaultSinkOpener } from '../../../core/savesphere/desktop-vault/desktop-vault-files';
import { SaveSphereVaultFiles } from '../vault/savesphere-vault-files/savesphere-vault-files';

/**
 * The files of the open vault item on the desktop page (32-SS6, Milestone 1088): the shared files component over the desktop bridge. The page loads it with `@defer`, so the
 * files transport is fetched only once an item is open and stays out of the vault page's own chunk (its bundle budget).
 */
@Component({
  selector: 'app-desktop-vault-item-files',
  imports: [SaveSphereVaultFiles],
  template: `
    @if (files; as files) {
      <app-savesphere-vault-files [port]="files.port" [openSink]="files.openSink" [itemId]="itemId()" [readOnly]="readOnly()" (activity)="activity.emit()" (failed)="failed.emit($event)" />
    }
  `,
})
export class DesktopVaultItemFiles {
  readonly itemId = input.required<string>();
  readonly readOnly = input(false);
  readonly activity = output<void>();
  readonly failed = output<SaveSphereError>();
  private readonly bridge = inject(PLATFORM_BRIDGE).get()?.savesphereVault;
  protected readonly files = this.bridge === undefined ? null : { port: createDesktopVaultFilesPort(this.bridge), openSink: desktopVaultSinkOpener(this.bridge) };
}
