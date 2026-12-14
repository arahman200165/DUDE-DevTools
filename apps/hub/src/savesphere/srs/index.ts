import type { DocStore } from '../docs/doc-store.js';
import type { NotesServices } from '../index.js';
import { createCardsService } from './cards-service.js';
import type { CardsService } from './cards-service.js';

export * from './cards-service.js';
export * from './replica-cards.js';
export * from './srs-settings.js';

const services = new WeakMap<NotesServices, WeakMap<DocStore, CardsService>>();

/**
 * The flashcard service over a Hub's notes services and its document store (Milestone 1018): it needs the document store (a card's body is a note document), which is built after the notes services, so it is made on
 * first use and kept per pair. The routes and the specs use the same one.
 */
export function cardsServiceOf(notes: NotesServices, docs: DocStore): CardsService {
  let byDocs = services.get(notes);
  if (byDocs === undefined) { byDocs = new WeakMap(); services.set(notes, byDocs); }
  let service = byDocs.get(docs);
  if (service === undefined) {
    service = createCardsService(notes.ctx, { items: notes.items, collections: notes.collections, links: notes.links, itemProperties: notes.structure.itemProperties, docs });
    byDocs.set(docs, service);
  }
  return service;
}
