/**
 * The seam between the renderer and the interaction controller (PD-233, Milestone 991 part B). `createInteractionHost` is the `InteractionHost` the controller drives (the camera, the transient drag
 * layer, the overlay), and `attachInteraction` routes the view's pointer and key input to the controller and paints its overlay model. Both are thin: the logic lives in the DOM-free
 * `interaction/` folder and is specified there against a fake host.
 */
import type { InteractionController } from '../interaction/controller.js';
import type { InteractionHost, InteractionPointer } from '../interaction/types.js';
import type { Bounds } from '../types.js';
import type { CanvasView } from './canvas-view.js';
import type { PointerSample } from './gestures.js';
import { paintInteractionOverlay } from './overlay-painter.js';

export function createInteractionHost(view: CanvasView): InteractionHost {
  return {
    store: view.store,
    index: view.index,
    zoom: () => view.camera.zoom,
    screenToWorld: (x, y) => view.screenToWorld(x, y),
    visibleBounds: () => view.visibleBounds(),
    panBy: (dx, dy) => view.panBy(dx, dy),
    reveal: (b: Bounds) => view.reveal(b),
    zoomStep: (f) => view.zoomStep(f),
    zoomActual: () => view.zoomTo(1),
    fit: () => view.fit(),
    beginTransient: (ids) => view.beginTransient(ids),
    setTransientTransform: (m) => view.setTransientTransform(m),
    endTransient: () => view.endTransient(),
    invalidateOverlay: () => view.invalidateOverlay(),
    setCursor: (c) => view.setCursor(c),
  };
}

/** A pan-and-pinch sample as the controller's pointer (the modifier keys default to off). */
export function toInteractionPointer(s: PointerSample): InteractionPointer {
  return { type: s.type, id: s.id, kind: s.kind, x: s.x, y: s.y, button: s.button, buttons: s.buttons, time: s.time, shift: s.shift ?? false, mod: s.mod ?? false, alt: s.alt ?? false, ...(s.detail ? { detail: s.detail } : {}) };
}

/**
 * Route the view's input to `controller` and draw its overlay (selection outlines, handles, guides, marquee, a tool's rubber band). Returns the function that detaches. The view keeps pan, zoom and
 * pinch; the controller gets what they leave. Clipboard events are the host component's (they need the browser clipboard and the notices).
 */
export function attachInteraction(view: CanvasView, controller: InteractionController): () => void {
  view.setInteraction({
    pointer: (s) => controller.pointer(toInteractionPointer(s)),
    cancel: () => controller.cancelGesture(),
    key: (e) => controller.keyDown({ key: e.key, code: e.code, mod: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey }),
  });
  view.setOverlayPainter((ctx, cam, dpr, size) => paintInteractionOverlay(ctx, cam, dpr, size, controller.overlayModel(), view.themeColors()));
  return () => {
    view.setInteraction(null);
    view.setOverlayPainter(null);
  };
}
