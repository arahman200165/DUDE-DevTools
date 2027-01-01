import type { ReplicaDocIo } from '../replica-doc-applier';
import { replicaDocWritten } from '../replica-doc-written';
import type { IncomingDocs } from './mirror-incoming';

/** The origin the mirror's forward edits carry in the local document. */
export const MIRROR_EDIT_ORIGIN = 'savesphere:mirror';

/**
 * The document side of the incoming mirror over the desktop replica (32-SS3, Milestone 920): LAZY like the payload builder (Yjs and the Markdown packages load on first use, in their own chunk). A note
 * is rebuilt from the replica's bytes (`ReplicaDocApplier`, no repair), the Markdown is applied with `applyMarkdownEdit` (a block-level LCS plus a text diff: only the changed blocks are touched, every
 * block keeps its ID) and the applier appends each transaction to the replica, with the derived passages, exactly as the editor's edits are. `applyBody` resolves only after every append was answered
 * and rejects when one was refused, so the runner never journals a change the replica does not hold.
 */
export function replicaIncomingDocs(io: () => ReplicaDocIo | undefined): IncomingDocs {
  const open = async (itemId: string) => {
    const bridge = io();
    if (bridge === undefined) throw new Error('unavailable');
    const [{ ReplicaDocApplier }, markdown, apply] = await Promise.all([import('../replica-doc-applier'), import('@dude-devtools/savesphere-doc/markdown'), import('@dude-devtools/savesphere-doc/markdown-apply')]);
    let failed = false;
    const applier = await ReplicaDocApplier.open(bridge, itemId, { repair: false, events: { remote: () => undefined, saved: () => undefined, failed: () => { failed = true; } } });
    return { applier, failed: () => failed, noteToMarkdown: markdown.noteToMarkdown, applyMarkdownEdit: apply.applyMarkdownEdit };
  };
  return {
    async readBody(itemId) {
      const { applier, noteToMarkdown } = await open(itemId);
      try { return noteToMarkdown(applier.doc, { titleOf: await applier.linkTitles() }); } finally { applier.dispose(); }
    },
    async applyBody(itemId, body, options) {
      const { applier, failed, noteToMarkdown, applyMarkdownEdit } = await open(itemId);
      try {
        // The same titles on both sides, so a link by ID that was not edited stays a link by ID.
        const titleOf = await applier.linkTitles();
        applyMarkdownEdit(applier.doc, noteToMarkdown(applier.doc, { titleOf }), body, { trustBlockIds: options.trustBlockIds, origin: MIRROR_EDIT_ORIGIN, titleOf });
        await applier.idle();
        if (failed()) throw new Error('append-failed');
        replicaDocWritten(itemId);
      } finally { applier.dispose(); }
    },
  };
}
