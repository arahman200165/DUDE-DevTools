import type {
  SaveSphereQueryResult, SaveSphereSavedSearch, SaveSphereSavedSearchCreateRequest, SaveSphereSavedSearchEvaluateRequest, SaveSphereSavedSearchReorderRequest, SaveSphereSavedSearchUpdateRequest,
  SaveSphereSavedSearchesResponse, SaveSphereSmartCollection, SaveSphereSmartCollectionCreateRequest, SaveSphereSmartCollectionFreezePreview, SaveSphereSmartCollectionFreezeRequest,
  SaveSphereSmartCollectionFreezeResponse, SaveSphereSmartCollectionFreezeUndoRequest, SaveSphereSmartCollectionFreezeUndoResponse,
} from '@dude-devtools/contracts/hub';

/**
 * The saved-search port (32-SS5, Milestone 1013; PD-246): saved searches, smart collections and the two-step freeze, over the typed `saveSphere*SavedSearch*`, `saveSphereMakeSmartCollection`,
 * `saveSphereSmartCollectionMembers` and `saveSphere*FreezeCollection*` api-client methods with the credential taken out (the owner cookie plus CSRF on Hub web). A sibling of `SAVESPHERE_VIEWS_PORT`,
 * kept under `/savesphere`'s lazy `searches/` folder so nothing here reaches the eager bundle (PD-262). Only Hub web answers: every other host rejects with a `SaveSphereError` of kind `unavailable`
 * (a replica evaluates a saved search on its own store and has no editor in this milestone). Every method rejects with a `SaveSphereError`; a refused query rejects with a `QueryRefusedError`.
 */
export interface SaveSphereSearchesPort {
  readonly kind: 'hub-web' | 'unavailable';
  readonly available: boolean;
  listSearches(): Promise<SaveSphereSavedSearchesResponse>;
  createSearch(body: SaveSphereSavedSearchCreateRequest): Promise<SaveSphereSavedSearch>;
  updateSearch(id: string, body: SaveSphereSavedSearchUpdateRequest): Promise<SaveSphereSavedSearch>;
  /** A soft delete; one that backs a smart collection is refused (`saved-search-in-use`). */
  deleteSearch(id: string): Promise<SaveSphereSavedSearch>;
  reorderSearches(body: SaveSphereSavedSearchReorderRequest): Promise<SaveSphereSavedSearchesResponse>;
  /** The stored query, one page. Send the same `visibleProperties` with every page. */
  evaluateSearch(id: string, body: SaveSphereSavedSearchEvaluateRequest): Promise<SaveSphereQueryResult>;
  makeSmartCollection(id: string, body: SaveSphereSmartCollectionCreateRequest): Promise<SaveSphereSmartCollection>;
  /** The members of a smart collection, evaluated now (at most 5,000 in all). */
  smartMembers(collectionId: string, options: { readonly cursor?: string; readonly pageSize?: number }): Promise<SaveSphereQueryResult>;
  previewFreeze(collectionId: string): Promise<SaveSphereSmartCollectionFreezePreview>;
  freeze(collectionId: string, body: SaveSphereSmartCollectionFreezeRequest): Promise<SaveSphereSmartCollectionFreezeResponse>;
  undoFreeze(collectionId: string, body: SaveSphereSmartCollectionFreezeUndoRequest): Promise<SaveSphereSmartCollectionFreezeUndoResponse>;
}

export const SEARCHES_NEED_HUB = 'Saved searches need the Hub: open DUDE-DevTools from your Hub in a browser.';
