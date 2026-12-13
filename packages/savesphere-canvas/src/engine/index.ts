/**
 * The canvas renderer (PD-233, Milestone 991): browser-DOM code, reached only through the `@dude-devtools/savesphere-canvas/engine` entry so the package root stays DOM-free.
 */
export * from './viewport.js';
export * from './element-painters.js';
export * from './tile-cache.js';
export * from './tile-renderer.js';
export * from './transient-layer.js';
export * from './dom-layer.js';
export * from './gestures.js';
export * from './canvas-view.js';
export * from './bench-scenarios.js';
export * from './text-dom.js';
export * from './overlay-painter.js';
export * from './interaction-bridge.js';
export * from './card-dom.js';
