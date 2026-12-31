import { AdminCallError } from '../admin/admin-client.js';
import { EXIT_FAILURE, EXIT_OK, EXIT_USAGE, json, requireElevated, resolveDeps, serviceDataDir, serviceState, tryAdminStatus } from './common.js';
import type { ServiceDeps } from './common.js';

export interface BlobsOptions { confirm?: string; dataDir?: string; installDir?: string }

interface Preview { confirmToken: string; expiresAt: string; consequenceClass: string[]; summary: { files: number; bytes: number; unreferencedForDays: number; moreRemain: boolean } }

/**
 * `dude-devtools-hub blobs cleanup [--confirm <token>]` (32-SS6, Milestone 1090): frees the stored files nothing uses any more. Two steps through the running Hub's
 * admin channel (`blobs.cleanup.preview|apply`): without `--confirm` it prints what would be deleted and a 60-second token, and nothing changes.
 */
export async function runBlobsCleanup(options: BlobsOptions, deps: ServiceDeps = {}): Promise<number> {
  const d = resolveDeps(deps);
  let dataRoot: string;
  try {
    dataRoot = serviceDataDir(options.dataDir, d);
  } catch (error) {
    d.err(`${(error as Error).message}\n`);
    return EXIT_USAGE;
  }
  const state = await serviceState(d);
  if (state !== 'not-installed' && state !== 'unknown') {
    const refused = await requireElevated(d, 'Cleaning up stored files');
    if (refused !== null) return refused;
  }
  if ((await tryAdminStatus(d, dataRoot)) === null) {
    d.err('The Hub is not running. Cleanup is done by the running Hub; start it and run this again.\n');
    return EXIT_FAILURE;
  }
  try {
    if (options.confirm === undefined) {
      const preview = (await d.call(dataRoot, 'blobs.cleanup.preview', {})) as Preview;
      const { files, bytes, unreferencedForDays, moreRemain } = preview.summary;
      d.err([
        'Blob cleanup preview (nothing has been changed)',
        `  consequence: ${preview.consequenceClass.join(', ')}`,
        `  ${files} stored file${files === 1 ? '' : 's'} (${bytes} bytes) that nothing has used for ${unreferencedForDays} days would be permanently deleted.`,
        ...(moreRemain ? ['  More remain: run the cleanup again afterwards.'] : []),
        '  Vault files are stored separately and are not touched. Older backups keep their own copies until they are pruned.',
        '',
      ].join('\n'));
      d.out(`${JSON.stringify({ confirmToken: preview.confirmToken, expiresAt: preview.expiresAt })}\n`);
      d.err('Nothing has been changed. Re-run with --confirm <confirmToken> within 60 seconds to delete these files.\n');
      return EXIT_OK;
    }
    // Deleting many files can outlast the default admin timeout.
    d.out(json(await d.call(dataRoot, 'blobs.cleanup.apply', { confirmToken: options.confirm }, 10 * 60_000)));
    return EXIT_OK;
  } catch (error) {
    if (error instanceof AdminCallError && error.code === 'confirmation-required') {
      d.err('The confirmation is missing, expired or already used. Run "dude-devtools-hub blobs cleanup" again to get a new token.\n');
      return EXIT_FAILURE;
    }
    d.err(`${(error as Error).message}\n`);
    return EXIT_FAILURE;
  }
}
