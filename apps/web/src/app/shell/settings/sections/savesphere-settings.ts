import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PlatformService } from '../../../core/platform/platform.service';
import { injectSaveSphereSetupPointer } from '../../../core/savesphere/savesphere-setup-pointer';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { HubOwnerSession } from './hub/hub-owner-session.service';
import { OwnerGate } from './hub/owner-gate';
import { SaveSphereCaptureTokensPanel } from './hub/savesphere-capture-tokens-panel';
import { SaveSphereExtensionOriginsPanel } from './hub/savesphere-extension-origins-panel';
import { SaveSphereFolderImportPanel } from './hub/savesphere-folder-import-panel';
import { SaveSphereGmailPanel } from './hub/savesphere-gmail-panel';
import { SaveSphereImportExportSection } from './hub/savesphere-import-export-section';
import { SaveSphereInkPanel } from './hub/savesphere-ink-panel';
import { SaveSphereImapPanel } from './hub/savesphere-imap-panel';
import { SaveSphereMailAllowlistPanel } from './hub/savesphere-mail-allowlist-panel';
import { SaveSphereMailSetupPanel } from './hub/savesphere-mail-setup-panel';
import { SaveSphereMailStatusPanel } from './hub/savesphere-mail-status-panel';
import { SaveSphereMicrosoftPanel } from './hub/savesphere-microsoft-panel';
import { SaveSphereMirrorPanel } from './hub/savesphere-mirror-panel';
import { SaveSphereRecognitionPanel } from './hub/savesphere-recognition-panel';
import { SaveSphereReminderSettingsPanel } from './hub/savesphere-reminder-settings-panel';
import { SaveSphereWorkDevicePanel } from './hub/savesphere-work-device-panel';
import { SaveSphereNotificationSettings } from '../../savesphere/notify/savesphere-notification-settings';
import { SaveSphereSharingSwitch } from '../../savesphere/sharing/savesphere-sharing-switch';
import { SAVESPHERE_SHARING } from '../../savesphere/sharing/sharing.token';

/**
 * Settings > SaveSphere (32-SS3; PD-189, PD-193; Reminders from 32-SS5 Milestone 1016 and Notifications from Milestone 1039, each a lazy `@defer` panel beside Text recognition; the Notifications panel is also on a desktop). Hub web: the capture tokens and the extension-origin allowlist (Milestone 900 part B), Mail (907 part B: counters, sender allowlist and the Cloudflare setup) and,
 * from Milestone 908 part B, the Gmail and Microsoft connections and (909) the IMAP mailbox and, from Milestone 913, Import and export (the importers, the DUDE-DevTools-format export and import, lazy under `@defer`), behind the owner gate like Devices and Security (the routes need the owner session, so those panels only exist, and only load, while there is
 * one). The Ink panel (Milestone 970, PD-221: the per-device "Draw with finger or mouse" switch and the default tool, colour and widths) is likewise owner-free. The Work device switch is a per-device setting with no owner session behind it, so it is shown first and also on the desktop, where it is, with the read-only "Import a folder" action (913) and the "Markdown mirror"
 * card (919 part B, previewed two-step `filesystem-write`; each renders nothing where its bridge is absent) and, behind the owner gate, the reminder settings (Milestone 1102) and from Milestone 1087 the DUDE-DevTools-format export and import (the other Hub panels have no desktop adapter).
 */
@Component({
  selector: 'app-savesphere-settings',
  imports: [RouterLink, SaveSphereSharingSwitch, OwnerGate, SaveSphereWorkDevicePanel, SaveSphereInkPanel, SaveSphereCaptureTokensPanel, SaveSphereExtensionOriginsPanel, SaveSphereRecognitionPanel, SaveSphereReminderSettingsPanel, SaveSphereNotificationSettings, SaveSphereMailStatusPanel, SaveSphereMailAllowlistPanel, SaveSphereMailSetupPanel, SaveSphereGmailPanel, SaveSphereMicrosoftPanel, SaveSphereImapPanel, SaveSphereImportExportSection, SaveSphereFolderImportPanel, SaveSphereMirrorPanel],
  template: `
    <div class="flex flex-col gap-4">
      @if (setupPointer()) {
        <p data-setting class="rounded-sm border border-warning p-2 text-ui text-text" data-testid="savesphere-off-notice">
          SaveSphere is hidden on this device until its local copy is turned on.
          <a class="text-accent underline" routerLink="/settings/sync">Turn it on in Settings &gt; Sync.</a>
        </p>
      }
      <app-savesphere-work-device-panel />
      <app-savesphere-ink-panel />
      @if (hubWeb) {
        <app-owner-gate />
        @if (session.signedIn()) {
          <app-savesphere-sharing-switch />
          <app-savesphere-capture-tokens-panel />
          <app-savesphere-extension-origins-panel />
          <app-savesphere-recognition-panel />
          <section class="flex flex-col gap-1" data-testid="savesphere-processing-link" aria-labelledby="savesphere-processing-link-h">
            <h3 id="savesphere-processing-link-h" class="text-ui-sm font-semibold text-text">AI processing</h3>
            <p class="text-ui text-text-muted">Background AI work runs on your Hub only. See what is queued, pause it or cancel queued jobs.</p>
            <div><a routerLink="/savesphere/processing" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="savesphere-processing-open">Open Processing</a></div>
          </section>
          <section class="flex flex-col gap-1" data-testid="savesphere-ai-settings-link" aria-labelledby="savesphere-ai-settings-link-h">
            <h3 id="savesphere-ai-settings-link-h" class="text-ui-sm font-semibold text-text">AI settings</h3>
            <p class="text-ui text-text-muted">Providers, keys, which tasks may run, the monthly spend cap and the usage ledger. Nothing is sent anywhere by default.</p>
            <div><a routerLink="/savesphere/ai" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="savesphere-ai-settings-open">Open AI settings</a></div>
          </section>
          @defer (on immediate) { <app-savesphere-reminder-settings-panel /> }
          @defer (on immediate) { <app-savesphere-notification-settings /> }
          <app-savesphere-mail-status-panel />
          <app-savesphere-mail-allowlist-panel />
          <app-savesphere-mail-setup-panel />
          <app-savesphere-gmail-panel />
          <app-savesphere-microsoft-panel />
          <app-savesphere-imap-panel />
          @defer (on immediate) { <app-savesphere-import-export-section /> }
        }
      } @else {
        @defer (on immediate) {
          @if (canShare) {
            <app-savesphere-sharing-switch />
          }
          <app-savesphere-notification-settings />
          <app-savesphere-folder-import-panel />
          <app-savesphere-mirror-panel />
          @if (canTransfer || canRemind) {
            <app-owner-gate />
            @if (session.signedIn()) {
              @if (canRemind) {
                @defer (on immediate) { <app-savesphere-reminder-settings-panel /> }
              }
              @if (canTransfer) {
                <app-savesphere-import-export-section />
              }
            }
          }
        }
      }
    </div>
  `,
})
export class SaveSphereSettings {
  /** A connected desktop whose local copy is off: SaveSphere is hidden there, so say where to turn it on. */
  protected readonly setupPointer = injectSaveSphereSetupPointer();
  protected readonly session = inject(HubOwnerSession);
  protected readonly hubWeb = inject(PlatformService).hostKind === 'hub-web';
  /** A desktop with the owner bridge (Milestone 1081); the switch says when the owner must sign in first. */
  protected readonly canShare = inject(SAVESPHERE_SHARING) !== null;
  /** A desktop with the package bridge (Milestone 1087): export and import, once the owner is signed in. */
  protected readonly canTransfer = !this.hubWeb && inject(PLATFORM_BRIDGE).get()?.saveSpherePackage !== undefined;
  /** A desktop with the owner bridge (Milestone 1102): the reminder settings, once the owner is signed in. */
  protected readonly canRemind = !this.hubWeb && inject(PLATFORM_BRIDGE).get()?.owner !== undefined;
}
