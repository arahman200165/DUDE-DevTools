import type { Signal } from '@angular/core';
import * as Y from 'yjs';
import { canvasDocId } from '@dude-devtools/savesphere';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { SaveSphereDocSession, type SaveSphereDocConnection } from '../doc-session';
import type { SaveSphereDocTransport } from '../savesphere-doc-transport';

/**
 * One canvas item's live document for the web renderer (32-SS4, Milestone 991, PD-233): a `Y.Doc` bound to the `canvas:<itemId>` document over the same document socket the note editor and the PDF
 * annotation layer use (`SaveSphereDocSession` with a `docId`), and a `CanvasStore` over it for the renderer to read. This milestone's canvas page is read-only, so nothing here writes the document: the
 * session only receives, and its connection state says whether the Hub link is live. Milestone 991 part B adds the editing interactions on this same store. Construct it where the page lives (it holds a socket
 * until `destroy()`) and give the store to a `CanvasView`; destroy the view first.
 */
export class SaveSphereCanvasSession {
  readonly doc = new Y.Doc();
  readonly store: CanvasStore;
  private readonly session: SaveSphereDocSession;

  constructor(options: { readonly itemId: string; readonly transport: SaveSphereDocTransport }) {
    this.store = new CanvasStore(this.doc);
    this.session = new SaveSphereDocSession({ itemId: options.itemId, docId: canvasDocId(options.itemId), doc: this.doc, transport: options.transport });
  }

  get connection(): Signal<SaveSphereDocConnection> {
    return this.session.connection;
  }

  /** True once the Hub's state has been applied for the first time (an empty canvas is empty only after this). */
  get synced(): Signal<boolean> {
    return this.session.synced;
  }

  destroy(): void {
    this.session.destroy();
    this.store.dispose();
    this.doc.destroy();
  }
}

/** What the page says for each connection state while the canvas is not live. */
export function canvasConnectionNotice(connection: SaveSphereDocConnection): string | null {
  switch (connection) {
    case 'connecting':
    case 'syncing':
      return 'Connecting to the Hub…';
    case 'reconnecting':
      return 'The Hub link dropped; reconnecting. What is shown may be out of date.';
    case 'offline':
      return 'The Hub link stopped. Reload the page to try again.';
    case 'unavailable':
      return 'Canvases open only where this host has a Hub.';
    case 'refused':
      return 'The Hub did not open this canvas.';
    default:
      return null;
  }
}
