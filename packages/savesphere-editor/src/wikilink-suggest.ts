import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import {
  createPickerController, detectTrigger,
  type PickerChoice, type PickerController, type PickerItem, type PickerTrigger, type PickerView,
} from './wikilink-picker.js';

/** Where the caret is, in viewport coordinates, so the host can place its popup under it. */
export interface PickerAnchor {
  readonly left: number;
  readonly top: number;
  readonly bottom: number;
}

export interface WikilinkPickerOptions {
  /** Title typeahead; an empty query should answer the most recent items. The package knows nothing about where items live. */
  searchItems: (query: string) => Promise<readonly PickerItem[]>;
  /** Creates a note titled `title` and returns it, or null when that failed. */
  createNote: (title: string) => Promise<PickerItem | null>;
  /** The popup's state (null when closed) and where the caret is. The host renders it; the editor only owns the keys. */
  onView: (view: PickerView | null, anchor: PickerAnchor | null) => void;
  debounceMs?: number;
}

interface SuggestState {
  readonly trigger: { readonly from: number; readonly to: number; readonly query: string } | null;
  /** Start of a trigger the owner dismissed with Escape; it stays closed until that `[[` is gone. */
  readonly dismissedFrom: number | null;
}

/** What a host drives with the mouse: the editor owns the keys, a click or hover on the host's popup goes through these. */
export interface WikilinkPickerControls {
  choose(index: number): void;
  hover(index: number): void;
}

/** The picker's mouse controls for an editor built with `wikilinkPicker`, or null when it has none. */
export function wikilinkPickerControls(editor: { storage: object }): WikilinkPickerControls | null {
  const storage = (editor.storage as Record<string, unknown>)['wikilinkPicker'] as WikilinkPickerControls | undefined;
  return storage ?? null;
}

export const wikilinkSuggestKey = new PluginKey<SuggestState>('saveSphereWikilinkSuggest');

/** The open `[[query` before the caret in the current text block, with its document range, or null. */
function triggerAt(state: import('@tiptap/pm/state').EditorState): SuggestState['trigger'] {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const parent = $from.parent;
  if (!parent.isTextblock || parent.type.spec.code === true) return null;
  // Every inline node here is one position wide (text characters and the atom wikilink), so string offsets are position offsets.
  const before = parent.textBetween(0, $from.parentOffset, undefined, '￼');
  const found: PickerTrigger | null = detectTrigger(before);
  return found === null ? null : { from: $from.start() + found.offset, to: $from.pos, query: found.query };
}

function anchorOf(view: EditorView, pos: number): PickerAnchor | null {
  try {
    const box = view.coordsAtPos(pos);
    return { left: box.left, top: box.top, bottom: box.bottom };
  } catch {
    return null; // no layout (jsdom, a detached view): the host falls back to the editor's own corner
  }
}

/**
 * The `[[` wikilink picker as a Tiptap extension (Milestone 872). Typing `[[` opens a suggestion state fed by the host's `searchItems`; the extension owns only the
 * keys (arrows, Enter, Tab, Escape) and the insertion, and reports the popup's state through `onView` so the host draws it with its own tokens and roles. A chosen
 * item, or a note created from the typed text, replaces the typed `[[query` with a `wikilink` node (`insertWikilink`). `@tiptap/suggestion` is not a dependency of
 * this repo, so this is a small plugin of our own over the pure controller in `wikilink-picker.ts`.
 */
export const WikilinkPicker = Extension.create<WikilinkPickerOptions>({
  name: 'wikilinkPicker',

  addStorage(): WikilinkPickerControls {
    return { choose: () => undefined, hover: () => undefined };
  },

  addProseMirrorPlugins() {
    const { editor, options, storage } = this;
    let controller: PickerController | null = null;
    let currentView: EditorView | null = null;

    const dismiss = (): void => {
      if (currentView === null) return;
      currentView.dispatch(currentView.state.tr.setMeta(wikilinkSuggestKey, { dismiss: true }));
    };

    const choose = (choice: PickerChoice): void => {
      const trigger = currentView === null ? null : wikilinkSuggestKey.getState(currentView.state)?.trigger ?? null;
      if (trigger === null) return;
      // The link stores the ID alone (PD-273); the title the picker showed is only remembered for drawing.
      editor.storage.wikilink.titles.set(choice.targetItemId, choice.title || 'Untitled');
      editor
        .chain()
        .focus()
        .deleteRange({ from: trigger.from, to: trigger.to })
        .insertWikilink({ targetItemId: choice.targetItemId })
        .run();
    };

    return [
      new Plugin<SuggestState>({
        key: wikilinkSuggestKey,
        state: {
          init: () => ({ trigger: null, dismissedFrom: null }),
          apply(tr, previous, _old, next) {
            if (!tr.docChanged && !tr.selectionSet && tr.getMeta(wikilinkSuggestKey) === undefined) return previous;
            let dismissedFrom = previous.dismissedFrom === null ? null : tr.mapping.map(previous.dismissedFrom);
            const meta = tr.getMeta(wikilinkSuggestKey) as { dismiss?: boolean } | undefined;
            if (meta?.dismiss === true && previous.trigger !== null) dismissedFrom = tr.mapping.map(previous.trigger.from);
            let trigger = triggerAt(next);
            if (trigger !== null && trigger.from === dismissedFrom) trigger = null;
            if (trigger === null && meta?.dismiss !== true) dismissedFrom = null;
            return { trigger, dismissedFrom };
          },
        },
        view(view) {
          currentView = view;
          const created = createPickerController({
            searchItems: options.searchItems,
            createNote: options.createNote,
            debounceMs: options.debounceMs,
            onChoose: choose,
            onDismiss: dismiss,
            onView: (picked) => {
              const trigger = wikilinkSuggestKey.getState(view.state)?.trigger ?? null;
              options.onView(picked, picked === null || trigger === null ? null : anchorOf(view, trigger.from));
            },
          });
          controller = created;
          storage.choose = (index) => created.choose(index);
          storage.hover = (index) => created.hover(index);
          return {
            update(updated) {
              currentView = updated;
              const state = wikilinkSuggestKey.getState(updated.state);
              controller?.update(updated.editable && state?.trigger ? { offset: 0, query: state.trigger.query } : null);
            },
            destroy() {
              storage.choose = () => undefined;
              storage.hover = () => undefined;
              controller?.destroy();
              controller = null;
              currentView = null;
            },
          };
        },
        props: {
          handleKeyDown(_view, event) {
            if (controller === null || !controller.isOpen || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return false;
            return controller.handleKey(event.key);
          },
          handleDOMEvents: {
            blur() {
              controller?.update(null);
              return false;
            },
          },
        },
      }),
    ];
  },
});
