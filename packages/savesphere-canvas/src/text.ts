/** Text elements: a `Y.XmlFragment` per element (key `f`), edited by a minimal Tiptap instance with the note schema's inline marks. */
import * as Y from 'yjs';

/** Fill an integrated, empty fragment with one `paragraph` per line. A fragment must be integrated into the document before it is filled. */
export function fillFragment(frag: Y.XmlFragment, text: string): void {
  const paras = text.split('\n').map((line) => {
    const p = new Y.XmlElement('paragraph');
    if (line) p.insert(0, [new Y.XmlText(line)]);
    return p;
  });
  frag.insert(0, paras);
}

/** The plain text of a fragment: the text of each top-level paragraph, joined by newlines (marks and other nodes are dropped). */
export function fragmentText(frag: Y.XmlFragment): string {
  const out: string[] = [];
  frag.forEach((n) => {
    if (n instanceof Y.XmlText) out.push(n.toString().replace(/<[^>]*>/g, ''));
    else if (n instanceof Y.XmlElement) {
      let s = '';
      n.forEach((t) => {
        if (t instanceof Y.XmlText) s += t.toString().replace(/<[^>]*>/g, '');
      });
      out.push(s);
    }
  });
  return out.join('\n');
}
