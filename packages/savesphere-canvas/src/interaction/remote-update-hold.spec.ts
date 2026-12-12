import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MAX_HOLD_MS, DEFAULT_SETTLE_MS, RemoteUpdateHold, type CompositionTarget, type HoldClock } from './remote-update-hold.js';

class FakeClock implements HoldClock {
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
  get pending(): number {
    return this.timers.size;
  }
}

class FakeTarget implements CompositionTarget {
  private listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  fire(type: 'compositionstart' | 'compositionend'): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
  count(): number {
    return [...this.listeners.values()].reduce((n, s) => n + s.size, 0);
  }
}

const FROM_HUB = Symbol('hub');

/** Two replicas of a text; `remoteEdit` edits the second and returns the update the first would receive. */
function pair() {
  const a = new Y.Doc();
  const b = new Y.Doc();
  a.getText('t').insert(0, 'hello world');
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const remoteEdit = (fn: (t: Y.Text) => void): Uint8Array => {
    let captured: Uint8Array = new Uint8Array();
    const on = (u: Uint8Array): void => {
      captured = u;
    };
    b.on('update', on);
    b.transact(() => fn(b.getText('t')));
    b.off('update', on);
    return captured;
  };
  return { a, b, remoteEdit };
}

function setup() {
  const clock = new FakeClock();
  const { a, b, remoteEdit } = pair();
  const applied: { update: Uint8Array; origin: unknown }[] = [];
  const changes: [boolean, number][] = [];
  const hold = new RemoteUpdateHold({
    apply: (update, origin) => {
      applied.push({ update, origin });
      Y.applyUpdate(a, update, origin);
    },
    clock,
    onChange: (h, n) => changes.push([h, n]),
  });
  /** What the sync layer does with an update that arrives from the Hub. */
  const receive = (u: Uint8Array): void => {
    if (!hold.offer(u, FROM_HUB)) Y.applyUpdate(a, u, FROM_HUB);
  };
  return { clock, a, b, remoteEdit, hold, applied, changes, receive };
}

describe('RemoteUpdateHold', () => {
  it('does not hold when nobody is composing: the update is applied as always', () => {
    const { a, remoteEdit, receive, applied } = setup();
    receive(remoteEdit((t) => t.insert(0, 'X ')));
    expect(a.getText('t').toString()).toBe('X hello world');
    expect(applied).toHaveLength(0);
  });

  it('holds remote updates while composing and releases them once after compositionend and 120 ms', () => {
    const { clock, a, remoteEdit, receive, hold, applied } = setup();
    hold.compositionStart();
    expect(hold.holding).toBe(true);
    receive(remoteEdit((t) => t.insert(0, 'ONE ')));
    receive(remoteEdit((t) => t.insert(0, 'TWO ')));
    receive(remoteEdit((t) => t.insert(t.length, '!!!')));
    expect(hold.pending).toBe(3);
    expect(a.getText('t').toString()).toBe('hello world'); // nothing applied mid-composition
    clock.advance(5000);
    expect(hold.pending).toBe(3); // a long composition is still held
    hold.compositionEnd();
    clock.advance(DEFAULT_SETTLE_MS - 1);
    expect(applied).toHaveLength(0); // inside the settle delay
    expect(hold.holding).toBe(true);
    clock.advance(1);
    expect(applied).toHaveLength(1); // ONE batch for the three updates
    expect(hold.holding).toBe(false);
    expect(hold.pending).toBe(0);
    expect(a.getText('t').toString()).toBe('TWO ONE hello world!!!');
    expect(applied[0]!.origin).toBe(FROM_HUB);
    expect(hold.flushes).toBe(1);
  });

  it('holds an update that arrives inside the settle delay too', () => {
    const { clock, remoteEdit, receive, hold, applied, a } = setup();
    hold.compositionStart();
    hold.compositionEnd();
    clock.advance(60);
    receive(remoteEdit((t) => t.insert(0, 'LATE ')));
    expect(hold.pending).toBe(1);
    clock.advance(60);
    expect(applied).toHaveLength(1);
    expect(a.getText('t').toString()).toBe('LATE hello world');
  });

  it('a new composition inside the settle delay carries the hold on (IMEs end and start back to back)', () => {
    const { clock, remoteEdit, receive, hold, applied } = setup();
    hold.compositionStart();
    hold.compositionEnd();
    clock.advance(100);
    hold.compositionStart();
    receive(remoteEdit((t) => t.insert(0, 'R ')));
    clock.advance(5000);
    expect(applied).toHaveLength(0);
    hold.compositionEnd();
    clock.advance(DEFAULT_SETTLE_MS);
    expect(applied).toHaveLength(1);
  });

  it('applies the T3 case (a remote insert at the composing caret) once, after the commit, with no loss and no duplicate', () => {
    // the local replica composes at the end of the text; the remote insert lands at the same place
    const { clock, a, remoteEdit, receive, hold } = setup();
    hold.compositionStart();
    receive(remoteEdit((t) => t.insert(t.length, '!!!')));
    // the IME commits locally while the remote update is held
    a.getText('t').insert(a.getText('t').length, '你好');
    hold.compositionEnd();
    clock.advance(DEFAULT_SETTLE_MS);
    const text = a.getText('t').toString();
    expect(text.split('你好')).toHaveLength(2); // exactly one commit
    expect(text.split('!!!')).toHaveLength(2); // exactly one remote insert
    expect(text.startsWith('hello world')).toBe(true);
  });

  it('keeps arrival order and merges only runs of one origin', () => {
    const { clock, remoteEdit, receive, hold, applied, a } = setup();
    const OTHER = Symbol('other');
    hold.compositionStart();
    receive(remoteEdit((t) => t.insert(0, '1')));
    receive(remoteEdit((t) => t.insert(0, '2')));
    expect(hold.offer(remoteEdit((t) => t.insert(0, '3')), OTHER)).toBe(true);
    receive(remoteEdit((t) => t.insert(0, '4')));
    hold.compositionEnd();
    clock.advance(DEFAULT_SETTLE_MS);
    expect(applied.map((x) => x.origin)).toEqual([FROM_HUB, OTHER, FROM_HUB]);
    expect(a.getText('t').toString()).toBe('4321hello world');
  });

  it('cancel releases the hold at once and applies what was held', () => {
    const { remoteEdit, receive, hold, applied, a, clock, changes } = setup();
    hold.compositionStart();
    receive(remoteEdit((t) => t.insert(0, 'KEPT ')));
    hold.cancel();
    expect(hold.holding).toBe(false);
    expect(applied).toHaveLength(1);
    expect(a.getText('t').toString()).toBe('KEPT hello world');
    expect(clock.pending).toBe(0); // no timer left behind
    expect(changes.at(-1)).toEqual([false, 0]);
    // after a cancel, updates are applied directly again, and a late compositionend does nothing
    hold.compositionEnd();
    receive(remoteEdit((t) => t.insert(0, 'NOW ')));
    expect(applied).toHaveLength(1);
    expect(a.getText('t').toString()).toBe('NOW KEPT hello world');
  });

  it('a composition whose end never came cannot hold the document forever', () => {
    const { clock, remoteEdit, receive, hold, applied } = setup();
    hold.compositionStart();
    receive(remoteEdit((t) => t.insert(0, 'STUCK ')));
    clock.advance(DEFAULT_MAX_HOLD_MS - 1);
    expect(applied).toHaveLength(0);
    clock.advance(1);
    expect(applied).toHaveLength(1);
    expect(hold.holding).toBe(false);
  });

  it('binds composition events of a DOM-like target and unbinds', () => {
    const { clock, remoteEdit, receive, hold, applied } = setup();
    const target = new FakeTarget();
    const unbind = hold.bindComposition(target);
    expect(target.count()).toBe(2);
    target.fire('compositionstart');
    receive(remoteEdit((t) => t.insert(0, 'A ')));
    target.fire('compositionend');
    clock.advance(DEFAULT_SETTLE_MS);
    expect(applied).toHaveLength(1);
    unbind();
    expect(target.count()).toBe(0);
    target.fire('compositionstart');
    expect(hold.holding).toBe(false);
  });

  it('a compositionend with no start is ignored, and the observer sees every change', () => {
    const { hold, changes, clock, receive, remoteEdit } = setup();
    hold.compositionEnd();
    expect(changes).toEqual([]);
    hold.compositionStart();
    receive(remoteEdit((t) => t.insert(0, 'x')));
    hold.compositionEnd();
    clock.advance(DEFAULT_SETTLE_MS);
    expect(changes).toEqual([
      [true, 0],
      [true, 1],
      [false, 0],
    ]);
  });

  it('replicas converge after the hold: nothing lost and nothing applied twice', () => {
    const { clock, a, b, remoteEdit, receive, hold } = setup();
    hold.compositionStart();
    for (const word of ['alpha ', 'beta ', 'gamma ']) receive(remoteEdit((t) => t.insert(0, word)));
    a.getText('t').insert(5, '你');
    hold.compositionEnd();
    clock.advance(DEFAULT_SETTLE_MS);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    expect(a.getText('t').toString()).toBe(b.getText('t').toString());
    expect(a.getText('t').toString().split('alpha').length).toBe(2);
    expect(a.getText('t').toString().split('你').length).toBe(2);
  });

  it('survives an apply that throws: the other runs are still applied, and the error is raised', () => {
    const clock = new FakeClock();
    const { remoteEdit } = pair();
    const calls: unknown[] = [];
    const hold = new RemoteUpdateHold({
      apply: (_u, origin) => {
        calls.push(origin);
        if (origin === 'bad') throw new Error('boom');
      },
      clock,
    });
    hold.compositionStart();
    hold.offer(remoteEdit((t) => t.insert(0, '1')), 'bad');
    hold.offer(remoteEdit((t) => t.insert(0, '2')), 'good');
    hold.compositionEnd();
    expect(() => clock.advance(DEFAULT_SETTLE_MS)).toThrow('boom');
    expect(calls).toEqual(['bad', 'good']);
    expect(hold.pending).toBe(0);
  });

  it('after dispose it offers no hold and has applied what it held', () => {
    const { hold, remoteEdit, receive, applied } = setup();
    hold.compositionStart();
    receive(remoteEdit((t) => t.insert(0, 'X')));
    hold.dispose();
    expect(applied).toHaveLength(1);
    hold.compositionStart();
    expect(hold.holding).toBe(false);
    expect(hold.offer(new Uint8Array(), 1)).toBe(false);
    hold.cancel();
    expect(applied).toHaveLength(1);
  });
});
