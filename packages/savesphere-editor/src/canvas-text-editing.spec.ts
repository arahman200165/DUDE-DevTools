// @vitest-environment jsdom
import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';
import { CanvasStore, RemoteUpdateHold, type HoldClock } from '@dude-devtools/savesphere-canvas';
import { CanvasTextEditing, MIN_TEXT_HEIGHT, type TextEditorFactory, type TextEditorHandle, type TextEditingDeps } from './canvas-text-editing.js';

const browserHoldClock: HoldClock = { setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms), clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>) };

function setup(opt: { writable?: boolean; height?: number; empty?: boolean; loadFails?: boolean; noNode?: boolean } = {}) {
  const store = new CanvasStore();
  store.addMany([
    { id: 't', kind: 'text', transform: [10, 10], w: 200, h: 40, text: 'hello' },
    { id: 'box', kind: 'frame', w: 10, h: 10 },
  ]);
  const log: string[] = [];
  const node = document.createElement('div');
  document.body.appendChild(node);
  const handles: (TextEditorHandle & { options: Parameters<TextEditorFactory>[0]; destroyed: boolean })[] = [];
  const factory: TextEditorFactory = (options) => {
    const dom = document.createElement('div');
    options.element.appendChild(dom);
    const handle = {
      dom,
      options,
      destroyed: false,
      focus: () => log.push('focus'),
      isEmpty: () => opt.empty === true,
      contentHeight: () => opt.height ?? 40,
      destroy: () => {
        handle.destroyed = true;
        log.push('destroy-editor');
        dom.remove();
      },
    };
    handles.push(handle);
    return handle;
  };
  const hold = new RemoteUpdateHold({ clock: browserHoldClock, apply: (u, o) => Y.applyUpdate(store.doc, u, o) });
  const cancel = vi.spyOn(hold, 'cancel');
  const bind = vi.spyOn(hold, 'bindComposition');
  const controllerState = { editing: null as string | null, finished: [] as [string, boolean][], removeOnFinish: false };
  const changes: (string | null)[] = [];
  let loaded: (() => void) | null = null;
  const deps: TextEditingDeps = {
    store,
    hold,
    canWrite: () => opt.writable !== false,
    controller: {
      setEditing: (id) => {
        controllerState.editing = id;
        log.push(`editing:${id}`);
      },
      finishTextEdit: (id, created) => {
        controllerState.finished.push([id, created]);
        if (controllerState.removeOnFinish) {
          store.remove([id]);
          return true;
        }
        return false;
      },
    },
    view: {
      acquireNode: () => (opt.noNode ? undefined : node),
      markDomDirty: (ids) => log.push(`dirty:${[...ids].join(',')}`),
      focusCanvas: () => log.push('focus-canvas'),
      invalidateOverlay: () => undefined,
    },
    loadEditor: () =>
      opt.loadFails
        ? Promise.reject(new Error('chunk failed'))
        : new Promise<TextEditorFactory>((resolve) => {
            loaded = () => resolve(factory);
          }),
    onChange: (id) => changes.push(id),
    onError: (e) => log.push(`error:${(e as Error).message}`),
  };
  const editing = new CanvasTextEditing(deps);
  return { store, editing, node, handles, hold, cancel, bind, controllerState, changes, log, finishLoad: () => loaded?.(), tick: () => new Promise<void>((r) => setTimeout(r, 0)) };
}

describe('editing one text element at a time', () => {
  it('mounts the editor only when the edit starts, into the element\'s node, bound to its fragment', async () => {
    const r = setup();
    expect(r.handles).toHaveLength(0);
    const started = r.editing.start('t', false);
    expect(r.editing.editingId).toBe('t'); // the static render skips it from the first moment
    expect(r.controllerState.editing).toBe('t');
    expect(r.handles).toHaveLength(0); // the editor module is still loading
    r.finishLoad();
    expect(await started).toBe(true);
    expect(r.handles).toHaveLength(1);
    expect(r.handles[0]!.options.element).toBe(r.node);
    expect(r.handles[0]!.options.fragment).toBe(r.store.fragment('t'));
    expect(r.bind).toHaveBeenCalledWith(r.handles[0]!.dom);
    expect(r.log).toContain('focus');
  });

  it('refuses a non-text element, an unknown one and a canvas that cannot be written', async () => {
    const r = setup();
    expect(await r.editing.start('box', false)).toBe(false);
    expect(await r.editing.start('ghost', false)).toBe(false);
    const ro = setup({ writable: false });
    expect(await ro.editing.start('t', false)).toBe(false);
    expect(ro.editing.editingId).toBeNull();
    expect(ro.controllerState.editing).toBeNull();
  });

  it('ending fits the height, destroys the editor, releases held updates and lets the controller decide about an empty element', async () => {
    const r = setup({ height: 77.2 });
    const p = r.editing.start('t', true);
    r.finishLoad();
    await p;
    r.editing.end();
    expect(r.handles[0]!.destroyed).toBe(true);
    expect(r.cancel).toHaveBeenCalled();
    expect(r.store.get('t')!.h).toBe(78);
    expect(r.store.get('t')!.w).toBe(200);
    expect(r.controllerState.finished).toEqual([['t', true]]);
    expect(r.controllerState.editing).toBeNull();
    expect(r.editing.editingId).toBeNull();
    expect(r.log).toContain('dirty:t'); // the static node is rebuilt from the store
    expect(r.log.at(-1)).toBe('focus-canvas');
    expect(r.changes).toEqual(['t', null]);
    // the editor goes before the final controller state, and the order is stable
    expect(r.log.indexOf('destroy-editor')).toBeLessThan(r.log.indexOf('editing:null'));
  });

  it('never shrinks a box below one line, and leaves a height that is already right alone', async () => {
    const r = setup({ height: 3 });
    const p = r.editing.start('t', false);
    r.finishLoad();
    await p;
    r.editing.end();
    expect(r.store.get('t')!.h).toBe(MIN_TEXT_HEIGHT);
    const same = setup({ height: 40 });
    const q = same.editing.start('t', false);
    same.finishLoad();
    await q;
    const rev = same.store.revision;
    same.editing.end();
    expect(same.store.revision).toBe(rev);
  });

  it('does not rebuild the node of an element the controller removed (an empty new text)', async () => {
    const r = setup({ empty: true });
    r.controllerState.removeOnFinish = true;
    const p = r.editing.start('t', true);
    r.finishLoad();
    await p;
    r.editing.end();
    expect(r.store.has('t')).toBe(false);
    expect(r.log).not.toContain('dirty:t');
  });

  it('Escape and a blur from the editor end the edit; a blur because the window lost focus does not', async () => {
    const r = setup();
    const p = r.editing.start('t', false);
    r.finishLoad();
    await p;
    const handle = r.handles[0]!;
    handle.dom.tabIndex = 0;
    handle.dom.focus();
    handle.options.onBlur!(); // the editor is still the active element: only the window blurred
    expect(r.editing.editingId).toBe('t');
    (document.activeElement as HTMLElement | null)?.blur();
    handle.options.onBlur!();
    expect(r.editing.editingId).toBeNull();
    expect(r.log).not.toContain('focus-canvas'); // a click elsewhere keeps focus where the user put it
    const again = setup();
    const q = again.editing.start('t', false);
    again.finishLoad();
    await q;
    again.handles[0]!.options.onEscape!();
    expect(again.editing.editingId).toBeNull();
    expect(again.log).toContain('focus-canvas');
  });

  it('starting another element ends the first; ending one that is not being edited does nothing', async () => {
    const r = setup();
    r.store.add({ id: 'u', kind: 'text', transform: [300, 10], w: 100, h: 30, text: 'two' });
    const p = r.editing.start('t', false);
    r.finishLoad();
    await p;
    const q = r.editing.start('u', false);
    expect(r.handles[0]!.destroyed).toBe(true);
    expect(r.editing.editingId).toBe('u');
    r.finishLoad();
    await q;
    expect(r.handles).toHaveLength(2);
    r.editing.end();
    r.editing.end();
    expect(r.controllerState.finished.map((f) => f[0])).toEqual(['t', 'u']);
  });

  it('an edit that ends before the module loaded never mounts an editor', async () => {
    const r = setup();
    const p = r.editing.start('t', false);
    r.editing.end();
    r.finishLoad();
    expect(await p).toBe(false);
    expect(r.handles).toHaveLength(0);
  });

  it('a failed module load leaves the canvas as it was and says so', async () => {
    const r = setup({ loadFails: true });
    expect(await r.editing.start('t', false)).toBe(false);
    expect(r.editing.editingId).toBeNull();
    expect(r.controllerState.editing).toBeNull();
    expect(r.log).toContain('error:chunk failed');
  });

  it('an element with no node (gone) cannot be edited', async () => {
    const r = setup({ noNode: true });
    expect(await r.editing.start('t', false)).toBe(false);
    expect(r.editing.editingId).toBeNull();
  });

  it('a delete from another device closes the editor and writes nothing back', async () => {
    const r = setup({ height: 99 });
    const p = r.editing.start('t', false);
    r.finishLoad();
    await p;
    r.store.remove(['t']);
    const rev = r.store.revision;
    r.editing.elementRemoved('t');
    expect(r.handles[0]!.destroyed).toBe(true);
    expect(r.editing.editingId).toBeNull();
    expect(r.controllerState.finished).toEqual([]);
    expect(r.store.revision).toBe(rev);
    r.editing.elementRemoved('t'); // idempotent
  });

  it('a node that is culled ends the edit and keeps the typing', async () => {
    const r = setup();
    const p = r.editing.start('t', false);
    r.finishLoad();
    await p;
    r.editing.nodeGone('other');
    expect(r.editing.editingId).toBe('t');
    r.editing.nodeGone('t');
    expect(r.editing.editingId).toBeNull();
    expect(r.controllerState.finished).toEqual([['t', false]]);
  });

  it('disposing ends the edit and refuses new ones', async () => {
    const r = setup();
    const p = r.editing.start('t', false);
    r.finishLoad();
    await p;
    r.editing.dispose();
    expect(r.handles[0]!.destroyed).toBe(true);
    expect(await r.editing.start('t', false)).toBe(false);
  });
});
