/**
 * The canvas ink entry (32-SS4, Milestone 992): the canvas ink tool and the shared ink tool state, without the rest of the editor package (Tiptap, KaTeX, pdf.js), so the canvas chunk of the web app
 * imports `@dude-devtools/savesphere-editor/canvas-ink` and pulls in only the small ink-authoring modules the tool reuses.
 */
export * from './canvas-ink/index.js';
export { InkToolState, type BrushedTool, type InkToolSettings } from './ink-authoring/tool-state.js';
export type { InkToolName } from './ink-authoring/classify.js';
