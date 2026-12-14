import { createNoteDoc, noteToMarkdown } from '@dude-devtools/savesphere-doc';
import { applyMarkdownEdit } from '@dude-devtools/savesphere-doc/markdown-apply';
import { SaveSphereDocSession } from '../../../core/savesphere/doc-session';
import type { SaveSphereDocTransport } from '../../../core/savesphere/savesphere-doc-transport';

/**
 * Writes a type's body template into a NEW note (32-SS5, Milestone 1009; PD-243) through the same document session the editor uses: the note's document is opened, the Markdown is applied to the empty
 * body, the change is flushed to the Hub and acknowledged, and the session is closed. Lazy: it pulls Yjs and the Markdown reader, so only the "New" flow imports it, and only when a template exists.
 * `frontMatter: 'keep'` so a template that starts with `---` stays body text; block IDs in the template are never trusted (`trustBlockIds` off).
 */
/** `not-empty` only with `onlyIfEmpty`: the body had content once the session was synced, so nothing was written. */
export type TemplateApplyResult = 'applied' | 'failed' | 'not-empty';

export interface TemplateApplyOptions {
  /** How long to wait for the Hub's document to be live, and then for the change to be acknowledged. */
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  /** Journal entries (Milestone 1017): write only when the synced body is still empty, checked right before the write, so a template another replica already applied is never applied twice. */
  readonly onlyIfEmpty?: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function applyBodyTemplate(itemId: string, markdown: string, transport: SaveSphereDocTransport, options: TemplateApplyOptions = {}): Promise<TemplateApplyResult> {
  const timeoutMs = options.timeoutMs ?? 8_000;
  const pollMs = options.pollMs ?? 50;
  const doc = createNoteDoc();
  const session = new SaveSphereDocSession({ itemId, doc, transport });
  const until = async (done: () => boolean): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (!done()) {
      if (session.blocked() || Date.now() >= deadline) return false;
      await sleep(pollMs);
    }
    return true;
  };
  try {
    if (!(await until(() => session.synced() && session.writable()))) return 'failed';
    if (options.onlyIfEmpty === true && noteToMarkdown(doc).trim() !== '') return 'not-empty';
    applyMarkdownEdit(doc, '', markdown, { frontMatter: 'keep' });
    session.flush();
    return (await until(() => session.outstanding() === 0)) ? 'applied' : 'failed';
  } catch {
    return 'failed';
  } finally {
    session.destroy();
    doc.destroy();
  }
}
