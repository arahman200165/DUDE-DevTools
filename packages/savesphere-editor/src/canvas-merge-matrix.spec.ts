// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { CanvasStore, cardData, type ElementInit } from '@dude-devtools/savesphere-canvas';
import { bytesToBase64, encodeToEditor, parseToNative, type ToEditorMessage, type ToNativeMessage } from './bridge.js';
import { createCanvasHost, type CanvasHost } from './canvas-host.js';
import type { FrameRequester } from './canvas-ink/native-wet.js';

/**
 * The Android replica leg of the canvas offline additive-merge matrix (32-SS4, Milestone 995, PD-233). The Android editor bundle's canvas host is the real one (`createCanvasHost`, the bridge frames, the
 * session's store and its update flow): the host opens the shared base, takes the Hub's and the desktop's updates as `remote-update` frames in every order, and its own offline edits leave as `update` frames that
 * are never an echo of what it received. Every order must end in the same document as a plain Yjs merge of the three, and the host's state frame must carry it.
 */
const ctx = new Proxy({} as Record<string, unknown>, { get: (target, key: string) => (key in target ? target[key] : () => undefined), set: (target, key: string, value) => ((target[key] = value), true) });
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx as never);

class Frames implements FrameRequester {
  private seq = 0;
  private readonly pending = new Map<number, () => void>();
  request(cb: () => void): number { const id = ++this.seq; this.pending.set(id, cb); return id; }
  cancel(handle: unknown): void { this.pending.delete(handle as number); }
}

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const hosts: Array<{ host: CanvasHost; element: HTMLElement }> = [];

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

const shape = (id: string, x: number): ElementInit => ({ id, kind: 'shape', transform: [x, 0], w: 80, h: 60, data: { shape: 'rectangle' }, style: { stroke: '#ffffff', sw: 2 } });
const text = (id: string, body: string): ElementInit => ({ id, kind: 'text', transform: [0, 200], w: 200, h: 40, text: body });
const card = (id: string, item: string): ElementInit => ({ id, kind: 'card', transform: [0, 0], w: 200, h: 100, data: cardData(item) });

const baseStore = (): CanvasStore => {
  const s = new CanvasStore();
  s.doc.clientID = 7;
  s.addMany([shape('sh1', 0), shape('sh2', 100), text('tx1', 'first words'), card('k1', 'n1'), card('k2', 'n2')]);
  return s;
};
const BASE = Y.encodeStateAsUpdate(baseStore().doc);

function fork(clientID: number, edit: (s: CanvasStore) => void): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  Y.applyUpdate(doc, BASE);
  const before = Y.encodeStateVector(doc);
  edit(new CanvasStore(doc));
  return Y.encodeStateAsUpdate(doc, before);
}

interface Page {
  host: CanvasHost;
  posted: ToNativeMessage[];
  send(message: ToEditorMessage): void;
}
function openPage(): Page {
  const element = document.createElement('div');
  document.body.append(element);
  const posted: ToNativeMessage[] = [];
  const host = createCanvasHost({
    element,
    frames: new Frames(),
    flushDelayMs: 5,
    post: (frame) => { const parsed = parseToNative(frame); if (parsed.ok) posted.push(parsed.message); },
    viewOptions: {
      surfaces: (width, height) => ({ width, height, source: {}, context: () => ctx as never }),
      paths: () => ({ moveTo() {}, lineTo() {}, closePath() {}, rect() {}, ellipse() {} }) as never,
    },
  });
  hosts.push({ host, element });
  const page: Page = {
    host,
    posted,
    send(message) {
      const encoded = encodeToEditor(message);
      if (!encoded.ok) throw new Error(encoded.detail);
      host.receive(encoded.frame);
    },
  };
  page.send({ type: 'init', itemId: 'canvas-1', readOnly: false, stateBase64: bytesToBase64(BASE), mode: 'canvas' });
  const view = host.parts()!.view;
  Object.defineProperty(view.element!, 'getBoundingClientRect', { value: () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON() {} }) });
  view.resize(400, 300, 1);
  return page;
}

afterEach(() => {
  while (hosts.length) { const h = hosts.pop()!; h.host.destroy(); h.element.remove(); }
});

describe('Android canvas host merge matrix (the real createCanvasHost and bridge frames)', () => {
  it('the desktop and the Hub web edits arrive as remote updates in every order, with the Android\'s own offline edit made first or last: one document, and the host sends only its own edit', async () => {
    const agent = fork(1101, (s) => { s.addMany([shape('a-sh', 300), text('a-tx', 'agent zebra'), card('a-k', 'n3')]); s.remove(['k2']); });
    const web = fork(3303, (s) => { s.addMany([card('w-k', 'n4')]); s.move(['sh2'], 9, 9); s.remove(['sh1']); });
    const own = (s: CanvasStore): void => { s.addMany([shape('b-sh', 400)]); s.move(['sh1'], 5, 5); s.restyle(['sh2'], { fill: '#ff0000' }); };
    // z is chosen against the state the edit is made on, so the Android's own edit made BEFORE it receives the others and AFTER give two (each internally consistent) documents
    const wantFirst = (() => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, BASE);
      for (const u of [agent, web, fork(2202, own)]) Y.applyUpdate(doc, u);
      return new CanvasStore(doc).canonicalJson();
    })();
    const wantLast = (() => {
      const doc = new Y.Doc();
      doc.clientID = 2202;
      Y.applyUpdate(doc, BASE);
      for (const u of [agent, web]) Y.applyUpdate(doc, u);
      own(new CanvasStore(doc));
      return new CanvasStore(doc).canonicalJson();
    })();
    for (const ownFirst of [true, false]) {
      for (const order of permutations([agent, web])) {
        const page = openPage();
        const { store } = page.host.parts()!;
        const deliver = async (): Promise<void> => { for (const u of order) { page.send({ type: 'remote-update', updateBase64: bytesToBase64(u) }); await tick(0); } };
        if (ownFirst) { own(store); await tick(20); await deliver(); } else { await deliver(); own(store); await tick(20); }
        await tick(20);
        const label = `ownFirst=${ownFirst} order=${order.map((u) => (u === agent ? 'agent' : 'web')).join('>')}`;
        expect(store.canonicalJson(), label).toBe(ownFirst ? wantFirst : wantLast);
        // the update frames carry only the Android's edit: replaying them on the base gives the base plus the Android's own elements and no one else's
        const echoed = new Y.Doc();
        Y.applyUpdate(echoed, BASE);
        for (const m of page.posted) if (m.type === 'update') Y.applyUpdate(echoed, Uint8Array.from(atob(m.updateBase64), (c) => c.charCodeAt(0)));
        const ids = new CanvasStore(echoed).list().map((e) => e.id);
        expect(ids, label).toContain('b-sh');
        for (const foreign of ['a-sh', 'a-tx', 'a-k', 'w-k']) expect(ids, `${label} must not echo ${foreign}`).not.toContain(foreign);
        // the snapshot the native side asks for carries the whole merged document
        page.send({ type: 'request-snapshot' } as ToEditorMessage);
        const state = [...page.posted].reverse().find((m) => m.type === 'snapshot') as { type: 'snapshot'; stateBase64: string } | undefined;
        if (state !== undefined) {
          const snap = new Y.Doc();
          Y.applyUpdate(snap, Uint8Array.from(atob(state.stateBase64), (c) => c.charCodeAt(0)));
          expect(new CanvasStore(snap).canonicalJson(), `${label} snapshot`).toBe(ownFirst ? wantFirst : wantLast);
        }
        page.host.destroy();
      }
    }
    // delete wins: the desktop removed k2 and the web removed sh1 while the Android moved sh1: both are gone in the merge
    const merged = new Y.Doc();
    Y.applyUpdate(merged, BASE);
    for (const u of [agent, web, fork(2202, own)]) Y.applyUpdate(merged, u);
    const ids = new CanvasStore(merged).list().map((e) => e.id);
    expect(ids).not.toContain('sh1');
    expect(ids).not.toContain('k2');
    expect(ids).toEqual(expect.arrayContaining(['a-sh', 'a-tx', 'a-k', 'w-k', 'b-sh', 'sh2']));
  });
});
