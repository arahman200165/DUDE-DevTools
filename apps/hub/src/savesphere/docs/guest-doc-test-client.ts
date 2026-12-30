import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import { WebSocket } from 'ws';
import { COLLAB_FRAME_SYNC, decodeFrame, encodeFrame } from '@dude-devtools/collab-doc';
import { captureUpdates } from '@dude-devtools/savesphere-doc';

/**
 * A client of the guest document socket (32-SS6, Milestone 1068), for specs: it speaks the protocol as a guest editor must. A channel's replica is a plain `Y.Doc` that writes nothing on its own, so
 * opening a document sends the Hub only empty answers.
 */
export type GuestMessage = Record<string, any>;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export async function waitUntil(predicate: () => boolean, ms = 3000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (predicate()) return true; await sleep(10); }
  return predicate();
}

export const GUEST_HELLO = { type: 'hello', protocolVersion: 3, minHubProtocol: 1 };

export interface GuestSocketTarget {
  url: string;
  ca: string;
  headers: Record<string, string>;
}

export interface GuestPeer {
  ws: WebSocket;
  controls: GuestMessage[];
  /** Every binary payload the Hub sent, per channel, as it came. */
  payloads: Array<{ channel: number; type: number; body: Uint8Array }>;
  closed: Promise<{ code: number; reason: string }>;
  send(message: unknown): void;
  sendSync(channel: number, type: number, body: Uint8Array): void;
  next(predicate: (m: GuestMessage) => boolean, ms?: number): Promise<GuestMessage>;
  /** Opens a document and runs the handshake; resolves with the replica once the Hub's state is in it. */
  open(channel: number, item: string, docId?: string): Promise<{ opened: GuestMessage; doc: Y.Doc }>;
  /** Edits the channel's replica and sends what that emitted; resolves with the Hub's answer to the last update. */
  write(channel: number, edit: (doc: Y.Doc) => void): Promise<GuestMessage>;
  /** Sends raw update bytes as an update message and resolves with the Hub's answer. */
  push(channel: number, update: Uint8Array): Promise<GuestMessage>;
  destroy(): void;
}

/** The HTTP status a refused upgrade answers. */
export function refusedUpgrade(target: GuestSocketTarget): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target.url, { ca: target.ca, headers: target.headers });
    ws.on('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode ?? 0); });
    ws.on('open', () => { ws.close(); reject(new Error('upgrade was accepted')); });
    ws.on('error', () => { /* unexpected-response also fires */ });
  });
}

/** Connects without saying hello. */
export function connectGuest(target: GuestSocketTarget): Promise<GuestPeer> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target.url, { ca: target.ca, headers: target.headers });
    const controls: GuestMessage[] = [];
    const payloads: GuestPeer['payloads'] = [];
    const docs = new Map<number, Y.Doc>();
    const synced = new Set<number>();
    let closeResolve!: (value: { code: number; reason: string }) => void;
    const closed = new Promise<{ code: number; reason: string }>((r) => { closeResolve = r; });
    const sendRaw = (data: Uint8Array | string): void => { if (ws.readyState === ws.OPEN) ws.send(data); };
    const sendSync = (channel: number, type: number, body: Uint8Array): void => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, type);
      encoding.writeVarUint8Array(encoder, body);
      sendRaw(encodeFrame(channel, COLLAB_FRAME_SYNC, encoding.toUint8Array(encoder)));
    };
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (!isBinary) { controls.push(JSON.parse(data.toString('utf8')) as GuestMessage); return; }
      const frame = decodeFrame(new Uint8Array(data));
      if (!frame) return;
      const decoder = decoding.createDecoder(frame.payload);
      const type = decoding.readVarUint(decoder);
      const body = decoding.readVarUint8Array(decoder);
      payloads.push({ channel: frame.channel, type, body });
      const doc = docs.get(frame.channel);
      if (!doc) return;
      if (type === syncProtocol.messageYjsSyncStep1) sendSync(frame.channel, syncProtocol.messageYjsSyncStep2, Y.encodeStateAsUpdate(doc, body));
      else {
        Y.applyUpdate(doc, body, 'hub');
        if (type === syncProtocol.messageYjsSyncStep2) synced.add(frame.channel);
      }
    });
    ws.on('close', (code, reason) => closeResolve({ code, reason: reason.toString('utf8') }));
    ws.on('error', reject);
    ws.on('unexpected-response', (_req, res) => reject(new Error(`refused ${res.statusCode}`)));
    ws.on('open', () => {
      const answered = (m: GuestMessage, channel: number): boolean => m['channel'] === channel && (m['type'] === 'ack' || m['type'] === 'refused' || m['type'] === 'doc-error');
      const peer: GuestPeer = {
        ws, controls, payloads, closed,
        send: (m) => sendRaw(typeof m === 'string' ? m : JSON.stringify(m)),
        sendSync,
        async next(predicate, ms = 3000) {
          let found: GuestMessage | undefined;
          await waitUntil(() => (found = controls.find(predicate)) !== undefined, ms);
          if (!found) throw new Error(`no such message in ${JSON.stringify(controls)}`);
          return found;
        },
        async open(channel, item, docId) {
          const doc = new Y.Doc();
          docs.set(channel, doc);
          synced.delete(channel);
          const before = controls.length;
          peer.send({ type: 'open', channel, item, ...(docId === undefined ? {} : { doc: docId }) });
          const opened = await peer.next((m) => controls.indexOf(m) >= before && m['channel'] === channel && (m['type'] === 'opened' || m['type'] === 'doc-error'));
          if (opened['type'] !== 'opened') return { opened, doc };
          sendSync(channel, syncProtocol.messageYjsSyncStep1, Y.encodeStateVector(doc));
          if (!(await waitUntil(() => synced.has(channel)))) throw new Error('no sync step 2');
          return { opened, doc };
        },
        async write(channel, edit) {
          const doc = docs.get(channel)!;
          const updates = captureUpdates(doc, () => doc.transact(() => edit(doc)));
          let answer: GuestMessage | undefined;
          for (const update of updates) answer = await peer.push(channel, update);
          if (!answer) throw new Error('the edit changed nothing');
          return answer;
        },
        async push(channel, update) {
          // The handshake's own empty answer is acked too: only what arrives from now on counts.
          await sleep(20);
          const before = controls.length;
          sendSync(channel, syncProtocol.messageYjsUpdate, update);
          return peer.next((m) => controls.indexOf(m) >= before && answered(m, channel));
        },
        destroy: () => ws.terminate(),
      };
      resolve(peer);
    });
  });
}

/** Connects and completes the hello. */
export async function welcomedGuest(target: GuestSocketTarget): Promise<GuestPeer> {
  const peer = await connectGuest(target);
  peer.send(GUEST_HELLO);
  await peer.next((m) => m['type'] === 'welcome');
  return peer;
}
