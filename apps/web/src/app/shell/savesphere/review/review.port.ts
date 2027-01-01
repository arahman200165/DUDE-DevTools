import type {
  SaveSphereCardReviewRequest, SaveSphereCardReviewResponse, SaveSphereCardReviewUndoRequest, SaveSphereCardsMakeConfirmRequest, SaveSphereCardsMakePreview, SaveSphereCardsMakeRequest, SaveSphereCardsMakeResponse,
  SaveSphereCardsResetConfirmRequest, SaveSphereCardsResetPreview, SaveSphereCardsResetRequest, SaveSphereCardsResetResponse, SaveSphereCardsResetUndoRequest, SaveSphereCardsResetUndoResponse,
  SaveSphereDeckExportFormat, SaveSphereDecksResponse, SaveSphereQueueResponse, SaveSphereSrsSettings, SaveSphereSrsSettingsUpdate,
} from '@dude-devtools/contracts/hub';

/**
 * The flashcard port (32-SS5, Milestone 1018; PD-250): the decks with their counts, a deck's queue for today, one rating and its undo, "Make flashcards from this note" and "Reset scheduling" (each a preview then a
 * confirm) and the daily limits, over the typed `saveSphere*Card*`, `saveSphereListDecks` and `saveSphereDeckQueue` api-client methods with the credential taken out (the owner cookie plus CSRF on Hub web). A
 * sibling of `SAVESPHERE_JOURNAL_PORT`, kept under `/savesphere`'s lazy `review/` folder so nothing here reaches the eager bundle (PD-262). Hub web answers live; every other host rejects with a `SaveSphereError`
 * of kind `unavailable` (a desktop answers the deck list, the queue and rating from its replica, `desktop-review.adapter.ts`, Milestone 1021). Every method rejects with a `SaveSphereError`.
 */
export interface SaveSphereReviewPort {
  readonly kind: 'hub-web' | 'desktop' | 'unavailable';
  readonly available: boolean;
  /** Whether making cards, resetting scheduling, the deck export and the daily limits exist here (Hub web, and a desktop with the owner bridge from Milestone 1102). Absent means true. */
  readonly canManage?: boolean;
  decks(): Promise<SaveSphereDecksResponse>;
  queue(deckId: string, limit?: number): Promise<SaveSphereQueueResponse>;
  rate(itemId: string, ordinal: number, body: SaveSphereCardReviewRequest): Promise<SaveSphereCardReviewResponse>;
  undoRate(itemId: string, ordinal: number, body: SaveSphereCardReviewUndoRequest): Promise<SaveSphereCardReviewResponse>;
  previewMake(body: SaveSphereCardsMakeRequest): Promise<SaveSphereCardsMakePreview>;
  confirmMake(body: SaveSphereCardsMakeConfirmRequest): Promise<SaveSphereCardsMakeResponse>;
  previewReset(body: SaveSphereCardsResetRequest): Promise<SaveSphereCardsResetPreview>;
  confirmReset(body: SaveSphereCardsResetConfirmRequest): Promise<SaveSphereCardsResetResponse>;
  undoReset(body: SaveSphereCardsResetUndoRequest): Promise<SaveSphereCardsResetUndoResponse>;
  /** A deck (and its sub-decks; every deck without `deckId`) as an Anki package, a Markdown list or a CSV: the file bytes with the Hub's file name and media type (Milestone 1019). */
  exportDeck(options: { format: SaveSphereDeckExportFormat; deckId?: string }): Promise<{ bytes: Uint8Array; fileName: string; mediaType: string }>;
  /** A desktop saves the deck itself, to a file the owner picks (32-SS6, Milestone 1102); false when cancelled. Used instead of `exportDeck` where present. */
  saveDeck?(options: { format: SaveSphereDeckExportFormat; deckId?: string; name: string }): Promise<boolean>;
  settings(): Promise<SaveSphereSrsSettings>;
  updateSettings(body: SaveSphereSrsSettingsUpdate): Promise<SaveSphereSrsSettings>;
}

export const REVIEW_NEEDS_HUB = 'Flashcard review needs the Hub for now: open DUDE-DevTools from your Hub in a browser. Offline review on the desktop and Android comes later.';

export const REVIEW_MANAGE_NEEDS_HUB = 'Making cards from a note, resetting scheduling, exporting a deck and the daily limits need the Hub: open DUDE-DevTools from your Hub in a browser.';
