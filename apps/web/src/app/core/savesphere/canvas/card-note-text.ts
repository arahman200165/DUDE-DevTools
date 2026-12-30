import { CARD_PREVIEW_LIMITS, clipChars } from '@dude-devtools/savesphere-canvas';

/**
 * The first lines of a note for a card (32-SS4, Milestone 993, PD-234): at most 300 characters, plain text. Two readers feed it: the Hub's merged note state (a Yjs update, decoded in a lazy chunk with the same
 * passage extraction the Hub uses) and the desktop's Markdown rendering of the replica's note. Both are bounded here again, because the source's answer is bounded by the cache but a reader should not hand
 * the cache megabytes either.
 */
const MAX_SCAN_CHARS = 4000;

/** Plain text from the passages of a note, in document order, the blocks joined by a line break. */
export function textFromPassages(passages: readonly { readonly text: string }[]): string {
  const lines: string[] = [];
  let total = 0;
  for (const passage of passages) {
    const text = passage.text.replace(/\s+/g, ' ').trim();
    if (text === '') continue;
    lines.push(text);
    total += text.length;
    if (total >= CARD_PREVIEW_LIMITS.textChars || total >= MAX_SCAN_CHARS) break;
  }
  return clipChars(lines.join('\n'), CARD_PREVIEW_LIMITS.textChars);
}

/** Plain text from a Markdown body: the markers of headings, lists, quotes and fences are dropped, links keep their label, and the whole is cut to 300 characters. */
export function textFromMarkdown(markdown: string): string {
  const lines: string[] = [];
  let total = 0;
  for (const raw of markdown.slice(0, MAX_SCAN_CHARS * 4).split(/\r?\n/)) {
    let line = raw.trim();
    if (line === '' || /^(```|~~~|---+|\*\*\*+|___+)$/.test(line)) continue;
    line = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|~~|`)/g, '')
      .trim();
    if (line === '') continue;
    lines.push(line);
    total += line.length;
    if (total >= CARD_PREVIEW_LIMITS.textChars) break;
  }
  return clipChars(lines.join('\n'), CARD_PREVIEW_LIMITS.textChars);
}

/** The text of a note's merged Yjs state (an update). Loads Yjs and the document package on first use, in their own chunk. A link by ID stores no title (PD-273): `titleFor` gives the one the owner sees. */
export async function textFromNoteState(state: Uint8Array, titleFor?: (itemId: string) => Promise<string | null>): Promise<string> {
  const [Y, doc] = await Promise.all([import('yjs'), import('@dude-devtools/savesphere-doc')]);
  const ydoc = new Y.Doc();
  try {
    Y.applyUpdate(ydoc, state);
    const extracted = doc.extractFromDoc(ydoc);
    if (titleFor === undefined || extracted.links.length === 0) return textFromPassages(extracted.passages);
    const titles = new Map<string, string>();
    for (const id of new Set(extracted.links.map((link) => link.targetItemId))) {
      const title = await titleFor(id);
      if (title !== null) titles.set(id, title);
    }
    return textFromPassages(doc.extractFromDoc(ydoc, { titleOf: (id) => titles.get(id) }).passages);
  } finally {
    ydoc.destroy();
  }
}
