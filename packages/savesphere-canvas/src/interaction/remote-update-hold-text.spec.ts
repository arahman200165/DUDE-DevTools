/**
 * The T3 case of the Milestone 966 IME spike at the level of the REAL canvas text element (32-SS4, Milestone 995): a `text` element of a `CanvasStore` whose fragment gets a remote insert exactly at the composing
 * caret while composition events (fake ones, from a stand-in for the editor's DOM) say the IME is open. The browser half (`node scripts/canvas-ime.mjs`: CDP `Input.imeSetComposition` against the real Tiptap
 * editor, 9 of 9) is not part of the default test run; this is the deterministic part. It proves the hold's contract on the element's fragment: while composing nothing of the remote edit touches the document,
 * the IME's own commit is the only thing that changes it, the held edit lands once after `compositionend` plus 120 ms, and both replicas end in one document with each edit exactly once.
 */
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { CanvasStore } from '../store.js';
import { fragmentText } from '../text.js';
import { DEFAULT_SETTLE_MS, RemoteUpdateHold, type CompositionTarget, type HoldClock } from './remote-update-hold.js';

class Clock implements HoldClock {
  now = 0;
  private next = 1;
  private timers = new Map<number, { at: number; fn: () => void }>();
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timers.delete(h as number);
  }
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.now = due[1].at;
      due[1].fn();
    }
    this.now = end;
  }
}

/** The editor's DOM element, as far as the hold sees it: it listens for `compositionstart` and `compositionend`. */
class Editable implements CompositionTarget {
  private listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void): void {
    (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  fire(type: 'compositionstart' | 'compositionend'): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
}

const HUB = Symbol('hub');
const textNode = (s: CanvasStore, id: string): Y.XmlText => (s.fragment(id)!.get(0) as Y.XmlElement).get(0) as Y.XmlText;

function replicas() {
  const a = new CanvasStore();
  a.add({ id: 't1', kind: 'text', transform: [0, 0], w: 240, h: 40, text: 'hello world' });
  const b = new CanvasStore();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const clock = new Clock();
  const editable = new Editable();
  const applied: unknown[] = [];
  const hold = new RemoteUpdateHold({ apply: (u, origin) => { applied.push(origin); Y.applyUpdate(a.doc, u, origin); }, clock });
  hold.bindComposition(editable);
  const remote = (run: () => void): Uint8Array => {
    let captured = new Uint8Array();
    const on = (u: Uint8Array): void => { captured = u; };
    b.doc.on('update', on);
    run();
    b.doc.off('update', on);
    return captured;
  };
  /** The sync layer: ask the hold first, apply otherwise (what `SaveSphereDocSession` does with `remoteHold`). */
  const receive = (u: Uint8Array): void => {
    if (!hold.offer(u, HUB)) Y.applyUpdate(a.doc, u, HUB);
  };
  return { a, b, clock, editable, hold, applied, remote, receive };
}

describe('remote insert exactly at the composing caret, on a real canvas text element', () => {
  it('the remote insert is held while composing, the IME commit lands, and the held insert is applied once after compositionend plus 120 ms (9 of 9 orders and positions)', () => {
    let runs = 0;
    for (const pos of [0, 5, 11]) {
      for (const commitFirst of [true, false]) {
        for (const text of ['!!!', '?', ' remote']) {
          const { a, b, clock, editable, receive, remote, applied } = replicas();
          editable.fire('compositionstart');
          // the caret is at `pos`; the remote edit lands at the same place
          const update = remote(() => textNode(b, 't1').insert(pos, text));
          if (commitFirst) {
            textNode(a, 't1').insert(pos, '你');
            receive(update);
          } else {
            receive(update);
            textNode(a, 't1').insert(pos, '你');
          }
          expect(fragmentText(a.fragment('t1')!)).toContain('你');
          expect(fragmentText(a.fragment('t1')!)).not.toContain(text); // held: nothing of the remote edit reached the document
          expect(applied).toHaveLength(0);
          editable.fire('compositionend');
          clock.advance(DEFAULT_SETTLE_MS - 1);
          expect(applied).toHaveLength(0);
          clock.advance(1);
          expect(applied).toHaveLength(1); // ONE batch, with the Hub origin
          expect(applied[0]).toBe(HUB);
          const both = fragmentText(a.fragment('t1')!);
          expect(both.split('你')).toHaveLength(2); // the commit, exactly once
          expect(both.split(text)).toHaveLength(2); // the remote insert, exactly once
          // the other replica gets the IME commit and converges to the same element
          Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
          expect(a.canonicalJson()).toBe(b.canonicalJson());
          runs++;
        }
      }
    }
    expect(runs).toBe(18);
  });

  it('several remote edits during one composition (one at the caret, one at the start, one at the end) are all applied once, in one batch', () => {
    const { a, b, clock, editable, receive, remote, applied } = replicas();
    editable.fire('compositionstart');
    for (const [pos, s] of [[11, '!!!'], [0, '>> '], [3, '[mid]']] as const) receive(remote(() => textNode(b, 't1').insert(pos, s)));
    textNode(a, 't1').insert(11, '你好');
    editable.fire('compositionend');
    clock.advance(DEFAULT_SETTLE_MS);
    expect(applied).toHaveLength(1);
    const t = fragmentText(a.fragment('t1')!);
    for (const s of ['!!!', '>> ', '[mid]', '你好']) expect(t.split(s), s).toHaveLength(2);
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    expect(b.canonicalJson()).toBe(a.canonicalJson());
  });

  it('a cancelled composition (Escape: cancel) releases the held remote edit at once and the document is the merge of both', () => {
    const { a, b, hold, editable, receive, remote, applied } = replicas();
    editable.fire('compositionstart');
    receive(remote(() => textNode(b, 't1').insert(11, '!!!')));
    hold.cancel();
    expect(applied).toHaveLength(1);
    expect(fragmentText(a.fragment('t1')!)).toBe('hello world!!!');
  });
});
