import { signal, type Signal } from '@angular/core';
import * as Y from 'yjs';
import { canvasDocId } from '@dude-devtools/savesphere';
import { CanvasStore, RemoteUpdateHold, type HoldClock } from '@dude-devtools/savesphere-canvas';
import { SaveSphereDocSession, type SaveSphereDocConnection } from '../doc-session';
import type { SaveSphereDocTransport } from '../savesphere-doc-transport';

/** The browser's timers for the remote hold (the portable `RemoteUpdateHold` names no host global). */
export const browserHoldClock: HoldClock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * One canvas item's live document for the web renderer (32-SS4, Milestone 991, PD-233): a `Y.Doc` bound to the `canvas:<itemId>` document over the same document socket the note editor and the PDF
 * annotation layer use (`SaveSphereDocSession` with a `docId`), and a `CanvasStore` over it for the renderer to read and (part B) for the interaction layer to write. Local changes are sent by the
 * session as it does for a note; `writable` says whether the Hub link is live. A `RemoteUpdateHold` sits between the Hub and the document: while a text element is edited and an IME composes, the
 * Hub's updates are kept and applied as one batch after `compositionend` plus a settle delay (the Milestone 966 spike; see `savesphere-canvas`'s `RemoteUpdateHold`). Construct it where the page lives (it
 * holds a socket until `destroy()`) and give the store to a `CanvasView`; destroy the view first.
 */
export class SaveSphereCanvasSession {
  readonly doc = new Y.Doc();
  readonly store: CanvasStore;
  /** Holds the Hub's updates while a text element's IME composes; the text editing binds it to the editor's DOM element. */
  readonly hold: RemoteUpdateHold;
  private readonly heldState = signal(0);
  /** How many of the Hub's updates are being held right now (0 when none). */
  readonly remoteHeld: Signal<number> = this.heldState.asReadonly();
  private readonly session: SaveSphereDocSession;

  constructor(options: { readonly itemId: string; readonly transport: SaveSphereDocTransport }) {
    this.store = new CanvasStore(this.doc);
    this.hold = new RemoteUpdateHold({ clock: browserHoldClock, apply: (update, origin) => Y.applyUpdate(this.doc, update, origin), onChange: (holding, pending) => this.heldState.set(holding ? pending : 0) });
    this.session = new SaveSphereDocSession({ itemId: options.itemId, docId: canvasDocId(options.itemId), doc: this.doc, transport: options.transport, remoteHold: this.hold });
  }

  /** The canvas may be changed: in step with the Hub and nothing the Hub refused is waiting (PD-164). */
  get writable(): Signal<boolean> {
    return this.session.writable;
  }

  /** The PD-164 save state of the canvas ("pending upload", "saved to Hub", "failed"). */
  get saveStatus(): SaveSphereDocSession['saveStatus'] {
    return this.session.saveStatus;
  }

  /** The reason the canvas is limited right now (a refused change, a dropped link), or null. */
  get issue(): SaveSphereDocSession['issue'] {
    return this.session.issue;
  }

  get connection(): Signal<SaveSphereDocConnection> {
    return this.session.connection;
  }

  /** True once the Hub's state has been applied for the first time (an empty canvas is empty only after this). */
  get synced(): Signal<boolean> {
    return this.session.synced;
  }

  destroy(): void {
    this.hold.dispose();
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
