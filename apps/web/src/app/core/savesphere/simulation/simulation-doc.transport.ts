import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as sync from 'y-protocols/sync';
import { COLLAB_FRAME_SYNC, decodeFrame, encodeFrame } from '@dude-devtools/collab-doc/frames';
import { DOC_STATE_CEILING_BYTES, DOC_UPDATE_CEILING_BYTES } from '@dude-devtools/savesphere-doc';
import type { SaveSphereDocErrorCode } from '@dude-devtools/contracts/hub';
import type { SampleDataset } from '@dude-devtools/sample-data';
import type { SaveSphereDocTransport } from '../savesphere-doc-transport';
import { documentState, openDocument } from './simulation-doc-model';
import { fromBase64, simulationState, type SimulationDoc } from './simulation-state';

export function createSimulationDocTransport(storage: Storage, dataset: SampleDataset): SaveSphereDocTransport {
  const state = simulationState(storage, dataset);
  return {
    start(events) {
      let channel = 0;
      let stopped = false;
      let openCount = 0;
      let itemId: string | null = null;
      let key: string | null = null;
      let doc: Y.Doc | null = null;
      let seq = 0;
      let committing = false;

      const deliver = (action: () => void): void => {
        const current = openCount;
        queueMicrotask(() => { if (!stopped && current === openCount) action(); });
      };
      const send = (write: (encoder: encoding.Encoder) => void): void => {
        const encoder = encoding.createEncoder();
        write(encoder);
        const wire = encodeFrame(channel, COLLAB_FRAME_SYNC, encoding.toUint8Array(encoder));
        deliver(() => events.frame(wire));
      };
      const error = (code: SaveSphereDocErrorCode): void =>
        deliver(() => events.control({ type: 'doc-error', channel, code }));

      const change = (id: string, updated: SimulationDoc): void => {
        if (committing || id !== key || !doc) return;
        const delta = Y.diffUpdate(fromBase64(updated.state), Y.encodeStateVector(doc));
        Y.applyUpdate(doc, delta);
        seq = updated.seq;
        send(encoder => sync.writeUpdate(encoder, delta));
      };
      state.documentEdits.add(change);
      const close = (): void => {
        openCount++;
        doc?.destroy();
        doc = null;
        itemId = null;
        key = null;
      };
      void state.ready.then(() => deliver(() => events.welcome()), () => deliver(() => events.down({ kind: 'terminal', reason: 'unavailable' })));
      return {
        sendControl(message) {
          close();
          if (stopped || message.type === 'close') return;
          channel = message.channel;
          const item = state.items.get(message.item);
          if (!item) return error('not-found');
          const target = message.doc ?? item.id;
          if (message.doc) {
            const attachment = state.attachments.get(target.split(':')[1]);
            if (!attachment || attachment.itemId !== item.id || attachment.trashedAt ||
              target !== 'pdf-annotations:' + attachment.id + ':' + attachment.sha256 || attachment.mediaType !== 'application/pdf') return error('not-found');
          } else if (item.type !== 'note') return error('unsupported-type');
          try {
            doc = openDocument(state, item.id, target);
            itemId = item.id;
            key = target;
            seq = state.journal.docs[target]?.seq ?? 0;
            // Persist the base once so two editor sessions start with the same CRDT identifiers.
            if (!state.journal.docs[target]) state.putDoc(target, documentState(state, doc, item.id, target, seq));
            deliver(() => events.control({ type: 'opened', item: item.id, channel, seq }));
            const opened = doc;
            send(encoder => sync.writeSyncStep1(encoder, opened));
            deliver(() => events.saveState?.({ state: 'locally-saved', outstanding: 0 }));
          } catch {
            close();
            error('unavailable');
          }
        },
        sendFrame(data) {
          if (stopped || !doc || !itemId || !key) return;
          const frame = decodeFrame(data);
          if (!frame || channel !== frame.channel || frame.kind !== COLLAB_FRAME_SYNC) return;
          const current = doc;
          try {
            const reader = decoding.createDecoder(frame.payload);
            const type = decoding.readVarUint(reader);
            const body = decoding.readVarUint8Array(reader);
            if (type === sync.messageYjsSyncStep1) {
              send(encoder => sync.writeSyncStep2(encoder, current, body));
              return;
            }
            if (type !== sync.messageYjsSyncStep2 && type !== sync.messageYjsUpdate) return error('invalid-update');
            if (body.byteLength > DOC_UPDATE_CEILING_BYTES) return error('update-too-large');
            const base = Y.encodeStateAsUpdate(current);
            const trial = new Y.Doc();
            try {
              Y.applyUpdate(trial, base);
              Y.applyUpdate(trial, body);
              const next = Y.encodeStateAsUpdate(trial);
              if (next.length > DOC_STATE_CEILING_BYTES) return error('doc-too-large');
              const duplicate = next.length === base.length && next.every((value, index) => value === base[index]);
              if (!duplicate) {
                committing = true;
                const updated = documentState(state, trial, itemId, key, seq + 1);
                state.putDoc(key, updated);
                Y.applyUpdate(current, body);
                seq = updated.seq;
              }
              const acknowledged = seq;
              deliver(() => events.control({ type: 'ack', channel, seq: acknowledged, duplicate }));
              deliver(() => events.saveState?.({ state: 'locally-saved', outstanding: 0 }));
            } finally {
              committing = false;
              trial.destroy();
            }
          } catch {
            error('invalid-update');
            deliver(() => events.saveState?.({ state: 'failed', outstanding: 0 }));
          }
        },
        reconnectNow() {},
        stop() {
          stopped = true;
          state.documentEdits.delete(change);
          close();
        },
      };
    },
  };
}
