import type {
  SaveSphereQueryRequest, SaveSphereQueryResult, SaveSphereView, SaveSphereViewCreateRequest, SaveSphereViewEvaluateRequest, SaveSphereViewReorderRequest, SaveSphereViewUpdateRequest, SaveSphereViewsResponse,
} from '@dude-devtools/contracts/hub';

/**
 * The views port (32-SS5, Milestone 1011; PD-246): saved view definitions and the evaluation of a stored or an ad hoc query, over the typed `saveSphere*View*` and `saveSphereEvaluateQuery` api-client methods with
 * the credential taken out (the owner cookie plus CSRF on Hub web). A sibling of `SAVESPHERE_STRUCTURE`, kept under `/savesphere`'s lazy `views/` folder so nothing here reaches the eager bundle (PD-262). Hub web
 * answers, and a desktop through its replica and the owner bridge: every other host rejects with a `SaveSphereError` of kind `unavailable` (a replica evaluates views on its own store and has no editor in this milestone). Every method rejects with a `SaveSphereError`;
 * a refused query rejects with a `QueryRefusedError` that carries the closed issues.
 */
export interface SaveSphereViewsPort {
  readonly kind: 'hub-web' | 'desktop' | 'unavailable';
  readonly available: boolean;
  /** Whether views can be saved, renamed, ordered and deleted here (Hub web: yes; a desktop build without the owner bridge opens them read only). Absent means true. */
  readonly editable?: boolean;
  listViews(): Promise<SaveSphereViewsResponse>;
  createView(body: SaveSphereViewCreateRequest): Promise<SaveSphereView>;
  updateView(id: string, body: SaveSphereViewUpdateRequest): Promise<SaveSphereView>;
  /** A soft delete; answers the view with `deletedAt` set. */
  deleteView(id: string): Promise<SaveSphereView>;
  reorderViews(body: SaveSphereViewReorderRequest): Promise<SaveSphereViewsResponse>;
  /** The stored query, one page. `cursor` is the previous page's `nextCursor`. */
  evaluateView(id: string, body: SaveSphereViewEvaluateRequest): Promise<SaveSphereQueryResult>;
  /** An ad hoc query, one page; nothing is stored. */
  evaluateQuery(body: SaveSphereQueryRequest): Promise<SaveSphereQueryResult>;
}

export const VIEWS_NEED_HUB = 'Views need the Hub: open DUDE-DevTools from your Hub in a browser.';
