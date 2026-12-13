// The IME proof page (32-SS4, Milestone 995; the spike's `bench/ime-entry.ts` against the REAL canvas): two replicas of one canvas, each holding the same `text` element in a real `CanvasStore`, each edited by the
// real canvas text editor (`createCanvasTextEditor`: the minimal Tiptap instance with Collaboration on the element's fragment). Replica A is the one composing; replica B is "remote". A manual relay lets a remote
// edit land mid-composition. With `hold` on, A's inbound updates go through the real `RemoteUpdateHold` (as `SaveSphereDocSession` does); off, they are applied at once (the spike's raw case).
import * as Y from 'yjs';
import { CanvasStore } from '../../packages/savesphere-canvas/src/store.ts';
import { RemoteUpdateHold } from '../../packages/savesphere-canvas/src/interaction/remote-update-hold.ts';
import { fragmentText } from '../../packages/savesphere-canvas/src/text.ts';
import { createCanvasTextEditor, type CanvasTextEditor } from '../../packages/savesphere-editor/src/canvas-text-editor.ts';

declare global {
  interface Window {
    __ime: unknown;
  }
}

const ID = 'text1';
let storeA: CanvasStore;
let storeB: CanvasStore;
let edA: CanvasTextEditor;
let edB: CanvasTextEditor;
let hold: RemoteUpdateHold | null = null;
let relay = true;
let queue: { to: 'A' | 'B'; u: Uint8Array }[] = [];
let events: string[] = [];
let unbind: (() => void) | null = null;

const hostA = document.getElementById('a')!;
const hostB = document.getElementById('b')!;

function setup(useHold: boolean): void {
  edA?.destroy();
  edB?.destroy();
  unbind?.();
  hold?.dispose();
  relay = true;
  queue = [];
  events = [];
  storeA = new CanvasStore();
  storeA.add({ id: ID, kind: 'text', transform: [0, 0], w: 300, h: 60, text: 'hello world' });
  storeB = new CanvasStore();
  Y.applyUpdate(storeB.doc, Y.encodeStateAsUpdate(storeA.doc));
  hold = useHold
    ? new RemoteUpdateHold({
        apply: (update, origin) => Y.applyUpdate(storeA.doc, update, origin),
        clock: { setTimeout: (fn, ms) => window.setTimeout(fn, ms), clearTimeout: (h) => window.clearTimeout(h as number) },
      })
    : null;
  const deliverToA = (u: Uint8Array): void => {
    if (hold?.offer(u, 'remote')) return;
    Y.applyUpdate(storeA.doc, u, 'remote');
  };
  storeA.doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === 'remote') return;
    if (relay) Y.applyUpdate(storeB.doc, u, 'remote');
    else queue.push({ to: 'B', u });
  });
  storeB.doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === 'remote') return;
    if (relay) deliverToA(u);
    else queue.push({ to: 'A', u });
  });
  edA = createCanvasTextEditor({ element: hostA, fragment: storeA.fragment(ID)! });
  edB = createCanvasTextEditor({ element: hostB, fragment: storeB.fragment(ID)! });
  edA.dom.addEventListener('compositionstart', () => events.push('start'));
  edA.dom.addEventListener('compositionupdate', (e) => events.push('update:' + (e as CompositionEvent).data));
  edA.dom.addEventListener('compositionend', (e) => events.push('end:' + (e as CompositionEvent).data));
  if (hold) unbind = hold.bindComposition(edA.dom as never);
  window.__ime = api;
}

const flushQueue = (): number => {
  const q = queue;
  queue = [];
  for (const m of q) {
    if (m.to === 'B') Y.applyUpdate(storeB.doc, m.u, 'remote');
    else if (hold?.offer(m.u, 'remote')) continue;
    else Y.applyUpdate(storeA.doc, m.u, 'remote');
  }
  return q.length;
};

const api = {
  setup,
  textA: () => fragmentText(storeA.fragment(ID)!),
  textB: () => fragmentText(storeB.fragment(ID)!),
  tiptapTextA: () => edA.editor.getText(),
  domA: () => hostA.innerText,
  events: () => events.slice(),
  isComposing: () => edA.editor.view.composing,
  holding: () => hold?.holding ?? false,
  holdFlushes: () => hold?.flushes ?? 0,
  focusEnd: () => edA.focus('end'),
  focusAt: (pos: number) => {
    edA.editor.commands.focus();
    edA.editor.commands.setTextSelection(pos);
  },
  holdRelay(on: boolean) {
    relay = !on;
    if (relay) flushQueue();
  },
  /** deliver queued remote updates to A now: the "remote update arrives mid-composition" moment */
  flush: flushQueue,
  remoteInsertB: (pos: number, s: string) => void edB.editor.chain().insertContentAt(pos, s).run(),
  equal: () => storeA.canonicalJson() === storeB.canonicalJson(),
};
window.__ime = api;
