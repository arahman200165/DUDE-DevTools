import type {
  SaveSphereItemTypeEntry, SaveSpherePropertiesResponse, SaveSpherePropertyCreateRequest, SaveSpherePropertyDef, SaveSpherePropertyDeleteResponse, SaveSpherePropertyKindChangePreview,
  SaveSpherePropertyKindChangePreviewRequest, SaveSpherePropertyKindChangeRequest, SaveSpherePropertyKindChangeResponse, SaveSpherePropertyReorderRequest, SaveSpherePropertyUpdateRequest,
  SaveSphereTypeCreateRequest, SaveSphereTypeDetailResponse, SaveSphereTypeMovePreview, SaveSphereTypeMovePreviewRequest, SaveSphereTypeMoveRequest, SaveSphereTypeMoveResponse,
  SaveSphereTypeReorderRequest, SaveSphereTypeUpdateRequest, SaveSphereTypesResponse,
} from '@dude-devtools/contracts/hub';

/**
 * The structure port (32-SS5, Milestone 1009; PD-243, PD-244): item types, property definitions, the kind-change migration and the move of items between types, over the typed
 * `saveSphere*` api-client methods of Milestone 1007 with the credential taken out (the owner cookie plus CSRF on Hub web). A sibling of `SAVESPHERE` and `SAVESPHERE_VAULT`, kept under `/savesphere`'s
 * lazy types folder so nothing here reaches the eager bundle (PD-262). Only Hub web answers: every other host rejects with a `SaveSphereError` of kind `unavailable`. Every method rejects with a
 * `SaveSphereError` (see `structure-errors.ts`), never a raw client error.
 */
export interface SaveSphereStructurePort {
  readonly kind: 'hub-web' | 'desktop' | 'unavailable';
  readonly available: boolean;
  /** Whether types and properties can be defined and changed here (Hub web: yes; a desktop replica holds them read only, Milestone 1021). Absent means true. */
  readonly editable?: boolean;
  listTypes(): Promise<SaveSphereTypesResponse>;
  getType(id: string): Promise<SaveSphereTypeDetailResponse>;
  createType(body: SaveSphereTypeCreateRequest): Promise<SaveSphereItemTypeEntry>;
  updateType(id: string, body: SaveSphereTypeUpdateRequest): Promise<SaveSphereItemTypeEntry>;
  deleteType(id: string): Promise<SaveSphereItemTypeEntry>;
  reorderTypes(body: SaveSphereTypeReorderRequest): Promise<SaveSphereTypesResponse>;
  /** Two-step move, step one: writes nothing. */
  typeMovePreview(fromTypeId: string, body: SaveSphereTypeMovePreviewRequest): Promise<SaveSphereTypeMovePreview>;
  /** Step two: the SAME selection plus the preview's single-use token. */
  typeMove(fromTypeId: string, body: SaveSphereTypeMoveRequest): Promise<SaveSphereTypeMoveResponse>;
  listProperties(typeId: string): Promise<SaveSpherePropertiesResponse>;
  createProperty(body: SaveSpherePropertyCreateRequest): Promise<SaveSpherePropertyDef>;
  updateProperty(id: string, body: SaveSpherePropertyUpdateRequest): Promise<SaveSpherePropertyDef>;
  deleteProperty(id: string): Promise<SaveSpherePropertyDeleteResponse>;
  reorderProperties(body: SaveSpherePropertyReorderRequest): Promise<SaveSpherePropertiesResponse>;
  /** Two-step kind change, step one: writes nothing. */
  kindChangePreview(id: string, body: SaveSpherePropertyKindChangePreviewRequest): Promise<SaveSpherePropertyKindChangePreview>;
  /** Step two: the SAME body plus the preview's single-use token. */
  kindChange(id: string, body: SaveSpherePropertyKindChangeRequest): Promise<SaveSpherePropertyKindChangeResponse>;
}

export const STRUCTURE_NEEDS_HUB = 'Types and properties need the Hub: open DUDE-DevTools from your Hub in a browser.';
