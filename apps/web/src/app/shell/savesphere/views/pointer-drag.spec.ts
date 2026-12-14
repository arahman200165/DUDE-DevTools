import { describe, expect, it, vi } from 'vitest';
import { PointerDragController, type DragState } from './pointer-drag';

/** A fake window that records listeners so a spec can fire pointer events at it. */
function fakeHost() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  return {
    addEventListener: (type: string, fn: (event: unknown) => void) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type))!.add(fn),
    removeEventListener: (type: string, fn: (event: unknown) => void) => void listeners.get(type)?.delete(fn),
    fire: (type: string, event: Record<string, unknown>) => listeners.get(type)?.forEach((fn) => fn(event)),
    count: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
  };
}

const down = { button: 0, pointerId: 1, clientX: 10, clientY: 10, isPrimary: true };

describe('the pointer drag', () => {
  it('a press that stays under the threshold is a click: no drag, no drop', () => {
    const host = fakeHost();
    const onDrop = vi.fn();
    const onChange = vi.fn();
    const drag = new PointerDragController<string>({ host: host as never, targetAt: () => 'x', onChange, onDrop });
    drag.begin(down, 'card');
    host.fire('pointermove', { pointerId: 1, clientX: 12, clientY: 11 });
    host.fire('pointerup', { pointerId: 1, clientX: 12, clientY: 11 });
    expect(onChange).not.toHaveBeenCalled();
    expect(onDrop).not.toHaveBeenCalled();
    expect(host.count()).toBe(0);
  });

  it('a real drag reports the target under the pointer and drops on it', () => {
    const host = fakeHost();
    const states: (DragState<string> | null)[] = [];
    const onDrop = vi.fn();
    const drag = new PointerDragController<string>({ host: host as never, targetAt: (x) => (x > 100 ? 'column-b' : null), onChange: (s) => states.push(s), onDrop });
    drag.begin(down, 'card');
    host.fire('pointermove', { pointerId: 1, clientX: 60, clientY: 20 });
    host.fire('pointermove', { pointerId: 1, clientX: 140, clientY: 20 });
    expect(drag.dragging).toBe(true);
    expect(states[states.length - 1]).toEqual({ payload: 'card', dx: 130, dy: 10, target: 'column-b' });
    host.fire('pointerup', { pointerId: 1, clientX: 140, clientY: 20 });
    expect(onDrop).toHaveBeenCalledWith('card', 'column-b');
    expect(states[states.length - 1]).toBeNull();
    expect(host.count()).toBe(0);
  });

  it('Escape or a cancelled pointer ends the drag with no drop', () => {
    for (const end of [() => ['keydown', { key: 'Escape' }] as const, () => ['pointercancel', { pointerId: 1 }] as const]) {
      const host = fakeHost();
      const onDrop = vi.fn();
      const drag = new PointerDragController<string>({ host: host as never, targetAt: () => 'column-b', onChange: () => undefined, onDrop });
      drag.begin(down, 'card');
      host.fire('pointermove', { pointerId: 1, clientX: 80, clientY: 20 });
      const [type, event] = end();
      host.fire(type, event);
      host.fire('pointerup', { pointerId: 1, clientX: 80, clientY: 20 });
      expect(onDrop).not.toHaveBeenCalled();
    }
  });

  it('only the primary button starts one, and a second pointer is ignored', () => {
    const host = fakeHost();
    const onDrop = vi.fn();
    const drag = new PointerDragController<string>({ host: host as never, targetAt: () => 'x', onChange: () => undefined, onDrop });
    drag.begin({ ...down, button: 2 }, 'card');
    expect(host.count()).toBe(0);
    drag.begin(down, 'card');
    host.fire('pointermove', { pointerId: 2, clientX: 90, clientY: 90 });
    expect(drag.dragging).toBe(false);
  });
});
