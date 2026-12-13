/**
 * Where a search result opens a canvas (32-SS4, Milestone 994, PD-232): the canvas page at `/savesphere/:itemId/canvas?element=<id>` centres the element and selects it. The query is read strictly, exactly like
 * the PDF viewer's (`pdfJumpFromQuery`): the identifier is 1 to 40 of `A-Za-z0-9_-` or it is ignored (the canvas then just opens fitted). It carries an opaque ID and never any text. The rule is repeated here
 * rather than imported from `@dude-devtools/savesphere-canvas` (`isCanvasElementId`) so the list and search chunks do not pull the canvas package; a spec holds the two in step.
 */
const ELEMENT_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export const isCanvasJumpId = (value: unknown): value is string => typeof value === 'string' && ELEMENT_ID_RE.test(value);

/** The router commands of the canvas page of an item. */
export const canvasRoute = (itemId: string): string[] => ['/savesphere', itemId, 'canvas'];

/** The canvas page URL's query for a jump to one element. */
export const canvasJumpQuery = (elementId: string): Record<string, string> | null => (isCanvasJumpId(elementId) ? { element: elementId } : null);

/** Reads a jump from the canvas page's query: the element ID, or null when absent or not a plain identifier (nothing else is read). */
export function canvasJumpFromQuery(get: (name: string) => string | null): string | null {
  const element = get('element');
  return isCanvasJumpId(element) ? element : null;
}
