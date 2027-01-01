import type { Migration } from '@dude-devtools/sqlite-store';
import { saveSphereMigration0001 } from './0001-platform.js';
import { saveSphereMigration0002 } from './0002-blobs.js';
import { saveSphereMigration0003 } from './0003-queue.js';
import { saveSphereMigration0004 } from './0004-ingest-tokens.js';
import { saveSphereMigration0005 } from './0005-uploads.js';
import { saveSphereMigration0006 } from './0006-notes-core.js';
import { saveSphereMigration0007 } from './0007-notes-sync.js';
import { saveSphereMigration0008 } from './0008-documents.js';
import { saveSphereMigration0009 } from './0009-attachments.js';
import { saveSphereMigration0010 } from './0010-search.js';
import { saveSphereMigration0011 } from './0011-history.js';
import { saveSphereMigration0012 } from './0012-vault.js';
import { saveSphereMigration0013 } from './0013-export.js';
import { saveSphereMigration0014 } from './0014-import.js';
import { saveSphereMigration0015 } from './0015-capture-items.js';
import { saveSphereMigration0016 } from './0016-capture.js';
import { saveSphereMigration0017 } from './0017-archive-error.js';
import { saveSphereMigration0018 } from './0018-inbox-replica.js';
import { saveSphereMigration0019 } from './0019-mail-threads.js';
import { saveSphereMigration0020 } from './0020-mail-connections.js';
import { saveSphereMigration0021 } from './0021-mail-graph.js';
import { saveSphereMigration0022 } from './0022-mail-imap.js';
import { saveSphereMigration0023 } from './0023-capture-versions.js';
import { saveSphereMigration0024 } from './0024-import-framework.js';
import { saveSphereMigration0025 } from './0025-import-graph.js';
import { saveSphereMigration0026 } from './0026-document-kinds.js';
import { saveSphereMigration0027 } from './0027-annotation-layers-recognition.js';
import { saveSphereMigration0028 } from './0028-structure.js';
import { saveSphereMigration0029 } from './0029-computed-values.js';
import { saveSphereMigration0030 } from './0030-smart-collection-freeze.js';
import { saveSphereMigration0031 } from './0031-task-completions.js';
import { saveSphereMigration0032 } from './0032-reminders.js';
import { saveSphereMigration0033 } from './0033-cards.js';
import { saveSphereMigration0034 } from './0034-ai-ledger.js';
import { saveSphereMigration0035 } from './0035-organize.js';
import { saveSphereMigration0036 } from './0036-copilot-threads.js';
import { saveSphereMigration0037 } from './0037-summaries.js';
import { saveSphereMigration0038 } from './0038-resurface.js';
import { saveSphereMigration0039 } from './0039-sharing.js';
import { saveSphereMigration0040 } from './0040-linked-titles.js';
import { saveSphereMigration0041 } from './0041-former-titles.js';
import { saveSphereMigration0042 } from './0042-public-links.js';
import { saveSphereMigration0043 } from './0043-public-link-items.js';
import { saveSphereMigration0044 } from './0044-guest-writes.js';
import { saveSphereMigration0045 } from './0045-guest-changes.js';
import { saveSphereMigration0046 } from './0046-comments.js';
import { saveSphereMigration0047 } from './0047-guest-provenance.js';
import { saveSphereMigration0048 } from './0048-guest-doc-usage.js';
import { saveSphereMigration0049 } from './0049-replica-marks.js';
import { saveSphereMigration0050 } from './0050-feed-compaction.js';
import { saveSphereMigration0051 } from './0051-vault-files.js';
import { saveSphereMigration0052 } from './0052-last-opened.js';
import { saveSphereMigration0053 } from './0053-reverse-rollups.js';

/** The `savesphere.db` sequence. Append only; never edit a shipped migration. Independent of `HUB_MIGRATIONS`. */
export const SAVESPHERE_MIGRATIONS: readonly Migration[] = [
  saveSphereMigration0001,
  saveSphereMigration0002,
  saveSphereMigration0003,
  saveSphereMigration0004,
  saveSphereMigration0005,
  saveSphereMigration0006,
  saveSphereMigration0007,
  saveSphereMigration0008,
  saveSphereMigration0009,
  saveSphereMigration0010,
  saveSphereMigration0011,
  saveSphereMigration0012,
  saveSphereMigration0013,
  saveSphereMigration0014,
  saveSphereMigration0015,
  saveSphereMigration0016,
  saveSphereMigration0017,
  saveSphereMigration0018,
  saveSphereMigration0019,
  saveSphereMigration0020,
  saveSphereMigration0021,
  saveSphereMigration0022,
  saveSphereMigration0023,
  saveSphereMigration0024,
  saveSphereMigration0025,
  saveSphereMigration0026,
  saveSphereMigration0027,
  saveSphereMigration0028,
  saveSphereMigration0029,
  saveSphereMigration0030,
  saveSphereMigration0031,
  saveSphereMigration0032,
  saveSphereMigration0033,
  saveSphereMigration0034,
  saveSphereMigration0035,
  saveSphereMigration0036,
  saveSphereMigration0037,
  saveSphereMigration0038,
  saveSphereMigration0039,
  saveSphereMigration0040,
  saveSphereMigration0041,
  saveSphereMigration0042,
  saveSphereMigration0043,
  saveSphereMigration0044,
  saveSphereMigration0045,
  saveSphereMigration0046,
  saveSphereMigration0047,
  saveSphereMigration0048,
  saveSphereMigration0049,
  saveSphereMigration0050,
  saveSphereMigration0051,
  saveSphereMigration0052,
  saveSphereMigration0053,
];
