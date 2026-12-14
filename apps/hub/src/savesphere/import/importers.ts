import { createImporterRegistry } from './importer-registry.js';
import type { ImporterPlugin } from './importer-types.js';
import { bookmarksImporter } from './importers/bookmarks/bookmarks-importer.js';
import { enexImporter } from './importers/enex/enex-importer.js';
import { folderImporter } from './importers/folder/folder-importer.js';
import { instagramImporter } from './importers/instagram/instagram-importer.js';
import { mboxEmlImporter } from './importers/mbox-eml/mbox-eml-importer.js';
import { onenoteImporter } from './importers/onenote/onenote-importer.js';
import { samsungNotesImporter } from './importers/samsung-notes/samsung-notes-importer.js';
import { teamsImporter } from './importers/teams/teams-importer.js';
import { tiktokImporter } from './importers/tiktok/tiktok-importer.js';
import { whatsappImporter } from './importers/whatsapp/whatsapp-importer.js';
import { ankiApkgImporter } from '../srs/anki/anki-importer.js';

/**
 * The importers this Hub ships (32-SS3, PD-197). Milestone 912 built the framework; Milestone 914 registers Evernote ENEX, browser bookmarks (Netscape HTML) and folders of files and Markdown (each in its own
 * directory under `importers/`); Milestone 915 adds mbox and eml (`mbox-eml`) and WhatsApp chat exports (`whatsapp`); Milestone 916 adds the Instagram (`instagram`) and TikTok (`tiktok`) JSON archives (TikTok short links are resolved by the throttled `import.resolve-links` job after the commit); Milestone 917 adds the Samsung Notes PDF importer (`samsung-notes-pdf`: one `file` item per PDF, its text made after the commit by the `capture.extract-text` job); Milestone 918 adds OneNote (`onenote`, read through Microsoft Graph, never uploaded: `uploadable: false`) and Teams (`teams`, a personal account's data export or a work account's self-chat through Graph). Registration order is the
 * order the screen lists them. The DUDE-DevTools-format import of 32-SS2 (`import-service.ts`) is NOT an importer of this list: it restores a library with its ids and Yjs states and keeps its own routes.
 */
export const PRODUCTION_IMPORTERS: readonly ImporterPlugin[] = [enexImporter, bookmarksImporter, folderImporter, mboxEmlImporter, whatsappImporter, instagramImporter, tiktokImporter, samsungNotesImporter, onenoteImporter, teamsImporter];

/**
 * The registry the Hub's staging routes and the production parse worker use: the note importers above plus the Anki package importer (Milestone 1019, `anki-apkg`, `engine: 'anki'`). The Anki importer produces decks,
 * cards, media and a review log rather than notes, bookmarks and files, so it is read and committed by its own engine (`srs/anki/anki-import.ts`) and is NOT in `PRODUCTION_IMPORTERS`, whose list the note-pipeline
 * suites and the per-importer fixtures iterate; its own specs are `srs/anki/anki-import.spec.ts` and `anki-roundtrip.spec.ts`.
 */
export const defaultImporterRegistry = createImporterRegistry([...PRODUCTION_IMPORTERS, ankiApkgImporter]);
