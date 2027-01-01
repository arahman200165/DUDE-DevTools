// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { contentFragment, createNoteDoc, inkMapName } from '@dude-devtools/savesphere-doc';
import { InkStore } from '@dude-devtools/savesphere-ink';
import type { InkRecognizer } from '@dude-devtools/savesphere';
import { BRIDGE_PROTOCOL_VERSION, bytesToBase64, parseToNative, type ToEditorMessage, type ToNativeMessage } from './bridge.js';
import { createEditorHost, type EditorHost } from './editor-host.js';
import { InkAuthoringRegistry } from './ink-authoring/index.js';

const frame = (message: ToEditorMessage): string => JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, ...message });
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A note with an ink block and one stroke, as native would hand it to the WebView. */
function stateWithInk(): string {
  const doc = createNoteDoc();
  const el = new Y.XmlElement('inkBlock');
  contentFragment(doc).insert(0, [el]);
  el.setAttribute('blockId', 'ink1');
  new InkStore(doc, { container: inkMapName('ink1') }).add({
    id: 's1', tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime: 1,
    points: Array.from({ length: 8 }, (_, i) => ({ x: 10 + i * 6, y: 20, t: i * 8, pressure: 0.5, tilt: 0.7, orientation: 3.9 })),
  });
  return bytesToBase64(Y.encodeStateAsUpdate(doc));
}

let host: EditorHost;
let posted: ToNativeMessage[];
const recognizer = (): InkRecognizer & { calls: number } => {
  const r = {
    calls: 0,
    id: 'bridge-engine', version: '2', language: 'en',
    available: async () => 'ready' as const,
    recognize: async () => {
      r.calls++;
      return { lines: [{ text: 'native recognized', strokeIds: ['s1'] }] };
    },
  };
  return r;
};

beforeEach(() => {
  document.body.innerHTML = '';
  posted = [];
});
afterEach(() => host?.destroy());

function start(readOnly: boolean, r: InkRecognizer, idleMs = 30): void {
  const element = document.createElement('div');
  document.body.appendChild(element);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => null) as never);
  host = createEditorHost({
    element,
    flushDelayMs: 10,
    post: (raw) => {
      const parsed = parseToNative(raw);
      if (parsed.ok) posted.push(parsed.message);
    },
    inkRecognition: { recognizer: r, idleMs },
  });
  host.receive(frame({ type: 'init', itemId: 'item-1', readOnly, stateBase64: stateWithInk() }));
}

describe('editor host: write-time recognition hook (Milestone 973)', () => {
  it('recognizes the ink of an editable note once idle and posts the record as an ordinary update with an `ink` passage', async () => {
    const r = recognizer();
    start(false, r);
    await wait(250);
    expect(host.inkRecognition()).not.toBeNull();
    expect(r.calls).toBe(1);
    const updates = posted.filter((m) => m.type === 'update');
    expect(updates.length).toBeGreaterThan(0);
    const last = updates[updates.length - 1] as Extract<ToNativeMessage, { type: 'update' }>;
    expect(last.passages).toEqual([{ blockId: 'ink1', fieldKind: 'ink', text: 'native recognized' }]);
  });

  it('does not recognize a read-only note', async () => {
    const r = recognizer();
    start(true, r);
    await wait(250);
    expect(r.calls).toBe(0);
    expect(posted.filter((m) => m.type === 'update')).toEqual([]);
  });
});

describe('editor host: convert to text (Milestone 1110)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads an unread selection at once, then converts it and posts a notice', async () => {
    const r = recognizer();
    const plan = { available: false, reason: 'not-recognized' as const, message: 'not read', text: '', lineIndexes: [], strokeIds: ['s1'], waitable: true };
    vi.spyOn(InkAuthoringRegistry.prototype, 'active').mockReturnValue({ blockId: 'ink1' } as never);
    vi.spyOn(InkAuthoringRegistry.prototype, 'convertToTextPlan').mockReturnValue(plan);
    const convert = vi.spyOn(InkAuthoringRegistry.prototype, 'convertSelectionToText').mockReturnValue({ ok: true, blockId: 'ink1', paragraphId: 'p', text: 'x', deleted: 1 });
    // the idle time is far away: only the button may start a run
    start(false, r, 60_000);
    await wait(30);
    host.receive(frame({ type: 'ink-command', command: 'convert-to-text' }));
    await wait(100);
    expect(r.calls).toBe(1);
    expect(convert).toHaveBeenCalledWith('ready');
    expect(posted.filter((m) => m.type === 'notice')).toEqual([{ type: 'notice', message: 'Converted to text. Undo restores the ink.' }]);
  });
});
