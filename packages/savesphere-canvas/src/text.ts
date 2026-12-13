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

/** The characters of a text node without its mark tags. `XmlText.toString()` wraps marked runs in tags, so this reads the delta instead of stripping `<...>` (which also ate a literal "<" typed by the user, and is quadratic on `<<<<...`). */
function plainText(text: Y.XmlText): string {
  let s = '';
  for (const op of text.toDelta() as { insert?: unknown }[]) if (typeof op.insert === 'string') s += op.insert;
  return s;
}

/** The plain text of a fragment: the text of each top-level paragraph, joined by newlines (marks and other nodes are dropped). */
export function fragmentText(frag: Y.XmlFragment): string {
  const out: string[] = [];
  frag.forEach((n) => {
    if (n instanceof Y.XmlText) out.push(plainText(n));
    else if (n instanceof Y.XmlElement) {
      let s = '';
      n.forEach((t) => {
        if (t instanceof Y.XmlText) s += plainText(t);
      });
      out.push(s);
    }
  });
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------------- formatted runs (copy and paste)

/** One run of text with the inline marks the canvas text editor knows (the note schema's: bold, italic, strike, code and link). */
export interface TextRun {
  t: string;
  bold?: true;
  italic?: true;
  strike?: true;
  code?: true;
  /** An `http:`, `https:` or `mailto:` address. */
  link?: string;
}

/** Paragraphs of runs: the portable form of a text element's content. */
export type RichText = readonly (readonly TextRun[])[];

const MARK_NAMES = ['bold', 'italic', 'strike', 'code'] as const;

/** Fill an integrated, empty fragment from paragraphs of formatted runs. Like `fillFragment`, the fragment must already be part of the document. */
export function fillFragmentRuns(frag: Y.XmlFragment, paragraphs: RichText): void {
  const texts: (Y.XmlText | undefined)[] = [];
  const paras = paragraphs.map((runs) => {
    const p = new Y.XmlElement('paragraph');
    if (runs.some((r) => r.t !== '')) {
      const xt = new Y.XmlText();
      texts.push(xt);
      p.insert(0, [xt]);
    } else texts.push(undefined);
    return p;
  });
  frag.insert(0, paras);
  paragraphs.forEach((runs, i) => {
    const xt = texts[i];
    if (!xt) return;
    let at = 0;
    for (const run of runs) {
      if (run.t === '') continue;
      const attrs: Record<string, unknown> = {};
      for (const m of MARK_NAMES) if (run[m]) attrs[m] = {};
      if (run.link) attrs.link = { href: run.link };
      xt.insert(at, run.t, attrs);
      at += run.t.length;
    }
  });
}

/** The formatted runs of a fragment: one array per top-level paragraph. Marks outside the canvas set are dropped. */
export function fragmentRuns(frag: Y.XmlFragment): TextRun[][] {
  const out: TextRun[][] = [];
  frag.forEach((n) => {
    const runs: TextRun[] = [];
    const take = (xt: Y.XmlText): void => {
      for (const op of xt.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[]) {
        if (typeof op.insert !== 'string' || op.insert === '') continue;
        const run: TextRun = { t: op.insert };
        const a = op.attributes;
        if (a) {
          for (const m of MARK_NAMES) if (m in a) run[m] = true;
          const link = a.link as { href?: unknown } | undefined;
          if (link && typeof link.href === 'string') run.link = link.href;
        }
        runs.push(run);
      }
    };
    if (n instanceof Y.XmlText) take(n);
    else if (n instanceof Y.XmlElement) n.forEach((t) => (t instanceof Y.XmlText ? take(t) : undefined));
    out.push(runs);
  });
  return out;
}
