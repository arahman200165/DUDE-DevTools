import { computed, signal, type Signal } from '@angular/core';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { COLLAB_FRAME_SYNC, decodeFrame, encodeFrame } from '@dude-devtools/collab-doc/frames';
import type { SaveSphereDocServerControl } from '@dude-devtools/contracts/hub';
import { INITIAL_SAVE_STATUS, reduceSaveState, type SaveEvent, type SaveStatus } from '@dude-devtools/savesphere/save-state';
import { DOC_UPDATE_CEILING_BYTES, checkUpdateCeiling } from '@dude-devtools/savesphere-doc';
import {
  HUB_UNREACHABLE_ISSUE, LOCAL_UPDATE_TOO_LARGE_ISSUE, issueForDocError, issueForTerminal, toDocErrorCode, type SaveSphereDocIssue,
} from './savesphere-doc-issues';
import type { SaveSphereDocLink, SaveSphereDocLinkDown, SaveSphereDocTransport } from './savesphere-doc-transport';

/**
 * Where the document stands. `connecting`: no live socket yet; `syncing`: the Hub confirmed the open and the state exchange is under way; `live`: in step with
 * the Hub (the only state in which the editor may change the text); `reconnecting`: it was live and the socket is being restored, the Y.Doc keeps its local
 * state and re-syncs; `offline`: the link stopped for good (session expired, Hub transferred, protocol mismatch); `unavailable`: this host has no Hub
 * documents; `refused`: the Hub refused to open this note (gone, no body, too many open).
 */
export type SaveSphereDocConnection = 'connecting' | 'syncing' | 'live' | 'reconnecting' | 'offline' | 'unavailable' | 'refused';

/** Origin of every change that came from the Hub, so it is never echoed back and never counts as an edit. */
const FROM_HUB = Symbol('savesphere-hub');
/** The one channel this session holds on its own socket. */
const CHANNEL = 1;
/** Idle time after the last local change before the changes are sent as one merged update. */
export const DOC_FLUSH_DELAY_MS = 150;

/**
 * A hook that may keep a remote update from being applied for a while (the canvas text editor's `RemoteUpdateHold`, PD-233): while an IME composes, a remote edit at the caret would commit the
 * preedit text twice. `offer` answers true when it holds the update (and will apply it later itself, with the same origin) and false when the session should apply it now.
 */
export interface SaveSphereRemoteHold {
  offer(update: Uint8Array, origin: unknown): boolean;
}

export interface SaveSphereDocSessionOptions {
  readonly itemId: string;
  /** The `doc_id` of a document of the item other than its note body (a `pdf-annotations` layer, Milestone 978). Absent for the note body. */
  readonly docId?: string;
  /** The document the editor is bound to; the session never replaces or destroys it. */
  readonly doc: Y.Doc;
  readonly transport: SaveSphereDocTransport;
  readonly flushDelayMs?: number;
  /** Held remote updates (the canvas): see `SaveSphereRemoteHold`. The note editor and the PDF layer pass none. */
  readonly remoteHold?: SaveSphereRemoteHold;
}

interface Pending {
  readonly update: Uint8Array;
  /** This change's number among the session's local changes. */
  readonly id: number;
}

/** What a future `ack` will cover: every local change up to and including `upTo`. Acks arrive in the order the Hub received the frames. */
interface InFlight {
  readonly upTo: number;
}

const encodeSync = (write: (encoder: encoding.Encoder) => void): Uint8Array => {
  const encoder = encoding.createEncoder();
  write(encoder);
  return encoding.toUint8Array(encoder);
};

/** The Yjs update inside a sync step 2 message (`[varUint type][varUint8Array update]`). */
const stepTwoUpdate = (message: Uint8Array): Uint8Array => {
  const decoder = decoding.createDecoder(message);
  decoding.readVarUint(decoder);
  return decoding.readVarUint8Array(decoder);
};

/**
 * One note's live document over the Hub document socket (PD-158, PD-161, PD-164), for the web editor. The socket protocol, as the Hub speaks it
 * (`apps/hub/src/savesphere/docs/doc-socket.ts`): after `welcome` this session sends `open {channel, item}`; the Hub answers `opened {seq}` and sync step 1;
 * this session answers with step 2 (everything the Hub lacks, which is how edits made before a reconnect reach it) and sends its own step 1, and the Hub's
 * step 2 completes the exchange (`live`). From then on every local change is sent as one sync update frame (changes within a short idle window are merged),
 * the Hub numbers it and answers `ack {seq, duplicate}`; a change over a ceiling is a typed `doc-error`, never a closed socket.
 *
 * **Save state is the PD-164 reducer in `web` mode.** A local change is `edit-committed` (pending upload); an `ack` covers exactly the changes that were sent
 * in the frame it answers, so an edit made while an upload is in flight never reads as saved; losing the link with changes outstanding is `upload-failed`,
 * and the reconnect's step 2 re-uploads them (the session issues the `retry` itself for a link failure; a refused change stays `failed` until the owner
 * discards it, because sending it again would only be refused again). Hub web writes are online-only, so `writable` is false whenever the link is not live.
 *
 * Construct it where the document lives; it holds a socket until `destroy()`.
 */
export class SaveSphereDocSession {
  private readonly itemId: string;
  private readonly docId: string | undefined;
  private readonly doc: Y.Doc;
  private readonly flushDelayMs: number;
  private readonly link: SaveSphereDocLink;
  private readonly remoteHold: SaveSphereRemoteHold | undefined;

  private readonly connectionState = signal<SaveSphereDocConnection>('connecting');
  private readonly issueState = signal<SaveSphereDocIssue | null>(null);
  private readonly statusState = signal<SaveStatus>(INITIAL_SAVE_STATUS);
  private readonly seqState = signal<number | null>(null);
  private readonly syncedState = signal(false);

  /** The newest change number written locally (monotonic for the session). */
  private editCount = 0;
  /** The highest change number an `ack` covered. */
  private ackedUpTo = 0;
  private buffer: Pending[] = [];
  private inFlight: InFlight[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private welcomed = false;
  private opened = false;
  private stepTwo = false;
  /** The link failed with changes outstanding; the next handshake re-uploads them and issues the `retry`. */
  private failedByLink = false;
  private destroyed = false;
  /** The transport reports the durable save state itself (desktop replica), so the web reducer no longer runs. */
  private transportOwnsStatus = false;
  private starting = true;
  private welcomedDuringStart = false;

  readonly connection: Signal<SaveSphereDocConnection> = this.connectionState.asReadonly();
  /** The reason the editor is limited right now, or null. */
  readonly issue: Signal<SaveSphereDocIssue | null> = this.issueState.asReadonly();
  /** The PD-164 state of the body: `pending upload`, `saved to Hub` or `failed` (no `locally saved` on the web). */
  readonly saveStatus: Signal<SaveStatus> = this.statusState.asReadonly();
  /** Local changes the Hub has not acknowledged. */
  readonly outstanding: Signal<number> = computed(() => this.statusState().outstanding);
  /** The newest Hub update number this session knows (from `opened` or an `ack`), or null before the first open. */
  readonly lastAckedSeq: Signal<number | null> = this.seqState.asReadonly();
  /** True once the Hub's state has been applied for the first time: the editor may be built from the document. Stays true across reconnects. */
  readonly synced: Signal<boolean> = this.syncedState.asReadonly();
  /** The editor may change the text: in step with the Hub, and nothing the Hub refused is waiting to be discarded. */
  readonly writable: Signal<boolean> = computed(() => this.connectionState() === 'live' && !(this.issueState()?.blocking ?? false));
  /** The local copy holds a change the Hub refused: discard it (reload the note) to carry on. */
  readonly blocked: Signal<boolean> = computed(() => this.issueState()?.blocking ?? false);

  constructor(options: SaveSphereDocSessionOptions) {
    this.itemId = options.itemId;
    this.docId = options.docId;
    this.doc = options.doc;
    this.flushDelayMs = options.flushDelayMs ?? DOC_FLUSH_DELAY_MS;
    this.remoteHold = options.remoteHold;
    this.doc.on('update', this.onLocalUpdate);
    this.link = options.transport.start({
      welcome: () => (this.starting ? (this.welcomedDuringStart = true) : this.onWelcome()),
      control: (message) => this.onControl(message),
      frame: (data) => this.onFrame(data),
      down: (down) => this.onDown(down),
      saveState: (status) => {
        this.transportOwnsStatus = true;
        this.statusState.set(status);
      },
    });
    this.starting = false;
    // A transport may report `welcome` or a terminal `down` from inside `start`, before it has returned the link.
    if (this.welcomedDuringStart) this.onWelcome();
    const connection = this.connectionState() as SaveSphereDocConnection;
    if (connection === 'offline' || connection === 'unavailable') this.link.stop();
  }

  /** Sends what is waiting now instead of at the end of the idle window. */
  flush(): void {
    this.clearFlushTimer();
    this.sendBuffered();
  }

  /**
   * The owner pressed Retry. A dropped link reconnects at once; a failed save re-opens the channel so the handshake uploads everything again; a refused open
   * is asked for again. A refused change (`blocked`) cannot be retried: discard it instead.
   */
  retry(): void {
    if (this.destroyed || this.blocked()) return;
    const connection = this.connectionState();
    if (connection === 'offline' || connection === 'unavailable') return;
    if (!this.welcomed) {
      this.link.reconnectNow();
      return;
    }
    this.apply({ type: 'retry' });
    this.reopen();
  }

  destroy(): void {
    if (this.destroyed) return;
    if (this.opened && this.stepTwo && !this.blocked()) this.flush();
    this.destroyed = true;
    this.clearFlushTimer();
    this.doc.off('update', this.onLocalUpdate);
    if (this.welcomed) this.link.sendControl({ type: 'close', channel: CHANNEL });
    this.link.stop();
    this.welcomed = false;
    this.opened = false;
  }

  // --- local changes --------------------------------------------------------------------------------------------

  private readonly onLocalUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === FROM_HUB || this.destroyed) return;
    this.editCount += 1;
    this.buffer.push({ update, id: this.editCount });
    this.apply({ type: 'edit-committed' });
    if (this.blocked()) return;
    if (this.flushTimer === null) this.flushTimer = setTimeout(() => this.flush(), this.flushDelayMs);
  };

  private clearFlushTimer(): void {
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  private apply(event: SaveEvent): void {
    if (this.transportOwnsStatus && event.type !== 'upload-failed') return;
    this.statusState.update((status) => reduceSaveState(status, event, 'web'));
  }

  private get live(): boolean {
    return this.welcomed && this.opened && this.stepTwo;
  }

  /** Sends the buffered changes as one merged update (or one by one if the merge would pass the frame ceiling). Nothing is sent while the link is not live. */
  private sendBuffered(): void {
    if (this.destroyed || !this.live || this.blocked() || this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];
    const merged = batch.length === 1 ? batch[0]!.update : Y.mergeUpdates(batch.map((entry) => entry.update));
    if (checkUpdateCeiling(merged, DOC_UPDATE_CEILING_BYTES).ok) {
      this.sendUpdate(merged, batch[batch.length - 1]!.id);
      return;
    }
    for (const [index, entry] of batch.entries()) {
      if (!checkUpdateCeiling(entry.update, DOC_UPDATE_CEILING_BYTES).ok) {
        // One transaction alone is over the frame ceiling: the Hub would refuse it, and a frame over 512 KiB would end the socket. Nothing past it is sent.
        this.refuse(LOCAL_UPDATE_TOO_LARGE_ISSUE);
        this.buffer = batch.slice(index + 1);
        return;
      }
      this.sendUpdate(entry.update, entry.id);
    }
  }

  private sendUpdate(update: Uint8Array, upTo: number): void {
    this.inFlight.push({ upTo });
    this.apply({ type: 'upload-started' });
    this.link.sendFrame(encodeFrame(CHANNEL, COLLAB_FRAME_SYNC, encodeSync((encoder) => syncProtocol.writeUpdate(encoder, update))));
  }

  /** The Hub refused (or would refuse) a change: the save has failed, and the editor waits for the owner to discard it. */
  private refuse(issue: SaveSphereDocIssue): void {
    this.issueState.set(issue);
    this.apply({ type: 'upload-failed' });
  }

  // --- link events ----------------------------------------------------------------------------------------------

  private onWelcome(): void {
    if (this.destroyed) return;
    this.welcomed = true;
    this.inFlight = [];
    this.openChannel();
  }

  private openChannel(): void {
    this.opened = false;
    this.stepTwo = false;
    this.connectionState.set('syncing');
    this.link.sendControl({ type: 'open', channel: CHANNEL, item: this.itemId, ...(this.docId === undefined ? {} : { doc: this.docId }) });
  }

  /** Close and open again: the new handshake sends everything the Hub lacks and resets what an ack would cover. */
  private reopen(): void {
    if (!this.welcomed) return;
    this.link.sendControl({ type: 'close', channel: CHANNEL });
    this.inFlight = [];
    this.openChannel();
  }

  private onControl(message: Exclude<SaveSphereDocServerControl, { type: 'welcome' }>): void {
    if (this.destroyed) return;
    switch (message.type) {
      case 'opened': {
        if (message.channel !== CHANNEL) return;
        this.opened = true;
        this.noteSeq(message.seq);
        // Ours is a step 1 for what this copy lacks; the Hub's own step 1 (already on its way) is answered in onFrame.
        this.link.sendFrame(encodeFrame(CHANNEL, COLLAB_FRAME_SYNC, encodeSync((encoder) => syncProtocol.writeSyncStep1(encoder, this.doc))));
        return;
      }
      case 'ack': {
        if (message.channel !== CHANNEL) return;
        this.noteSeq(message.seq);
        const flight = this.inFlight.shift();
        if (flight === undefined) return;
        const covered = Math.max(0, flight.upTo - this.ackedUpTo);
        this.ackedUpTo = Math.max(this.ackedUpTo, flight.upTo);
        this.apply({ type: 'upload-acked', covered });
        return;
      }
      case 'doc-error': {
        if (message.channel !== CHANNEL) return;
        this.onDocError(toDocErrorCode(message.code));
        return;
      }
      case 'error':
        // The close that follows (4008 for an unsupported protocol) says what happened; nothing else changes.
        return;
    }
  }

  private noteSeq(seq: number): void {
    this.seqState.update((current) => (current === null || seq > current ? seq : current));
  }

  private onDocError(code: ReturnType<typeof toDocErrorCode>): void {
    const issue = issueForDocError(code);
    if (!this.opened) {
      // The open itself was refused: there is nothing on the channel and no frame is waiting for an answer.
      this.issueState.set(issue);
      this.connectionState.set('refused');
      return;
    }
    // A frame that would have been acknowledged was refused instead: it consumes its place in the ack order and covers nothing.
    this.inFlight.shift();
    this.issueState.set(issue);
    this.apply({ type: 'upload-failed' });
    if (code === 'not-found' || code === 'unsupported-type') {
      this.opened = false;
      this.connectionState.set('refused');
    }
  }

  private onFrame(data: Uint8Array): void {
    if (this.destroyed || !this.opened) return;
    const frame = decodeFrame(data);
    if (frame === null || frame.channel !== CHANNEL || frame.kind !== COLLAB_FRAME_SYNC) return;
    try {
      const decoder = decoding.createDecoder(frame.payload);
      const type = decoding.peekVarUint(decoder);
      if (this.remoteHold !== undefined && (type === syncProtocol.messageYjsSyncStep2 || type === syncProtocol.messageYjsUpdate)) {
        // The update is the payload of the message; a hold keeps it and applies it later with the same origin.
        if (this.remoteHold.offer(stepTwoUpdate(frame.payload), FROM_HUB)) {
          if (type === syncProtocol.messageYjsSyncStep2 && !this.stepTwo) this.onSynced();
          return;
        }
      }
      const reply = encoding.createEncoder();
      syncProtocol.readSyncMessage(decoder, reply, this.doc, FROM_HUB);
      if (encoding.length(reply) > 0) this.sendHandshakeReply(encoding.toUint8Array(reply));
      if (type === syncProtocol.messageYjsSyncStep2 && !this.stepTwo) this.onSynced();
    } catch {
      // A malformed message changes nothing; the next sync exchange recovers.
    }
  }

  /**
   * The answer to the Hub's step 1 is a step 2 holding every change the Hub lacks, which includes anything still buffered: those are covered by this
   * frame's ack, so the buffer is dropped and the ack covers everything written so far.
   */
  private sendHandshakeReply(step2: Uint8Array): void {
    if (this.blocked()) return;
    if (!checkUpdateCeiling(stepTwoUpdate(step2), DOC_UPDATE_CEILING_BYTES).ok) {
      // A backlog larger than one frame: the Hub would refuse it, so say so instead of sending it.
      this.refuse(LOCAL_UPDATE_TOO_LARGE_ISSUE);
      return;
    }
    this.clearFlushTimer();
    this.buffer = [];
    if (this.failedByLink) {
      this.failedByLink = false;
      this.apply({ type: 'retry' });
    }
    this.inFlight.push({ upTo: this.editCount });
    this.apply({ type: 'upload-started' });
    this.link.sendFrame(encodeFrame(CHANNEL, COLLAB_FRAME_SYNC, step2));
  }

  private onSynced(): void {
    this.stepTwo = true;
    this.syncedState.set(true);
    this.connectionState.set('live');
    const issue = this.issueState();
    if (issue !== null && !issue.blocking) this.issueState.set(null);
    // Edits written while the handshake ran are not in the step 2 that was already sent.
    if (this.buffer.length > 0) this.flush();
  }

  private onDown(down: SaveSphereDocLinkDown): void {
    if (this.destroyed) return;
    const everWelcomed = this.welcomed || this.syncedState();
    this.welcomed = false;
    this.opened = false;
    this.stepTwo = false;
    this.inFlight = [];
    this.clearFlushTimer();
    if (down.kind === 'retry') {
      this.connectionState.set(everWelcomed ? 'reconnecting' : 'connecting');
      if (!this.blocked()) this.issueState.set(HUB_UNREACHABLE_ISSUE);
    } else {
      this.connectionState.set(down.reason === 'unavailable' ? 'unavailable' : 'offline');
      if (!this.blocked()) this.issueState.set(issueForTerminal(down.reason));
    }
    // Changes the Hub has not confirmed are not saved: say so now, and send them again when the link is back.
    if (this.statusState().outstanding > 0 && this.statusState().state !== 'failed') {
      this.failedByLink = true;
      this.apply({ type: 'upload-failed' });
    } else if (this.statusState().state === 'failed' && !this.blocked()) {
      this.failedByLink = true;
    }
  }
}
