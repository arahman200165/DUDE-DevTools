import type { ImporterPlugin } from '../../import/importer-types.js';
import { SAVESPHERE_IMPORT_ANKI_KIND } from '@dude-devtools/contracts/hub';

/**
 * The Anki package importer plugin (32-SS5, Milestone 1019, PD-250): `.apkg` and `.colpkg` (a ZIP). The kind `anki-apkg` is the first half of the framework's idempotency key and never changes. The package is NOT read by the
 * note pipeline's parse worker: `engine: 'anki'` makes the import run service hand the run to `anki-import.ts`, which runs the worker kind `srs.apkg-import` (the hostile-input reader of `apkg-reader.ts`) and owns the staging,
 * the preview and the commit of decks, cards, media and the review log. `parse` exists only to satisfy the plugin contract.
 */
export const ankiApkgImporter: ImporterPlugin = {
  kind: SAVESPHERE_IMPORT_ANKI_KIND,
  label: 'Anki package',
  accepts: ['zip'],
  engine: 'anki',
  async parse(): Promise<void> {
    throw new Error('The Anki importer is run by its own engine.');
  },
};
