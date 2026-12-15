import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIRROR_ACTION, MIRROR_CONSEQUENCE_CLASS, MIRROR_REVIEW_TTL_MS } from '../../../../core/savesphere/mirror/savesphere-mirror';
import { fakeMirrorBridge, mirrorGrant, provideMirrorBridge, type ProvideMirrorOptions } from '../../../../core/savesphere/mirror/savesphere-mirror.spec-helper';
import { WorkDeviceService } from '../../../../core/savesphere/savesphere-work-device.service';
import { SaveSphereMirrorPanel } from './savesphere-mirror-panel';
import { byId, settle } from './savesphere-import.spec-helper';

/**
 * Destructive-Action Contract for the Markdown mirror on the desktop (32-SS3, Milestone 919 part B; class `filesystem-write`: the grant makes SaveSphere write files into a folder the owner picked).
 * Step one, picking and previewing, writes nothing; step two, "Start mirroring" inside a fresh preview, is the one gesture that creates the grant, with that preview's single-use token, once. Stopping only
 * removes authority (one step, `revoke` only). Changing the notebooks of a grant is a new preview and a new confirmation.
 */
async function setup(options: ProvideMirrorOptions = {}, workDevice = false) {
  localStorage.clear();
  TestBed.resetTestingModule();
  const provided = provideMirrorBridge(options);
  if (workDevice) TestBed.inject(WorkDeviceService).enabled.set(true);
  const fixture = TestBed.createComponent(SaveSphereMirrorPanel);
  await settle(fixture);
  return { fixture, el: fixture.nativeElement as HTMLElement, ...provided };
}
type Fx = { whenStable(): Promise<unknown>; detectChanges(): void };
const click = async (fixture: Fx, el: HTMLElement, id: string): Promise<void> => { (byId(el, id) as HTMLButtonElement).click(); await settle(fixture); };

describe('Markdown mirror confirmation boundary', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('declares its action and consequence class', () => {
    expect(MIRROR_ACTION).toBe('savesphere.mirror-grant');
    expect([...MIRROR_CONSEQUENCE_CLASS]).toEqual(['filesystem-write']);
  });

  it('rendering and opening the page create nothing and offer no Start', async () => {
    const { el, mirror } = await setup();
    expect(mirror.confirm).not.toHaveBeenCalled();
    expect(mirror.revoke).not.toHaveBeenCalled();
    expect(byId(el, 'mirror-start')).toBeNull();
  });

  it('picking and previewing, however often, never confirm', async () => {
    const { fixture, el, mirror } = await setup();
    await click(fixture, el, 'mirror-pick');
    await click(fixture, el, 'mirror-preview');
    await click(fixture, el, 'mirror-preview');
    expect(mirror.preview).toHaveBeenCalledTimes(2);
    expect(mirror.confirm).not.toHaveBeenCalled();
    expect(byId(el, 'mirror-nothing')?.textContent).toContain('Nothing has been written yet');
  });

  it('Cancel discards the preview without confirming', async () => {
    const { fixture, el, mirror } = await setup();
    await click(fixture, el, 'mirror-pick');
    await click(fixture, el, 'mirror-preview');
    await click(fixture, el, 'mirror-cancel');
    expect(mirror.confirm).not.toHaveBeenCalled();
    expect(byId(el, 'mirror-start')).toBeNull();
  });

  it('with no token (a refused preview) there is nothing to confirm with', async () => {
    const { fixture, el, mirror } = await setup();
    mirror.preview.mockImplementationOnce(async () => ({ ok: false as const, error: { code: 'empty', message: 'x' } }));
    await click(fixture, el, 'mirror-pick');
    await click(fixture, el, 'mirror-preview');
    expect(byId(el, 'mirror-start')).toBeNull();
    expect(mirror.confirm).not.toHaveBeenCalled();
  });

  it('only Start confirms, once, with the token of that preview; a double click is one call', async () => {
    const { fixture, el, mirror } = await setup();
    await click(fixture, el, 'mirror-pick');
    await click(fixture, el, 'mirror-preview');
    const start = byId(el, 'mirror-start') as HTMLButtonElement;
    start.click();
    start.click();
    start.click();
    await settle(fixture);
    expect(mirror.confirm).toHaveBeenCalledTimes(1);
    expect(mirror.confirm).toHaveBeenCalledWith({ token: 'tok-1' });
    expect(byId(el, 'mirror-start')).toBeNull();
    expect(mirror.revoke).not.toHaveBeenCalled();
  });

  it('a refused confirm spends the token: the owner must preview again, and the new preview has a new token', async () => {
    const { fixture, el, mirror } = await setup();
    mirror.confirm.mockImplementationOnce(async () => ({ ok: false as const, error: { code: 'confirmation-required', message: 'x' } }));
    await click(fixture, el, 'mirror-pick');
    await click(fixture, el, 'mirror-preview');
    await click(fixture, el, 'mirror-start');
    expect(byId(el, 'mirror-start')).toBeNull();
    expect(byId(el, 'mirror-error')?.textContent).toContain('Preview again');
    await click(fixture, el, 'mirror-preview');
    await click(fixture, el, 'mirror-start');
    expect(mirror.confirm.mock.calls.map((call) => call[0])).toEqual([{ token: 'tok-1' }, { token: 'tok-2' }]);
  });

  it('an expired preview cannot confirm, whether the timer fired or the click comes first', async () => {
    const { fixture, el, mirror } = await setup();
    await click(fixture, el, 'mirror-pick');
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await click(fixture, el, 'mirror-preview');
    // Run the scheduled expiry without faking the timers used by Angular's whenStable().
    const expiry = timers.mock.calls.find(([, delay]) => delay === MIRROR_REVIEW_TTL_MS)?.[0];
    timers.mockRestore();
    if (typeof expiry !== 'function') throw new Error('Expected a preview expiry timer');
    expiry();
    await settle(fixture);
    expect((byId(el, 'mirror-start') as HTMLButtonElement).disabled).toBe(true);
    (byId(el, 'mirror-start') as HTMLButtonElement).click();
    await settle(fixture);
    expect(mirror.confirm).not.toHaveBeenCalled();

    // The same with the timer held back: the click re-checks the age itself (the pure guard), not just the button.
    const late = await setup();
    await click(late.fixture, late.el, 'mirror-pick');
    await click(late.fixture, late.el, 'mirror-preview');
    const start = byId(late.el, 'mirror-start') as HTMLButtonElement;
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + MIRROR_REVIEW_TTL_MS + 1);
    start.click();
    await settle(late.fixture);
    expect(late.mirror.confirm).not.toHaveBeenCalled();
    expect(byId(late.el, 'mirror-expired')).not.toBeNull();
  });

  it('on a work device the employer reminder gates Start, and the click re-checks it', async () => {
    const { fixture, el, mirror } = await setup({}, true);
    await click(fixture, el, 'mirror-pick');
    await click(fixture, el, 'mirror-preview');
    const start = byId(el, 'mirror-start') as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    // A disabled button cannot be clicked in a browser; call the handler through a dispatched event after force-enabling it to prove the handler guards itself.
    start.disabled = false;
    start.click();
    await settle(fixture);
    expect(mirror.confirm).not.toHaveBeenCalled();
    expect(byId(el, 'mirror-error')?.textContent).toContain('employer allows this');
    (byId(el, 'employer-reminder-ack') as HTMLInputElement).click();
    await settle(fixture);
    await click(fixture, el, 'mirror-start');
    expect(mirror.confirm).toHaveBeenCalledTimes(1);
  });

  it('Stop mirroring is one step and only calls revoke', async () => {
    const mirror = fakeMirrorBridge({ grants: [mirrorGrant()] });
    const { fixture, el } = await setup({ mirror });
    await click(fixture, el, 'mirror-stop');
    expect(mirror.revoke).toHaveBeenCalledTimes(1);
    expect(mirror.revoke).toHaveBeenCalledWith({ grantId: 'g1' });
    expect(mirror.confirm).not.toHaveBeenCalled();
    expect(mirror.preview).not.toHaveBeenCalled();
    expect(mirror.pushItem).not.toHaveBeenCalled();
    expect(byId(el, 'mirror-done')?.textContent).toContain('nothing was deleted');
  });

  it('changing the notebooks of a grant needs a new preview and a new confirmation, and Change alone changes nothing', async () => {
    const mirror = fakeMirrorBridge({ grants: [mirrorGrant()] });
    const { fixture, el } = await setup({ mirror });
    await click(fixture, el, 'mirror-change');
    expect(mirror.preview).not.toHaveBeenCalled();
    expect(mirror.confirm).not.toHaveBeenCalled();
    expect(byId(el, 'mirror-start')).toBeNull();
    await click(fixture, el, 'mirror-preview');
    expect(byId(el, 'mirror-start')).not.toBeNull();
    expect(mirror.state.grants[0]?.scope).toEqual({ all: true });
    // Editing the choice after the preview throws that preview away.
    (byId(el, 'mirror-all') as HTMLInputElement).checked = false;
    byId(el, 'mirror-all')?.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect(byId(el, 'mirror-start')).toBeNull();
    expect(mirror.confirm).not.toHaveBeenCalled();
  });
});
