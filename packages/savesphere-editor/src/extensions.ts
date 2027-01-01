import type { Extensions } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import type * as Y from 'yjs';
import { CONTENT_FIELD } from '@dude-devtools/savesphere-doc';
import { BlockId, type BlockIdOptions } from './block-id.js';
import { Wikilink, type WikilinkOptions } from './wikilink.js';
import { MathBlock } from './math.js';
import { InlineMathPreview } from './inline-math-preview.js';
import { CodeHighlight } from './code-highlight.js';
import { InkBlock, type InkBlockAuthoringOptions } from './ink-block.js';
import { ImageNode, type ImageNodeOptions } from './image.js';
import { ImageFiles, type ImageFilesOptions } from './image-files.js';
import { WikilinkPicker, type WikilinkPickerOptions } from './wikilink-suggest.js';
import { createInkRecognition, type InkRecognitionExtensionOptions } from './ink-recognition-extension.js';

export interface SaveSphereExtensionsOptions {
  /** Bind the editor to this document's `content` fragment. Omit for an unbound (read-only preview or test) editor. */
  document?: Y.Doc;
  /** False: no empty paragraph is added after a last node that is not one, so opening a document writes nothing to it (a guest's editor, PD-274). Default true. */
  trailingNode?: boolean;
  blockId?: Partial<BlockIdOptions>;
  /** How a link by ID gets its title (PD-273), and what it says without one. Omitted, it shows the placeholder. */
  wikilinks?: Partial<WikilinkOptions>;
  /** The `[[` picker. Omitted, typing `[[` is plain text (the Android WebView and read-only previews have no item search). */
  wikilinkPicker?: WikilinkPickerOptions;
  /** How the `image` node gets its bytes (PD-223). Omitted, an image shows its alt text. */
  resolveImageSrc?: ImageNodeOptions['resolveImageSrc'];
  /** Make ink blocks writable (Milestone 970): the shared tool state, `authoring: 'pointer' | 'off'` and the host callbacks. Omitted, ink blocks are view-only. Needs `document`. */
  inkAuthoring?: InkBlockAuthoringOptions;
  /** Paste and drop of image files (Milestone 972): the host validates, uploads and inserts. Omitted, the editor leaves those gestures to the browser. */
  imageFiles?: ImageFilesOptions;
  /**
   * Recognize handwriting at write time (Milestone 973, PD-224): after the pen has been idle in an ink container (2 s by default), a missing or stale recognition record is rebuilt with `recognizer` and written
   * into the document without an undo step. Omitted, nothing is recognized on this device (the Hub's fallback job then fills the record). Needs `document`; never runs on a read-only editor.
   */
  inkRecognition?: InkRecognitionExtensionOptions;
}

/**
 * The SaveSphere editor extension set (PD-163): headings, bullet and ordered lists, nested tasks, tables, code blocks
 * (with a `language` attribute, highlighted by decorations), blockquote, horizontal rule, the bold, italic, strike, code and link
 * marks, wikilinks, block IDs, math (blocks, and `$...$` text drawn inline) and (editor schema version 2, PD-223) the `inkBlock` and `image` atoms. With a document it is bound through Collaboration, so the StarterKit's own
 * undo/redo is off and Yjs provides it (`undo` and `redo` come from the Collaboration extension). Tables are not
 * column-resizable: the resize plugin adds per-column width state that the document model does not carry.
 */
export function createSaveSphereExtensions(options: SaveSphereExtensionsOptions = {}): Extensions {
  const extensions: Extensions = [
    StarterKit.configure({
      ...(options.document ? { undoRedo: false } : {}),
      // The host decides what a click on a link does; the editor never navigates on its own.
      link: { openOnClick: false, autolink: false, linkOnPaste: true },
      ...(options.trailingNode === false ? { trailingNode: false as const } : {}),
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    BlockId.configure(options.blockId ?? {}),
    Wikilink.configure(options.wikilinks ?? {}),
    MathBlock,
    InlineMathPreview,
    CodeHighlight,
    InkBlock.configure({ document: options.document, inkAuthoring: options.inkAuthoring }),
    ImageNode.configure({ document: options.document, resolveImageSrc: options.resolveImageSrc, inkAuthoring: options.inkAuthoring }),
  ];
  if (options.imageFiles) extensions.push(ImageFiles.configure(options.imageFiles));
  if (options.document && options.inkRecognition) extensions.push(createInkRecognition(options.document, options.inkRecognition));
  if (options.wikilinkPicker) extensions.push(WikilinkPicker.configure(options.wikilinkPicker));
  if (options.document) extensions.push(Collaboration.configure({ document: options.document, field: CONTENT_FIELD }));
  return extensions;
}
