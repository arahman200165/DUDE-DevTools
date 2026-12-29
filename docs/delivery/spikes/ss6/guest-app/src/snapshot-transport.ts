// A read-only document "socket" fed by a plain HTTP snapshot: it speaks the existing SaveSphereDocTransport port, so SaveSphereDocSession and every
// renderer work unchanged with no WebSocket (what a public link needs, PD-277). Updates the client sends are dropped.
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { COLLAB_FRAME_SYNC, decodeFrame, encodeFrame } from '@dude-devtools/collab-doc/frames';
import type { SaveSphereDocTransport } from '../../../../../../apps/web/src/app/core/savesphere/savesphere-doc-transport';

export function createSnapshotTransport(read: (item: string, doc: string | undefined) => Promise<Uint8Array>): SaveSphereDocTransport {
  return {
    start(events) {
      queueMicrotask(() => events.welcome());
      return {
        sendControl(message) {
          if (message.type !== 'open') return;
          void read(message.item, message.doc).then((state) => {
            const server = new Y.Doc();
            Y.applyUpdate(server, state);
            events.control({ type: 'opened', channel: message.channel, seq: 0 } as never);
            const encoder = encoding.createEncoder();
            syncProtocol.writeSyncStep2(encoder, server);
            events.frame(encodeFrame(message.channel, COLLAB_FRAME_SYNC, encoding.toUint8Array(encoder)));
            server.destroy();
          });
        },
        // Recorded so the probe can show what a READ-ONLY renderer still tries to send.
        sendFrame(frame) {
          const decoded = decodeFrame(frame);
          if (decoded === null) return;
          const d = decoding.createDecoder(decoded.payload);
          const type = decoding.readVarUint(d); // 0 step1, 1 step2, 2 update
          const update = type === 0 ? null : Y.decodeUpdate(decoding.readVarUint8Array(d));
          const log = ((window as unknown as { __sent?: unknown[] }).__sent ??= []);
          log.push({ type, structs: update?.structs.map((x) => ({ kind: x.constructor.name, sub: (x as { parentSub?: string | null }).parentSub ?? null, content: (x as { content?: object }).content?.constructor.name ?? null })) ?? null });
        },
        reconnectNow: () => undefined,
        stop: () => undefined,
      };
    },
  };
}
