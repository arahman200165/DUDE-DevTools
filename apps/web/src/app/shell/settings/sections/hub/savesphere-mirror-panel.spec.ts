import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeMirrorBridge, mirrorGrant, mirrorPreview, provideMirrorBridge, type ProvideMirrorOptions } from '../../../../core/savesphere/mirror/savesphere-mirror.spec-helper';
import { MIRROR_REVIEW_TTL_MS } from '../../../../core/savesphere/mirror/savesphere-mirror';
import { WorkDeviceService } from '../../../../core/savesphere/savesphere-work-device.service';
import { SaveSphereMirrorPanel } from './savesphere-mirror-panel';
import { allById, byId, settle } from './savesphere-import.spec-helper';

async function setup(options: ProvideMirrorOptions = {}, workDevice = false) {
  localStorage.clear();
  TestBed.resetTestingModule();
  const provided = provideMirrorBridge(options);
  if (workDevice) TestBed.inject(WorkDeviceService).enabled.set(true);
  const fixture = TestBed.createComponent(SaveSphereMirrorPanel);
  const el = fixture.nativeElement as HTMLElement;
  await settle(fixture);
  return { fixture, el, ...provided };
}
type Fx = { whenStable(): Promise<unknown>; detectChanges(): void };
const click = async (fixture: Fx, el: HTMLElement, id: string): Promise<void> => { (byId(el, id) as HTMLButtonElement).click(); await settle(fixture); };
const tick = async (fixture: Fx, input: HTMLElement | null, checked: boolean): Promise<void> => {
  (input as HTMLInputElement).checked = checked;
  input?.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(fixture);
};
async function previewed(options: ProvideMirrorOptions = {}, workDevice = false) {
  const ctx = await setup(options, workDevice);
  await click(ctx.fixture, ctx.el, 'mirror-pick');
  await click(ctx.fixture, ctx.el, 'mirror-preview');
  return ctx;
}

describe('Markdown mirror panel (desktop)', () => {
  // Only the expiry test fakes time; faking setTimeout for every test could hang whenStable() on a loaded runner.
  afterEach(() => { vi.useRealTimers(); });

  it('renders nothing without the mirror bridge or without the folder picker', async () => {
    expect(byId((await setup({ present: false })).el, 'mirror')).toBeNull();
    expect(byId((await setup({ present: 'no-fs' })).el, 'mirror')).toBeNull();
  });

  it('says what it does and the standing promise, and calls nothing until asked', async () => {
    const { el, mirror, fs } = await setup();
    expect(byId(el, 'mirror')?.querySelector('h3')?.textContent).toBe('Markdown mirror');
    expect(byId(el, 'mirror-standing')?.textContent).toContain('never overwrites your files');
    expect(byId(el, 'mirror-standing')?.textContent).toContain('unchanged files SaveSphere wrote for it are permanently deleted');
    expect(byId(el, 'mirror-standing')?.textContent).toContain('A file you edited is kept');
    expect(byId(el, 'mirror-standing')?.textContent).toContain('Recycle Bin');
    expect(fs.pickDirectory).not.toHaveBeenCalled();
    expect(mirror.preview).not.toHaveBeenCalled();
    expect(mirror.confirm).not.toHaveBeenCalled();
    expect(byId(el, 'mirror-grants')).toBeNull();
  });

  it('picks with the native picker, offers all notebooks or a checklist of live notebooks, and previews that folder', async () => {
    const { fixture, el, mirror, fs, replica } = await setup();
    await click(fixture, el, 'mirror-pick');
    expect(fs.pickDirectory).toHaveBeenCalledTimes(1);
    expect(replica.listCollections).toHaveBeenCalled();
    expect(byId(el, 'mirror-folder')?.textContent).toBe('vault');
    expect((byId(el, 'mirror-all') as HTMLInputElement).checked).toBe(true);
    expect(byId(el, 'mirror-notebooks')).toBeNull();
    await tick(fixture, byId(el, 'mirror-all'), false);
    expect(allById(el, 'mirror-notebooks').length).toBe(1);
    expect(byId(el, 'mirror-nb-c1')).not.toBeNull();
    expect(byId(el, 'mirror-nb-c2')).not.toBeNull();
    expect(byId(el, 'mirror-nb-c3')).toBeNull();
    expect(byId(el, 'mirror-nb-c4')).toBeNull();
    await tick(fixture, byId(el, 'mirror-nb-c2'), true);
    await click(fixture, el, 'mirror-preview');
    expect(mirror.preview).toHaveBeenCalledWith({ rootPath: 'C:\\notes\\vault', scope: { all: false, notebookIds: ['c2'] } });
    expect(mirror.confirm).not.toHaveBeenCalled();
  });

  it('previews all notebooks, shows the counts as data and says nothing was written', async () => {
    const { el, mirror } = await previewed();
    expect(mirror.preview).toHaveBeenCalledWith({ rootPath: 'C:\\notes\\vault', scope: { all: true } });
    expect(byId(el, 'mirror-summary')?.textContent).toBe('7 files would be written: 6 notes and 1 bookmark.');
    expect(byId(el, 'mirror-review-notebooks')?.textContent).toContain('Work');
    expect(byId(el, 'mirror-samples')?.textContent).toContain('Home/b.md');
    expect(byId(el, 'mirror-nothing')?.textContent).toBe('Nothing has been written yet.');
    expect(byId(el, 'mirror-live')?.textContent).toContain('Nothing has been written yet');
    expect(byId(el, 'mirror-review-folder')?.textContent).toBe('vault');
    expect(byId(el, 'mirror-collisions')).toBeNull();
  });

  it('shows collisions, lengthened and flattened names and file items when the preview has them', async () => {
    const mirror = fakeMirrorBridge();
    const ctx = await setup({ mirror });
    mirror.preview.mockImplementationOnce(async () => ({ ok: true as const, result: mirrorPreview({ collisions: 2, lengthenedNames: 1, flattened: 3, fileItems: 4 }) }));
    await click(ctx.fixture, ctx.el, 'mirror-pick');
    await click(ctx.fixture, ctx.el, 'mirror-preview');
    expect(byId(ctx.el, 'mirror-collisions')?.textContent).toContain('never overwritten');
    expect(byId(ctx.el, 'mirror-lengthened')?.textContent).toContain('1 file name gets');
    expect(byId(ctx.el, 'mirror-flattened')?.textContent).toContain('3 notes are written');
    expect(byId(ctx.el, 'mirror-file-items')?.textContent).toContain('4 file items get a page');
  });

  it('a cancelled picker changes nothing', async () => {
    const { fixture, el, mirror } = await setup({ pick: async () => ({ canceled: true }) });
    await click(fixture, el, 'mirror-pick');
    expect(mirror.preview).not.toHaveBeenCalled();
    expect(byId(el, 'mirror-setup')).toBeNull();
    expect(byId(el, 'mirror-live')?.textContent).toContain('No folder was chosen');
  });

  it('with the replica unavailable it says so and offers only all notebooks', async () => {
    for (const collections of ['fail', 'absent'] as const) {
      const { fixture, el, mirror } = await setup({ collections });
      await click(fixture, el, 'mirror-pick');
      expect(byId(el, 'mirror-notebooks-unavailable')?.textContent).toContain('only all notebooks');
      expect((byId(el, 'mirror-all') as HTMLInputElement).disabled).toBe(true);
      expect(byId(el, 'mirror-notebooks')).toBeNull();
      await click(fixture, el, 'mirror-preview');
      expect(mirror.preview).toHaveBeenCalledWith({ rootPath: 'C:\\notes\\vault', scope: { all: true } });
    }
  });

  it('with no notebook ticked it refuses to preview and says why', async () => {
    const { fixture, el, mirror } = await setup();
    await click(fixture, el, 'mirror-pick');
    await tick(fixture, byId(el, 'mirror-all'), false);
    await click(fixture, el, 'mirror-preview');
    expect(mirror.preview).not.toHaveBeenCalled();
    expect(byId(el, 'mirror-error')?.textContent).toContain('at least one notebook');
  });

  it('Start mirroring spends the preview token once, creates the grant and shows its status', async () => {
    const { fixture, el, mirror } = await previewed();
    const start = byId(el, 'mirror-start') as HTMLButtonElement;
    start.click();
    start.click();
    await settle(fixture);
    expect(mirror.confirm).toHaveBeenCalledTimes(1);
    expect(mirror.confirm).toHaveBeenCalledWith({ token: 'tok-1' });
    expect(byId(el, 'mirror-review')).toBeNull();
    expect(byId(el, 'mirror-done')?.textContent).toContain('Mirroring started');
    expect(byId(el, 'mirror-grant-folder')?.textContent).toBe('vault');
    expect(byId(el, 'mirror-grant-status')?.textContent).toContain('Catching up');
    expect(byId(el, 'mirror-grant-status')?.textContent).toContain('~');
  });

  it('words each closed refusal and never the main process text', async () => {
    const { fixture, el, mirror } = await previewed();
    mirror.confirm.mockImplementationOnce(async () => ({ ok: false as const, error: { code: 'overlap', message: 'C:\\secret\\leak' } }));
    await click(fixture, el, 'mirror-start');
    expect(byId(el, 'mirror-error')?.textContent).toContain('overlaps another mirror folder');
    expect(el.textContent).not.toContain('secret');
    expect(byId(el, 'mirror-review')).toBeNull();
    const unknown = await previewed();
    unknown.mirror.confirm.mockImplementationOnce(async () => ({ ok: false as const, error: { code: 'C:\\secret', message: 'x' } }));
    await click(unknown.fixture, unknown.el, 'mirror-start');
    expect(byId(unknown.el, 'mirror-error')?.textContent).toContain('No files were changed');
    expect(unknown.el.textContent).not.toContain('secret');
  });

  it('a refused or throwing preview shows the sentence and keeps no preview', async () => {
    const refused = await setup();
    refused.mirror.preview.mockImplementationOnce(async () => ({ ok: false as const, error: { code: 'empty', message: 'x' } }));
    await click(refused.fixture, refused.el, 'mirror-pick');
    await click(refused.fixture, refused.el, 'mirror-preview');
    expect(byId(refused.el, 'mirror-error')?.textContent).toContain('nothing to write');
    expect(byId(refused.el, 'mirror-review')).toBeNull();
    const thrown = await setup();
    thrown.mirror.preview.mockImplementationOnce(async () => { throw new Error('ipc'); });
    await click(thrown.fixture, thrown.el, 'mirror-pick');
    await click(thrown.fixture, thrown.el, 'mirror-preview');
    expect(byId(thrown.el, 'mirror-error')?.textContent).toContain('not available right now');
  });

  it('a "forbidden" preview forgets the folder so it must be picked again', async () => {
    const { fixture, el, mirror } = await setup();
    mirror.preview.mockImplementationOnce(async () => ({ ok: false as const, error: { code: 'forbidden', message: 'x' } }));
    await click(fixture, el, 'mirror-pick');
    await click(fixture, el, 'mirror-preview');
    expect(byId(el, 'mirror-error')?.textContent).toContain('picked with the folder picker');
    expect(byId(el, 'mirror-setup')).toBeNull();
    expect(byId(el, 'mirror-pick')).not.toBeNull();
  });

  it('the status region is a polite live region with a glyph and a word, plus the counts', async () => {
    const mirror = fakeMirrorBridge({ grants: [mirrorGrant({ needsAttention: 2, recycled: 1, released: 3, workDevice: true })] });
    const { el } = await setup({ mirror });
    const status = byId(el, 'mirror-grant-status') as HTMLElement;
    expect(status.getAttribute('role')).toBe('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toContain('+');
    expect(status.textContent).toContain('Mirroring');
    expect(status.className).toContain('text-success');
    expect(byId(el, 'mirror-grant-attention')?.textContent).toContain('2 files need attention');
    expect(byId(el, 'mirror-grant-recycled')?.textContent).toContain('1 file moved to the Recycle Bin');
    expect(byId(el, 'mirror-grant-released')?.textContent).toContain('3 files released');
    expect(byId(el, 'mirror-grant-work')?.textContent).toContain('work device');
    expect(byId(el, 'mirror-grant-written')?.textContent).toContain('4 files written.');
  });

  it('explains the incoming side in one line and shows conflicts, files too large and deleted files as counts', async () => {
    const mirror = fakeMirrorBridge({ grants: [mirrorGrant({ conflicts: 2, tooLarge: 1, gone: 1, needsAttention: 3 })] });
    const { el } = await setup({ mirror });
    expect(byId(el, 'mirror-incoming-explain')?.textContent).toContain('conflict copy');
    expect(byId(el, 'mirror-grant-incoming')?.textContent).toContain('Watching the folder');
    expect(byId(el, 'mirror-grant-conflicts')?.textContent).toContain('2 files have conflicts');
    expect(byId(el, 'mirror-grant-toolarge')?.textContent).toContain('1 file is too large');
    expect(byId(el, 'mirror-grant-gone')?.textContent).toContain('SaveSphere trash');
  });

  it('lists the files that need attention as data with fixed sentences and opens a conflict copy through main by item, never by path', async () => {
    const mirror = fakeMirrorBridge({ grants: [mirrorGrant({ conflicts: 1, needsAttention: 2 })] });
    mirror.listAttention.mockImplementation(async () => ({ ok: true as const, result: { total: 2, entries: [
      { itemId: 'i1', path: 'Work/<img src=x onerror=alert(1)>.md', reason: 'conflict', conflictPath: 'Work/x (conflict).md', at: '2026-12-09T10:00:00Z' },
      { itemId: 'i2', path: 'b.md', reason: 'path-occupied', conflictPath: null, at: '2026-12-09T10:00:00Z' },
    ] } }));
    const { fixture, el } = await setup({ mirror });
    expect(byId(el, 'mirror-attention-list')).toBeNull();
    await click(fixture, el, 'mirror-attention-toggle');
    const rows = allById(el, 'mirror-attention-row');
    expect(rows).toHaveLength(2);
    expect(allById(el, 'mirror-attention-path')[0]?.textContent).toBe('Work/<img src=x onerror=alert(1)>.md');
    expect(el.querySelector('img')).toBeNull();
    expect(allById(el, 'mirror-attention-sentence')[1]?.textContent).toContain('Another file already has this name');
    expect(allById(el, 'mirror-open-conflict')).toHaveLength(1);
    await click(fixture, el, 'mirror-open-conflict');
    expect(mirror.showConflict).toHaveBeenCalledWith({ grantId: 'g1', itemId: 'i1' });
    await click(fixture, el, 'mirror-attention-toggle');
    expect(byId(el, 'mirror-attention-list')).toBeNull();
  });

  it('shows catching-up progress and follows status events live; unsubscribes on destroy', async () => {
    const mirror = fakeMirrorBridge({ grants: [mirrorGrant({ phase: 'catching-up', initialSync: { done: false, processed: 1, total: 4 } })] });
    const { fixture, el } = await setup({ mirror });
    expect(byId(el, 'mirror-grant-status')?.textContent).toContain('1 of 4 processed');
    expect(mirror.listenerCount).toBe(1);
    mirror.state.grants = [mirrorGrant({ phase: 'idle' })];
    mirror.emitStatus();
    await settle(fixture);
    expect(byId(el, 'mirror-grant-status')?.textContent).toContain('Mirroring');
    mirror.state.grants = [mirrorGrant({ phase: 'unavailable' }), mirrorGrant({ grantId: 'g9', folderName: 'other' })];
    mirror.emitStatus();
    await settle(fixture);
    expect(allById(el, 'mirror-grant').length).toBe(2);
    expect(byId(el, 'mirror-grant-status')?.className).toContain('text-error');
    fixture.destroy();
    expect(mirror.listenerCount).toBe(0);
  });

  it('Stop mirroring is one step that only calls revoke and says the files stay', async () => {
    const mirror = fakeMirrorBridge({ grants: [mirrorGrant()] });
    const { fixture, el } = await setup({ mirror });
    expect(byId(el, 'mirror-stop-note')?.textContent).toContain('keeps every file');
    const stop = byId(el, 'mirror-stop') as HTMLButtonElement;
    stop.click();
    stop.click();
    await settle(fixture);
    expect(mirror.revoke).toHaveBeenCalledTimes(1);
    expect(mirror.revoke).toHaveBeenCalledWith({ grantId: 'g1' });
    expect(mirror.confirm).not.toHaveBeenCalled();
    expect(mirror.preview).not.toHaveBeenCalled();
    expect(byId(el, 'mirror-grant')).toBeNull();
    expect(byId(el, 'mirror-done')?.textContent).toContain('files stay in the folder and nothing was deleted');
  });

  it('a failed stop says so with a fixed sentence and keeps the grant', async () => {
    const mirror = fakeMirrorBridge({ grants: [mirrorGrant()] });
    mirror.revoke.mockImplementationOnce(async () => ({ ok: false as const, error: { code: 'not-found', message: 'C:\\secret' } }));
    const { fixture, el } = await setup({ mirror });
    await click(fixture, el, 'mirror-stop');
    expect(byId(el, 'mirror-error')?.textContent).toContain('no longer exists');
    expect(el.textContent).not.toContain('secret');
  });

  it('the expiry timer re-renders "Preview again", disables Start and spends the token', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { fixture, el, mirror } = await previewed();
    await vi.advanceTimersByTimeAsync(MIRROR_REVIEW_TTL_MS);
    await settle(fixture);
    expect(byId(el, 'mirror-expired')).not.toBeNull();
    expect((byId(el, 'mirror-start') as HTMLButtonElement).disabled).toBe(true);
    expect(byId(el, 'mirror-preview')?.textContent).toContain('Preview again');
    expect(byId(el, 'mirror-live')?.textContent).toContain('expired');
    await click(fixture, el, 'mirror-start');
    expect(mirror.confirm).not.toHaveBeenCalled();
    await click(fixture, el, 'mirror-preview');
    expect(mirror.preview).toHaveBeenCalledTimes(2);
    expect(byId(el, 'mirror-expired')).toBeNull();
    await click(fixture, el, 'mirror-start');
    expect(mirror.confirm).toHaveBeenCalledWith({ token: 'tok-2' });
  });

  it('on a work device Start stays disabled until the employer reminder is ticked', async () => {
    const { fixture, el, mirror } = await previewed({}, true);
    expect(byId(el, 'employer-reminder')).not.toBeNull();
    expect((byId(el, 'mirror-start') as HTMLButtonElement).disabled).toBe(true);
    await tick(fixture, byId(el, 'employer-reminder-ack'), true);
    expect((byId(el, 'mirror-start') as HTMLButtonElement).disabled).toBe(false);
    await click(fixture, el, 'mirror-start');
    expect(mirror.confirm).toHaveBeenCalledTimes(1);
  });

  it('off a work device there is no reminder and Start is available at once', async () => {
    const { el } = await previewed();
    expect(byId(el, 'employer-reminder')).toBeNull();
    expect((byId(el, 'mirror-start') as HTMLButtonElement).disabled).toBe(false);
  });

  it('Change notebooks starts from the grant\'s scope, picks the folder again, and a changed preview says it needs a new confirmation', async () => {
    const mirror = fakeMirrorBridge({ grants: [mirrorGrant({ scope: { all: false, notebookIds: ['c1'] } })] });
    const { fixture, el, fs } = await setup({ mirror });
    await click(fixture, el, 'mirror-change');
    expect(fs.pickDirectory).toHaveBeenCalledTimes(1);
    expect(byId(el, 'mirror-change-note')?.textContent).toContain('new preview and a new confirmation');
    expect((byId(el, 'mirror-all') as HTMLInputElement).checked).toBe(false);
    expect((byId(el, 'mirror-nb-c1') as HTMLInputElement).checked).toBe(true);
    await tick(fixture, byId(el, 'mirror-nb-c2'), true);
    await click(fixture, el, 'mirror-preview');
    expect(mirror.preview).toHaveBeenCalledWith({ rootPath: 'C:\\notes\\vault', scope: { all: false, notebookIds: ['c1', 'c2'] } });
    expect(byId(el, 'mirror-review-change')?.textContent).toContain('already has a mirror');
    expect(byId(el, 'mirror-start')?.textContent).toContain('Change notebooks');
    expect(mirror.confirm).not.toHaveBeenCalled();
    await click(fixture, el, 'mirror-start');
    expect(mirror.confirm).toHaveBeenCalledTimes(1);
    expect(mirror.state.grants[0]?.scope).toEqual({ all: false, notebookIds: ['c1', 'c2'] });
    expect(mirror.state.grants.length).toBe(1);
  });

  it('changing a tick after a preview drops it: a new preview is needed before Start exists', async () => {
    const { fixture, el, mirror } = await previewed();
    expect(byId(el, 'mirror-start')).not.toBeNull();
    await tick(fixture, byId(el, 'mirror-all'), false);
    expect(byId(el, 'mirror-review')).toBeNull();
    expect(byId(el, 'mirror-start')).toBeNull();
    expect(byId(el, 'mirror-live')?.textContent).toContain('Preview again');
    expect(mirror.confirm).not.toHaveBeenCalled();
  });

  it('Cancel drops the preview and the folder without calling confirm', async () => {
    const { fixture, el, mirror } = await previewed();
    await click(fixture, el, 'mirror-cancel');
    expect(byId(el, 'mirror-review')).toBeNull();
    expect(byId(el, 'mirror-setup')).toBeNull();
    expect(mirror.confirm).not.toHaveBeenCalled();
  });
});
