import { describe, expect, it } from 'vitest';
import {
  CONFIRM_TTL_MS, applyDone, applyFailed, beginApply, beginPreview, canConfirm, closeFlow, idleFlow, previewArrived, previewFailed, setAcknowledged, type TwoStepState,
} from './confirm-flow';

type S = TwoStepState<{ id: string }, { n: number }, string>;
const ready = (now = 1000): S => previewArrived(beginPreview(idleFlow<{ id: string }, { n: number }, string>(), { id: 'x' }), { n: 3 }, 'tok', now);

describe('confirm-flow (the confirmation boundary)', () => {
  it('cannot apply from idle, while previewing or after a failed preview: nothing is sent', () => {
    expect(beginApply(idleFlow<{ id: string }, { n: number }, string>(), 0, false)).toBeNull();
    const previewing = beginPreview(idleFlow<{ id: string }, { n: number }, string>(), { id: 'x' });
    expect(beginApply(previewing, 0, false)).toBeNull();
    expect(beginApply(previewFailed(previewing, 'down'), 0, false)).toBeNull();
  });

  it('applies the request frozen at preview time with the preview token', () => {
    const begun = beginApply(ready(), 1000 + 5_000, false);
    expect(begun?.plan).toEqual({ request: { id: 'x' }, token: 'tok' });
    expect(begun?.state.phase).toBe('applying');
  });

  it('refuses a preview that is 60 seconds old, counted from its arrival', () => {
    expect(canConfirm(ready(0), CONFIRM_TTL_MS - 1, false)).toBe(true);
    expect(canConfirm(ready(0), CONFIRM_TTL_MS, false)).toBe(false);
    expect(beginApply(ready(0), CONFIRM_TTL_MS, false)).toBeNull();
  });

  it('needs the acknowledgement when values are lost, and only then', () => {
    expect(canConfirm(ready(), 1000, true)).toBe(false);
    expect(canConfirm(setAcknowledged(ready(), true), 1000, true)).toBe(true);
    expect(canConfirm(ready(), 1000, false)).toBe(true);
  });

  it('spends the token on any outcome: a failed apply needs a new preview', () => {
    const applying = beginApply(setAcknowledged(ready(), true), 1000, true)!.state;
    const failed = applyFailed(applying, 'stale');
    expect(failed.phase).toBe('failed');
    expect(failed.token).toBeNull();
    expect(canConfirm(failed, 1000, false)).toBe(false);
    const done = applyDone(applying, 'ok');
    expect(done.phase).toBe('done');
    expect(done.token).toBeNull();
  });

  it('ignores a second preview request while one is running and cannot be closed mid-apply', () => {
    const previewing = beginPreview(idleFlow<{ id: string }, { n: number }, string>(), { id: 'x' });
    expect(beginPreview(previewing, { id: 'y' })).toBe(previewing);
    const applying = beginApply(ready(), 1000, false)!.state;
    expect(closeFlow(applying)).toBe(applying);
    expect(closeFlow(ready()).phase).toBe('idle');
  });

  it('only accepts an acknowledgement from a ready preview', () => {
    expect(setAcknowledged(idleFlow<{ id: string }, { n: number }, string>(), true).acknowledged).toBe(false);
  });
});
