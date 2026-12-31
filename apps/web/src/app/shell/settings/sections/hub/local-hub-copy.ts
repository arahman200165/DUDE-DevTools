import { HubAdminError, type LocalHubUpdateResult } from '../../../../core/hub/hub-admin.port';
import { hubErrorText } from './hub-format';

export const MIN_PASSWORD_LENGTH = 12;

export const HUB_UPDATE_WARNING = 'The Hub restarts while it updates, so guests, devices and browsers are disconnected for about a minute.';

export function updateSummaryText(result: LocalHubUpdateResult): string {
  if (result.toVersion === null) return 'The Hub did not report its new version yet. Give it a minute, then check Settings > Environment & Hub.';
  return `The Hub was updated from ${result.fromVersion ?? 'an unknown version'} to ${result.toVersion}.`;
}

const SETUP_COPY: Readonly<Record<string, string>> = {
  'elevation-cancelled': 'The administrator prompt was declined — nothing changed.',
  'not-installed':
    'The DUDE-DevTools Hub is not installed on this computer. Re-run the DUDE-DevTools installer and tick "Also install the DUDE-DevTools Hub", or run DUDE-DevTools-Hub-Setup.exe.',
  'already-bootstrapped':
    'This Hub already has an owner. Sign in on the Hub web page, create a pairing string under Settings › Devices, then paste it under "Connect to a Hub" here.',
  'handoff-missing': 'The one-time setup token did not arrive. Nothing was created. Try again.',
  'handoff-expired': 'The one-time setup token expired before it was used. Nothing was created. Try again.',
  busy: 'Another Hub operation is running. Wait a moment, then try again.',
};

const UPDATE_COPY: Readonly<Record<string, string>> = {
  'elevation-cancelled': 'The administrator prompt was declined — nothing changed.',
  'update-failed': 'The Hub update failed. Check that the Hub is running, then try again.',
  'no-update': 'There is no Hub update to install.',
  'update-storage-failed':
    'The Hub was updated and is running, but SaveSphere storage could not be opened, so SaveSphere is unavailable. Nothing was deleted. Any copy from before the upgrade is in %ProgramData%\\DUDE-DevTools\\Hub\\data\\pre-migration\\savesphere: keep it. To go back, see "Restoring a pre-upgrade copy" in docs/WINDOWS_SETUP.md.',
  'unsupported-in-dev': 'Updating the Hub is only available in an installed DUDE-DevTools build, not a development build.',
  busy: 'Another Hub operation is running. Wait a moment, then try again.',
};

const RECOVER_COPY: Readonly<Record<string, string>> = {
  'not-verified': 'Windows did not confirm it is you, so the password was not changed.',
  'not-trusted': 'This computer is not trusted for owner recovery. Mark it as recovery-trusted under Devices while signed in as the owner.',
  unavailable: 'Owner recovery is not available on this computer right now.',
};

function mapped(copy: Readonly<Record<string, string>>, error: unknown, fallback: string): string {
  if (error instanceof HubAdminError && copy[error.code] !== undefined) return copy[error.code]!;
  return hubErrorText(error, fallback);
}

export const setupErrorText = (error: unknown): string => mapped(SETUP_COPY, error, 'The Hub could not be set up.');
export const updateErrorText = (error: unknown): string => mapped(UPDATE_COPY, error, 'The Hub could not be updated.');
export const recoverErrorText = (error: unknown): string => mapped(RECOVER_COPY, error, 'The owner password could not be reset.');
