import type {
  SaveSphereItemComputedResponse, SaveSphereItemPropertiesPatchRequest, SaveSphereItemPropertiesResponse, SaveSphereItemPropertiesWriteResponse, SaveSpherePropertyBulkSetPreview, SaveSpherePropertyBulkSetPreviewRequest,
} from '@dude-devtools/contracts/hub';

/**
 * The item property port (32-SS5, Milestone 1010; PD-244): one item's stored property values and the write of them, over the typed `saveSphereGetItemProperties` and `saveSphereUpdateItemProperties`
 * methods of Milestone 1007 with the credential taken out (the owner cookie plus CSRF on Hub web). A sibling of `SAVESPHERE_STRUCTURE`, kept under `/savesphere`'s lazy `properties/` folder so nothing here
 * reaches the eager bundle (PD-262). Only Hub web answers; every other host rejects with a `SaveSphereError` of kind `unavailable`. Every method rejects with a `SaveSphereError`, never a raw client error.
 */
export interface SaveSphereItemPropertiesPort {
  readonly kind: 'hub-web' | 'desktop' | 'unavailable';
  readonly available: boolean;
  /** The stored values of the item's type, and the read-only `source_meta` block. A formula or rollup is not here: it is computed where it is read (PD-245). */
  getItemProperties(itemId: string): Promise<SaveSphereItemPropertiesResponse>;
  /** Sets or clears values (`null` clears), each at the revision the editor saw; the Hub merges a stale one and says so in the result. All or nothing. */
  updateItemProperties(itemId: string, body: SaveSphereItemPropertiesPatchRequest): Promise<SaveSphereItemPropertiesWriteResponse>;
  /** Every formula and rollup of the item's type as the Hub works it out (Milestone 1097): used for a value past this page's read budget. Absent where there is no Hub route. */
  getItemComputed?(itemId: string): Promise<SaveSphereItemComputedResponse>;
  /** The live items that link to an item through a relation property (a reverse rollup, Milestone 1097). Desktop only: on Hub web the Hub works such a value out. */
  listReferrers?(itemId: string, relationPropertyId: string): Promise<readonly string[]>;
  /** What setting one value on a selection would change, computed by the Hub. Absent where there is no Hub route (a desktop replica): the caller reads each item instead. */
  previewBulkSet?(propertyId: string, body: SaveSpherePropertyBulkSetPreviewRequest): Promise<SaveSpherePropertyBulkSetPreview>;
}

export const ITEM_PROPERTIES_NEED_HUB = 'Properties need the Hub: open DUDE-DevTools from your Hub in a browser.';
