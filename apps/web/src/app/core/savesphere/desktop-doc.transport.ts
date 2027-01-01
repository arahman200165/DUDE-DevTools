import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import { COLLAB_FRAME_SYNC, decodeFrame, encodeFrame } from '@dude-devtools/collab-doc/frames';
import type { SaveSphereDocErrorCode } from '@dude-devtools/contracts/hub';
import type { DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SaveSphereLocalChange, SaveSphereLocalItemSave } from '@dude-devtools/contracts';
import { ReplicaDocApplier, canvasDocIdOf, isPdfAnnotationsDocId, type ReplicaApplyFailure, type ReplicaDocIo } from './replica-doc-applier';
import { onReplicaDocWritten } from './replica-doc-written';
import type { SaveSphereDocLink, SaveSphereDocLinkControl, SaveSphereDocLinkEvents, SaveSphereDocTransport } from './savesphere-doc-transport';
import { saveStatusFromReplica } from './savesphere-replica-map';

export interface DesktopDocTransportDeps {
  /** Looked up per call (the bridge may appear after preload). */
  readonly bridge: () => DesktopSaveSphereBridge | undefined;
}

const sync = (write: (encoder: encoding.Encoder) => void): Uint8Array => {
  const encoder = encoding.createEncoder();
  write(encoder);
  return encoding.toUint8Array(encoder);
};

const FAILURE_CODE: Readonly<Record<ReplicaApplyFailure, SaveSphereDocErrorCode>> = { 'update-too-large': 'update-too-large', unavailable: 'unavailable' };

/**
 * The editor's document link on the desktop (Milestone 878): it speaks the same `SaveSphereDocLink` protocol as the Hub socket, so `SaveSphereDocSession` and the
 * Milestone 871 editor run unchanged, but the other end is this device's replica over IPC instead of the Hub. It plays the Hub's part for one channel: `open` builds a
 * `ReplicaDocApplier` (a `Y.Doc` from the replica's opaque snapshot, updates and pending edits, with the PD-162 repair for a note that is not in the trash), answers with
 * `opened` and sync step 1, answers the session's step 1 with the difference as step 2, applies the session's step 2 and update frames to that copy, appends what changed
 * to the replica (with the derived passages and links) and acknowledges each frame once, in order, after the append (a frame that changed nothing is a `duplicate`).
 * The link is always up: a desktop edits offline, so the session is `live` as soon as the copy is built.
 *
 * The replica's own changes reach the editor too: when the Agent stores updates the Hub changed (`changed` with `source: 'sync'` naming this note) the copy is re-read,
 * the new part is relayed as an update frame and the derived data is replaced. The per-item save state (`locally saved`, `pending upload`, `saved to Hub`, `failed`) is
 * reported through `events.saveState` after every append and whenever a sync or outbox change arrives, which makes the session show it instead of deriving one from acks.
 */
export function createDesktopDocTransport(deps: DesktopDocTransportDeps): SaveSphereDocTransport {
  return { start: (events) => new DesktopDocLink(deps, events) };
}

class DesktopDocLink implements SaveSphereDocLink {
  private channel = 1;
  private applier: ReplicaDocApplier | null = null;
  private opening = 0;
  private seq = 0;
  private stopped = false;
  private unsubscribe: (() => void) | null = null;
  private frames: Promise<unknown> = Promise.resolve();
  private reading = false;
  private rereadAgain = false;
  private failed = false;

  constructor(private readonly deps: DesktopDocTransportDeps, private readonly events: SaveSphereDocLinkEvents) {
    // The replica is local: there is nothing to dial. The session handles a welcome reported from inside `start`.
    events.welcome();
  }

  sendControl(message: SaveSphereDocLinkControl): void {
    if (this.stopped) return;
    if (message.type === 'open') {
      this.channel = message.channel;
      // The replica opens an item's note body, its canvas (`canvas:<itemId>` of the same item, Milestone 994) and the annotation layer of one of its PDFs (Milestone 1104; the Agent checks the
      // attachment is the item's). A canvas id of another item and any other document id are refused here rather than opened as the wrong document (Milestone 978).
      if (message.doc !== undefined && message.doc !== canvasDocIdOf(message.item) && !isPdfAnnotationsDocId(message.doc)) {
        this.refuseOpen(message.channel, 'unavailable');
        return;
      }
      void this.open(message.item, message.doc);
    } else {
      this.close();
    }
  }

  sendFrame(data: Uint8Array): void {
    if (this.stopped) return;
    // Frames are handled one at a time so acknowledgements leave in the order the frames arrived.
    // The copy is taken now: the session flushes its last changes and then stops the link at once, and they must still be stored.
    const applier = this.applier;
    this.frames = this.frames.then(() => this.receive(applier, data)).catch(() => undefined);
  }

  reconnectNow(): void {
    // Nothing to reconnect: the link to the replica never drops.
  }

  stop(): void {
    this.stopped = true;
    this.close();
  }

  // ---- open and close ---------------------------------------------------------------------------------------------------------------------------------

  private async open(itemId: string, docId?: string): Promise<void> {
    this.close();
    const ticket = ++this.opening;
    const bridge = this.deps.bridge();
    if (bridge === undefined) {
      this.events.down({ kind: 'terminal', reason: 'unavailable' });
      return;
    }
    const channel = this.channel;
    try {
      const item = await bridge.getItem({ itemId });
      if (ticket !== this.opening || this.stopped) return;
      if (!item.ok) return this.refuseOpen(channel, 'unavailable');
      if (item.result === null) return this.refuseOpen(channel, 'not-found');
      // A canvas document belongs to a canvas item (never a note, whose id with a canvas card is not this document) and a note body to a note or bookmark.
      // An annotation layer belongs to whatever item holds the PDF.
      if (!isPdfAnnotationsDocId(docId) && (docId === undefined ? item.result.type !== 'note' && item.result.type !== 'bookmark' : item.result.type !== 'canvas')) return this.refuseOpen(channel, 'unsupported-type');
      const io: ReplicaDocIo = bridge;
      const applier = await ReplicaDocApplier.open(io, itemId, {
        // A trashed note is shown and never touched (PD-162 note: the repair would read as an edit to a deleted item). A canvas has no block-ID repair.
        repair: item.result.trashedAt === null,
        ...(docId === undefined ? {} : { docId }),
        events: {
          remote: (update) => this.relay(update),
          saved: (save) => this.reportSave(save),
          failed: (code) => this.reportFailure(code),
        },
      });
      if (ticket !== this.opening || this.stopped) {
        applier.dispose();
        return;
      }
      this.applier = applier;
      this.seq = applier.lastSeq;
      this.failed = false;
      const offChanged = bridge.onChanged((change) => this.onChanged(change));
      // The replica reports this window's own appends as local, so a write made beside the editor (an incoming Markdown mirror edit) is told here.
      const offWritten = onReplicaDocWritten((written) => {
        if (written === this.applier?.itemId) void this.reread();
      });
      this.unsubscribe = () => {
        offChanged();
        offWritten();
      };
      this.events.control({ type: 'opened', channel, item: itemId, ...(docId === undefined ? {} : { doc: docId }), seq: this.seq });
      this.events.frame(encodeFrame(channel, COLLAB_FRAME_SYNC, sync((encoder) => syncProtocol.writeSyncStep1(encoder, applier.doc))));
      void this.refreshSave();
    } catch {
      if (ticket === this.opening && !this.stopped) this.refuseOpen(channel, 'unavailable');
    }
  }

  private refuseOpen(channel: number, code: SaveSphereDocErrorCode): void {
    this.events.control({ type: 'doc-error', channel, code });
  }

  private close(): void {
    this.opening += 1;
    this.unsubscribe?.();
    this.unsubscribe = null;
    const applier = this.applier;
    this.applier = null;
    // Frames already received are still applied and appended before the copy is dropped.
    if (applier !== null) void this.frames.then(() => applier.idle()).then(() => applier.dispose());
  }

  // ---- frames from the session ------------------------------------------------------------------------------------------------------------------------

  private async receive(applier: ReplicaDocApplier | null, data: Uint8Array): Promise<void> {
    const frame = decodeFrame(data);
    if (applier === null || frame === null || frame.channel !== this.channel || frame.kind !== COLLAB_FRAME_SYNC) return;
    const decoder = decoding.createDecoder(frame.payload);
    const type = decoding.readVarUint(decoder);
    const body = decoding.readVarUint8Array(decoder);
    if (type === syncProtocol.messageYjsSyncStep1) {
      // The session asks for what it lacks: the whole difference between this copy and the session's state vector.
      this.events.frame(encodeFrame(frame.channel, COLLAB_FRAME_SYNC, sync((encoder) => {
        encoding.writeVarUint(encoder, syncProtocol.messageYjsSyncStep2);
        encoding.writeVarUint8Array(encoder, applier.diffSince(body));
      })));
      return;
    }
    // Step 2 and update frames both carry one Yjs update; each is acknowledged exactly once after its append.
    const result = await applier.applyFromSession(body);
    // Stored either way; a closed or replaced link has nobody to answer.
    if (applier !== this.applier) return;
    if (!result.ok) {
      this.reportFailure(result.code);
      return;
    }
    if (!result.duplicate) this.seq += 1;
    this.events.control({ type: 'ack', channel: frame.channel, seq: this.seq, duplicate: result.duplicate });
    if (!result.duplicate) void this.refreshSave();
  }

  // ---- what the replica reports -----------------------------------------------------------------------------------------------------------------------

  private relay(update: Uint8Array): void {
    this.events.frame(encodeFrame(this.channel, COLLAB_FRAME_SYNC, sync((encoder) => syncProtocol.writeUpdate(encoder, update))));
  }

  private reportSave(save: SaveSphereLocalItemSave): void {
    if (!this.failed) this.events.saveState?.(saveStatusFromReplica(save));
  }

  /** A change the replica refused: the copy is no longer the replica's, so the editor blocks until the owner discards it (the session then reopens a fresh copy). */
  private reportFailure(code: ReplicaApplyFailure): void {
    this.failed = true;
    this.events.saveState?.({ state: 'failed', outstanding: 1 });
    this.events.control({ type: 'doc-error', channel: this.channel, code: FAILURE_CODE[code] });
  }

  private async refreshSave(): Promise<void> {
    const save = await this.applier?.saveState();
    if (save !== null && save !== undefined) this.reportSave(save);
  }

  private onChanged(change: SaveSphereLocalChange): void {
    const applier = this.applier;
    if (applier === null) return;
    const mine = change.docs.includes(applier.itemId) || change.items.includes(applier.itemId) || change.itemsTruncated;
    if (change.source === 'sync' && mine) void this.reread();
    // The Hub took (or refused) an upload: the chip moves from `locally saved` to `saved to Hub` (or `failed`).
    if (change.source === 'sync' || change.outbox || change.state) void this.refreshSave();
  }

  /** Re-reads the replica's copy (one read at a time; a change that arrives meanwhile asks for one more). */
  private async reread(): Promise<void> {
    if (this.reading) {
      this.rereadAgain = true;
      return;
    }
    this.reading = true;
    try {
      do {
        this.rereadAgain = false;
        try {
          await this.applier?.syncRemote();
        } catch {
          // The replica could not be read now; the next change tries again.
        }
      } while (this.rereadAgain && this.applier !== null);
    } finally {
      this.reading = false;
    }
  }
}
