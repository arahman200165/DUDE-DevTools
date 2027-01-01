import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { fakeElectronBridge } from '../../../core/platform/testing/fake-electron-bridge';
import { EDITOR_PAYLOAD_SOURCE, EDITOR_SAVE_HANDLER } from '../../../core/savesphere/editor-session/editor-session.service';
import { editorPayload, editorSession, fakeEditorBridge } from '../../../core/savesphere/editor-session/editor-session.spec-helper';
import { SaveSphereExternalEditor } from './savesphere-external-editor';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 0));
  }
};

/**
 * After a click, waits (bounded) until `check` holds, re-rendering while it waits, then flushes. A fixed number of turns is not enough on a
 * loaded CI runner: the open and stop paths are asynchronous all the way to the bridge.
 */
const settleUntil = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }, check: () => void): Promise<void> => {
  await vi.waitFor(async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    check();
  }, { timeout: 5000, interval: 10 });
  await flush(fixture);
};

async function render(bridge: ReturnType<typeof fakeEditorBridge> | undefined, options: { editable?: boolean; payload?: ReturnType<typeof editorPayload> | null } = {}) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      { provide: PLATFORM_BRIDGE, useValue: { get: () => (bridge === undefined ? fakeElectronBridge() : fakeElectronBridge({ savesphereEditor: bridge })) } },
      { provide: EDITOR_PAYLOAD_SOURCE, useValue: () => ({ build: async (id: string) => (options.payload === undefined ? editorPayload(id) : options.payload) }) },
      { provide: EDITOR_SAVE_HANDLER, useValue: () => ({ handle: vi.fn(async (e: { eventId: string }) => ({ eventId: e.eventId, outcome: 'ignored' as const })) }) },
    ],
  });
  const fixture = TestBed.createComponent(SaveSphereExternalEditor);
  fixture.componentRef.setInput('itemId', 'item-00000001');
  fixture.componentRef.setInput('editable', options.editable ?? true);
  fixture.detectChanges();
  // The session service is a lazy chunk; `status` is the first thing it asks the bridge for, so wait for that rather than a number of turns.
  if (bridge !== undefined) await settleUntil(fixture, () => expect(bridge.status).toHaveBeenCalled());
  else await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const q = (id: string): HTMLElement | null => root.querySelector(`[data-testid="${id}"]`);
  return { fixture, root, q };
}

// The settle bound above is 5 s, the same as the default test timeout, so on a loaded runner the test timeout fired before the bound could.
// Each test gets 20 s; the bound stays at 5 s per wait.
describe('SaveSphereExternalEditor (Milestone 921)', { timeout: 20_000 }, () => {
  it('renders nothing where the desktop bridge has no external editor (Pages, web, Hub web, older desktops)', async () => {
    const { root } = await render(undefined);
    expect(root.textContent?.trim()).toBe('');
    expect(root.querySelector('button')).toBeNull();
  });

  it('shows the action, opens the note, and then says in a glyph and words that it is being edited and changes sync back', async () => {
    const bridge = fakeEditorBridge();
    const { fixture, q } = await render(bridge);
    const open = q('external-editor-open') as HTMLButtonElement;
    expect(open.textContent).toContain('Open in external editor');
    open.click();
    await settleUntil(fixture, () => expect(bridge.open).toHaveBeenCalledTimes(1));
    expect(q('external-editor-open')).toBeNull();
    expect(q('external-editor-word')?.textContent).toBe('Editing');
    expect(q('external-editor-headline')?.textContent).toBe('Editing in your default app - changes sync back');
    expect(q('external-editor-indicator')?.querySelector('app-status-glyph')?.getAttribute('data-glyph')).toBe('info');
    const live = q('external-editor-live')!;
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('Editing in your default app. Changes sync back.');
    (q('external-editor-stop') as HTMLButtonElement).click();
    await settleUntil(fixture, () => expect(bridge.stop).toHaveBeenCalledWith({ itemId: 'item-00000001' }));
    expect(q('external-editor-indicator')).toBeNull();
    expect(q('external-editor-open')).not.toBeNull();
  });

  it('shows a session main already holds (the window was reloaded) with no open button', async () => {
    const { q } = await render(fakeEditorBridge([editorSession({ lastSyncedAt: new Date(Date.now() - 5 * 60_000).toISOString(), saves: 2 })]));
    expect(q('external-editor-word')?.textContent).toBe('Editing');
    expect(q('external-editor-detail')?.textContent).toContain('Last save came back 5 min ago.');
  });

  it('needs attention is a warning glyph plus the words, announced politely; stop asks a second step before it discards', async () => {
    const bridge = fakeEditorBridge([editorSession({ state: 'needs-attention', reason: 'conflict', conflicts: 1 })]);
    bridge.state.stopAnswer = { stopped: false, unsynced: true };
    const { fixture, q } = await render(bridge);
    expect(q('external-editor-word')?.textContent).toBe('Needs attention');
    expect(q('external-editor-indicator')?.querySelector('app-status-glyph')?.getAttribute('data-glyph')).toBe('warning');
    expect(q('external-editor-headline')?.textContent).toBe('A save conflicts with changes made here');
    expect(q('external-editor-live')?.textContent).toBe('Needs attention. A save conflicts with changes made here.');
    expect(q('external-editor-stop')?.textContent?.trim()).toBe('Stop editing');
    (q('external-editor-stop') as HTMLButtonElement).click();
    await settleUntil(fixture, () => expect(bridge.stop).toHaveBeenLastCalledWith({ itemId: 'item-00000001' }));
    expect(q('external-editor-stop')?.textContent?.trim()).toBe('Stop and discard');
    expect(q('external-editor-detail')?.textContent).toContain('discards the saved text');
    (q('external-editor-stop') as HTMLButtonElement).click();
    await settleUntil(fixture, () => expect(bridge.stop).toHaveBeenLastCalledWith({ itemId: 'item-00000001', discard: true }));
    expect(q('external-editor-indicator')).toBeNull();
  });

  it('a closed failure is a sentence, not a path or a code', async () => {
    const bridge = fakeEditorBridge();
    bridge.state.openError = 'open-failed';
    const { fixture, q } = await render(bridge);
    (q('external-editor-open') as HTMLButtonElement).click();
    await settleUntil(fixture, () => expect(q('external-editor-error')).not.toBeNull());
    expect(q('external-editor-error')?.getAttribute('role')).toBe('alert');
    expect(q('external-editor-error')?.textContent).toContain('No app could open the Markdown copy');
    expect(q('external-editor-error')?.textContent).not.toContain('open-failed');
    expect(q('external-editor-open')).not.toBeNull();
  });

  it('a click before the session service has loaded still opens the note', async () => {
    const bridge = fakeEditorBridge();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_BRIDGE, useValue: { get: () => fakeElectronBridge({ savesphereEditor: bridge }) } },
        { provide: EDITOR_PAYLOAD_SOURCE, useValue: () => ({ build: async (id: string) => editorPayload(id) }) },
        { provide: EDITOR_SAVE_HANDLER, useValue: () => ({ handle: vi.fn() }) },
      ],
    });
    const fixture = TestBed.createComponent(SaveSphereExternalEditor);
    fixture.componentRef.setInput('itemId', 'item-00000001');
    fixture.detectChanges();
    ((fixture.nativeElement as HTMLElement).querySelector('[data-testid="external-editor-open"]') as HTMLButtonElement).click();
    await settleUntil(fixture, () => expect(bridge.open).toHaveBeenCalledTimes(1));
  });

  it('a trashed note cannot be opened', async () => {
    const { q } = await render(fakeEditorBridge(), { editable: false });
    expect((q('external-editor-open') as HTMLButtonElement).disabled).toBe(true);
  });

  it('closing the note stops its session', async () => {
    const bridge = fakeEditorBridge([editorSession()]);
    const { fixture } = await render(bridge);
    fixture.destroy();
    await vi.waitFor(() => expect(bridge.stop).toHaveBeenCalledWith({ itemId: 'item-00000001' }));
  });
});
