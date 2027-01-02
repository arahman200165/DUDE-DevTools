import type { DesktopHubOutcome, DesktopHubServiceState, DesktopProvisionRequest } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { HubAdminError } from '../../../../core/hub/hub-admin.port';
import { provisionErrorText } from './hub-provisioning-wizard-state';

/** Fixed sentences and small helpers of the Hub maintenance screen (Milestone 1118). Nothing here ever includes a value the owner typed. */

/** A confirmation is accepted for 60 seconds (the Hub's own lifetime). */
export const MAINTENANCE_CONFIRMATION_MS = 60_000;

export const EXPIRED_NOTICE = 'The 60 seconds to confirm ran out, so nothing changed. Here is a fresh confirmation.';

export const SERVICE_TEXT: Readonly<Record<DesktopHubServiceState, string>> = {
  running: 'Running', stopped: 'Stopped', starting: 'Starting', stopping: 'Stopping', paused: 'Paused', 'not-installed': 'Not installed', unknown: 'Unknown',
};

export type PreviewStep = Extract<DesktopProvisionRequest['step'], `${string}-preview` & `maint-${string}`>;

/** What runs while the screen is busy; the long ones say so. */
export const BUSY_TEXT: Readonly<Record<string, string>> = {
  'maint-backup-now': 'Backing up now. A large library takes several minutes; keep this page open.',
  'maint-drill': 'Running the restore drill: restoring the newest backup to a scratch folder and checking it. This can take several minutes; your data is not touched.',
  'maint-verify': 'Checking the newest backup. This can take several minutes.',
  'maint-prune': 'Removing old backups…',
  'maint-prune-preview': 'Reading the backups…',
  'maint-add-folder': 'Adding the folder…',
  'maint-passphrase': 'Changing the passphrase…',
  'maint-cleanup': 'Deleting unused files…',
  'maint-restart': 'Restarting the Hub…',
  'maint-stop': 'Stopping the Hub…',
  start: 'Starting the Hub. Answer the Windows administrator prompt.',
};

export function maintenanceErrorText(error: unknown): string {
  if (error instanceof HubAdminError) {
    switch (error.code) {
      case 'wrong-passphrase-or-corrupt': return 'That passphrase does not open your existing backups. Every backup folder of this Hub uses the same passphrase.';
      case 'confirmation-required':
      case 'stale-preview': return 'The confirmation expired. Nothing was changed.';
      case 'start-failed': return 'The Hub service did not start. Restart the computer, then try again.';
      // The Hub's own sentence says more than the wizard's general one.
      case 'refused':
      case 'bad-request':
      case 'conflict': return error.message;
    }
  }
  return provisionErrorText(error);
}

export const isExpired = (error: unknown): boolean => error instanceof HubAdminError && (error.code === 'stale-preview' || error.code === 'confirmation-required');
export const isSessionGone = (error: unknown): boolean => error instanceof HubAdminError && (error.code === 'no-session' || error.code === 'session-failed');

export function bytesText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export function outcomeText(results: readonly DesktopHubOutcome[], label: (id: string) => string, done: string): { readonly ok: boolean; readonly text: string } {
  const bad = results.filter((r) => r.outcome !== 'ok');
  if (results.length > 0 && bad.length === 0) return { ok: true, text: `${done} (${results.map((r) => label(r.destination)).join(', ')}).` };
  const parts = bad.map((r) => `${label(r.destination)}: ${r.outcome === 'skipped' ? 'skipped' : 'failed'}${r.reason === null ? '' : ` (${r.reason})`}`);
  return { ok: false, text: parts.length > 0 ? `Not everything worked. ${parts.join('; ')}.` : 'Nothing ran.' };
}
