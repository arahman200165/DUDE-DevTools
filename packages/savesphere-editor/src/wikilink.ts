import { InputRule, Node, mergeAttributes } from '@tiptap/core';
import { parseWikilinks } from '@dude-devtools/savesphere';
import { WIKILINK_NODE_NAME } from '@dude-devtools/savesphere-doc';

export interface WikilinkInput {
  /** The item the link points at, once it is known. A link typed as text has none until the Hub resolves it by title. */
  targetItemId?: string | null;
  /** The target title as typed, for a link with no `targetItemId` (the Hub resolves it by title). Ignored when there is an ID: a link by ID stores no title (PD-273). */
  targetText?: string;
  /** One block inside the target item. */
  blockId?: string | null;
  /** An alias the owner typed, shown instead of the target's title. Never a copy of the title. */
  label?: string;
}

export interface WikilinkOptions {
  /**
   * The title of a linked item as THIS viewer may see it; null when the viewer may not (or the item is gone). Asked each time a link by ID without an alias is drawn. Omitted, such a link shows the placeholder.
   */
  resolveTitle?: ((targetItemId: string) => string | null | Promise<string | null>) | undefined;
  /** Shown for a link by ID with no alias while the title is unknown, and for one the viewer may not see. */
  placeholder: string;
}

export interface WikilinkStorage {
  /** The titles this viewer has been told, for drawing and copying. In memory only; never written to the document. */
  titles: Map<string, string>;
}

/** The owner's words for a link whose title is not (yet) known. */
export const LINKED_ITEM_PLACEHOLDER = 'Linked item';
/** A guest host's words for a link to something that was not shared (PD-273). */
export const PRIVATE_ITEM_PLACEHOLDER = 'Private item';
const UNTITLED = 'Untitled';

declare module '@tiptap/core' {
  interface Storage {
    wikilink: WikilinkStorage;
  }
  interface Commands<ReturnType> {
    wikilink: {
      /** Insert a wikilink at the selection. Needs `targetItemId` or `targetText`. */
      insertWikilink: (input: WikilinkInput) => ReturnType;
    };
  }
}

/** `[[Title]]`, `[[Title|label]]`, `[[Title#^blockId]]` just typed: the closing `]]` is the trigger. */
const WIKILINK_TYPED = /\[\[(?:\\.|[^[\]\\\n])+\]\]$/;

interface Attrs { targetItemId: string | null; targetText: string | null; blockId: string | null; label: string }

/** The words a link shows: the typed alias, else the title as typed, else the title the viewer may see, else the placeholder. */
function textOf(attrs: Attrs, titles: ReadonlyMap<string, string>, placeholder: string): string {
  return attrs.label || attrs.targetText || (attrs.targetItemId ? titles.get(attrs.targetItemId) ?? placeholder : '');
}

/** The attributes of the rendered anchor. The alias travels in `data-alias`; the anchor's text is never read back, so a pasted link cannot store a title again. */
function domAttributes(attrs: Attrs): Record<string, string> {
  return {
    'data-wikilink': '',
    'data-target-item-id': attrs.targetItemId ?? '',
    ...(attrs.targetText ? { 'data-target-text': attrs.targetText } : {}),
    ...(attrs.blockId ? { 'data-target-block-id': attrs.blockId } : {}),
    ...(attrs.label ? { 'data-alias': attrs.label } : {}),
    class: 'wikilink',
  };
}

/** Read by the parse rule only: an attribute of the model is never taken from a pasted element's own attribute of the same name. */
const attribute = (value: string | null): { default: string | null; rendered: false; parseHTML: () => null } => ({ default: value, rendered: false, parseHTML: () => null });

/**
 * Inline `[[wikilink]]` node. It links to an item by ID (`targetItemId`, immutable across renames), storing nothing of the target but that ID, an optional block (`blockId`) and an optional typed alias (`label`); the
 * title shown is asked of the host (`resolveTitle`), so a viewer sees only titles they may see. A link typed as text has no ID and keeps the title as typed (`targetText`, resolved by the Hub). It is an atom, so
 * what it shows is never edited in place.
 */
export const Wikilink = Node.create<WikilinkOptions, WikilinkStorage>({
  name: WIKILINK_NODE_NAME,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return { resolveTitle: undefined, placeholder: LINKED_ITEM_PLACEHOLDER };
  },

  addStorage() {
    return { titles: new Map<string, string>() };
  },

  addAttributes() {
    return {
      targetItemId: attribute(null),
      targetText: attribute(null),
      blockId: attribute(null),
      label: attribute(''),
    };
  },

  parseHTML() {
    return [
      {
        tag: 'a[data-wikilink]',
        getAttrs: element => {
          const el = element as HTMLElement;
          const targetItemId = el.getAttribute('data-target-item-id') || null;
          return {
            targetItemId,
            targetText: targetItemId ? null : el.getAttribute('data-target-text') || null,
            blockId: el.getAttribute('data-target-block-id'),
            label: el.getAttribute('data-alias') ?? '',
          };
        },
      },
    ];
  },

  // Serialization is bound when the schema is built, with a storage of its own: the titles the views learn are on the editor's.
  renderHTML({ node, HTMLAttributes }) {
    const attrs = node.attrs as Attrs;
    return ['a', mergeAttributes(HTMLAttributes, domAttributes(attrs)), textOf(attrs, this.editor?.storage.wikilink?.titles ?? this.storage.titles, this.options.placeholder)];
  },

  renderText({ node }) {
    return textOf(node.attrs as Attrs, this.editor?.storage.wikilink?.titles ?? this.storage.titles, this.options.placeholder);
  },

  addNodeView() {
    const options = this.options;
    const titles = this.storage.titles;
    return ({ node }) => {
      const dom = document.createElement('a');
      let current = node;
      let alive = true;

      const draw = (): void => {
        dom.textContent = textOf(current.attrs as Attrs, titles, options.placeholder);
      };
      const learn = (id: string, title: string | null): void => {
        if (title === null) titles.delete(id);
        else titles.set(id, title || UNTITLED);
        if (alive) draw();
      };
      const paint = (): void => {
        const attrs = current.attrs as Attrs;
        for (const name of ['data-target-text', 'data-target-block-id', 'data-alias']) dom.removeAttribute(name);
        for (const [name, value] of Object.entries(domAttributes(attrs))) dom.setAttribute(name, value);
        draw();
        const id = attrs.targetItemId;
        if (!id || attrs.label || attrs.targetText) return;
        const answer = options.resolveTitle?.(id);
        if (answer instanceof Promise) answer.then(title => learn(id, title), () => undefined);
        else if (answer !== undefined) learn(id, answer);
      };

      paint();
      return {
        dom,
        update: next => {
          if (next.type !== current.type) return false;
          current = next;
          paint();
          return true;
        },
        destroy: () => {
          alive = false;
        },
      };
    };
  },

  addCommands() {
    return {
      insertWikilink:
        input =>
        ({ commands }) => {
          const targetItemId = input.targetItemId || null;
          const targetText = targetItemId ? null : input.targetText?.trim() || null;
          if (!targetItemId && !targetText) return false;
          const typed = input.label?.trim() ?? '';
          const label = typed === targetText ? '' : typed;
          return commands.insertContent([
            { type: this.name, attrs: { targetItemId, targetText, blockId: input.blockId || null, label } },
          ]);
        },
    };
  },

  addInputRules() {
    const type = this.type;
    return [
      new InputRule({
        find: WIKILINK_TYPED,
        handler: ({ state, range, match }) => {
          const [token] = parseWikilinks(match[0]);
          // A malformed link (bad block ID, empty title) stays text.
          if (!token || token.start !== 0 || token.end !== match[0].length) return null;
          const label = token.label !== undefined && token.label !== token.title ? token.label : '';
          const node = type.create({ targetItemId: null, targetText: token.title, blockId: token.blockId ?? null, label });
          state.tr.replaceWith(range.from, range.to, node);
        },
      }),
    ];
  },
});
