import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAVESPHERE_VAULT_FIELDS, SAVESPHERE_VAULT_ITEM_TYPES } from '@dude-devtools/contracts/hub';
import {
  DESTROY_CLOSED, DESTROY_PHRASE, DESTROY_TOKEN_TTL_MS, RECOVERY_CLOSED, VAULT_CLIPBOARD_CLEAR_MS, VAULT_FIELD_SPECS, beginDestroyApply, canApplyDestroy, canDismissRecovery,
  createClipboardGuard, destroyCountRows, draftFields, draftOf, draftsEqual, emptyDraft, formatCountdown, idleNote, reduceDestroy, reduceRecovery, validateDraft,
  type DestroyFlow,
} from './savesphere-vault';
import { SaveSphereError } from './savesphere.port';

const preview = { confirmToken: 'tok', items: 3, trashed: 1, revisions: 4, files: 2 };
const ready = (now = 1_000): DestroyFlow =>
  [{ kind: 'open' } as const, { kind: 'previewed', preview, now } as const].reduce((state: DestroyFlow, event) => reduceDestroy(state, event), DESTROY_CLOSED);
const withPhrase = (flow: DestroyFlow, text = DESTROY_PHRASE): DestroyFlow => reduceDestroy(flow, { kind: 'phrase', text });

describe('vault field specs', () => {
  it('are pinned to the contract field sets of every type', () => {
    for (const type of SAVESPHERE_VAULT_ITEM_TYPES) {
      expect(VAULT_FIELD_SPECS[type].map((spec) => spec.name)).toEqual([...SAVESPHERE_VAULT_FIELDS[type]]);
    }
  });

  it('marks the password, the ID number and a secure note body secret and copyable', () => {
    const secret = (type: 'credential' | 'id-record' | 'secure-note') => VAULT_FIELD_SPECS[type].filter((spec) => spec.secret).map((spec) => spec.name);
    expect(secret('credential')).toEqual(['password']);
    expect(secret('id-record')).toEqual(['number']);
    expect(secret('secure-note')).toEqual(['body']);
    expect(VAULT_FIELD_SPECS.credential.find((spec) => spec.name === 'password')).toMatchObject({ input: 'secret', copy: true });
  });
});

describe('vault drafts', () => {
  it('start empty with every field of the type, and an emptied field is sent empty so an update clears it', () => {
    expect(emptyDraft('credential').fields).toEqual({ username: '', password: '', url: '', notes: '' });
    const draft = draftOf({ type: 'credential', title: 'T', fields: { username: 'u' } });
    expect(draftFields('credential', draft)).toEqual({ username: 'u', password: '', url: '', notes: '' });
    expect(draftFields('credential', { title: 'x', fields: { username: 'u', bogus: 'no' } })).not.toHaveProperty('bogus');
  });

  it('validates the title and the Hub limits', () => {
    expect(validateDraft('secure-note', emptyDraft('secure-note'))).toMatch(/title/i);
    expect(validateDraft('secure-note', { title: '   ', fields: {} })).toMatch(/title/i);
    expect(validateDraft('secure-note', { title: 'x'.repeat(201), fields: {} })).toMatch(/200/);
    expect(validateDraft('secure-note', { title: 'ok', fields: { body: 'a'.repeat(1024 * 1024 + 1) } })).toMatch(/1 MiB/);
    expect(validateDraft('secure-note', { title: 'ok', fields: { body: 'a'.repeat(1024 * 1024) } })).toBeNull();
    expect(validateDraft('credential', { title: 'ok', fields: { notes: 'a'.repeat(64 * 1024 + 1) } })).toMatch(/64 KiB/);
    expect(validateDraft('secure-note', { title: 'ok', fields: { body: 'fine' } })).toBeNull();
    expect(draftsEqual('secure-note', { title: 'a', fields: { body: 'b' } }, { title: 'a', fields: { body: 'b' } })).toBe(true);
    expect(draftsEqual('secure-note', { title: 'a', fields: { body: 'b' } }, { title: 'a', fields: { body: 'c' } })).toBe(false);
  });
});

describe('the idle countdown', () => {
  it('formats the remaining time and never goes negative', () => {
    expect(formatCountdown(272_000)).toBe('4:32');
    expect(formatCountdown(59_001)).toBe('1:00');
    expect(formatCountdown(-5)).toBe('0:00');
    expect(idleNote(60_000)).toContain('1:00');
    expect(idleNote(0)).toBe('Locking now.');
  });
});

describe('the clipboard guard', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = (initial = '') => {
    let clipboard = initial;
    const announce = vi.fn();
    const write = vi.fn(async (text: string) => void (clipboard = text));
    const read = vi.fn(async () => clipboard);
    const guard = createClipboardGuard({ write, read, setTimer: (cb, ms) => setTimeout(cb, ms), clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>), announce });
    return { guard, announce, write, read, now: () => clipboard, set: (text: string) => void (clipboard = text) };
  };

  it('writes only when copy is called and clears after 30 seconds if the clipboard still holds the value', async () => {
    const { guard, now, announce } = make();
    expect(now()).toBe('');
    await guard.copy('s3cret', 'Password');
    expect(now()).toBe('s3cret');
    expect(announce).toHaveBeenLastCalledWith(expect.stringContaining('clears in 30 seconds'));
    await vi.advanceTimersByTimeAsync(VAULT_CLIPBOARD_CLEAR_MS - 1);
    expect(now()).toBe('s3cret');
    await vi.advanceTimersByTimeAsync(1);
    expect(now()).toBe('');
    expect(announce).toHaveBeenLastCalledWith('The clipboard was cleared.');
    expect(guard.pending()).toBe(false);
  });

  it('never puts the value in an announcement', async () => {
    const { guard, announce } = make();
    await guard.copy('s3cret', 'Password');
    await vi.advanceTimersByTimeAsync(VAULT_CLIPBOARD_CLEAR_MS);
    expect(JSON.stringify(announce.mock.calls)).not.toContain('s3cret');
  });

  it('leaves a clipboard that now holds something else alone', async () => {
    const { guard, now, set, announce } = make();
    await guard.copy('s3cret', 'Password');
    set('something the owner copied later');
    await vi.advanceTimersByTimeAsync(VAULT_CLIPBOARD_CLEAR_MS);
    expect(now()).toBe('something the owner copied later');
    expect(announce).toHaveBeenLastCalledWith(expect.stringContaining('left alone'));
  });

  it('clears anyway when the browser will not let the page read the clipboard', async () => {
    const { guard, now, read } = make();
    read.mockRejectedValue(new Error('denied'));
    await guard.copy('s3cret', 'Password');
    await vi.advanceTimersByTimeAsync(VAULT_CLIPBOARD_CLEAR_MS);
    expect(now()).toBe('');
  });

  it('restarts the timer on a second copy and clears the new value only', async () => {
    const { guard, now } = make();
    await guard.copy('first', 'Password');
    await vi.advanceTimersByTimeAsync(20_000);
    await guard.copy('second', 'Username');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(now()).toBe('second');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(now()).toBe('');
  });

  it('flush runs the same check now (lock, leaving the page) and cancels the timer', async () => {
    const { guard, now, write } = make();
    await guard.copy('s3cret', 'Password');
    await guard.flush();
    expect(now()).toBe('');
    write.mockClear();
    await vi.advanceTimersByTimeAsync(VAULT_CLIPBOARD_CLEAR_MS);
    expect(write).not.toHaveBeenCalled();
  });

  it('reports a refused copy and starts no timer', async () => {
    const { guard, announce, write } = make();
    write.mockRejectedValueOnce(new Error('denied'));
    expect(await guard.copy('s3cret', 'Password')).toBe(false);
    expect(announce).toHaveBeenLastCalledWith(expect.stringContaining('could not be copied'));
    expect(guard.pending()).toBe(false);
  });
});

describe('the recovery key panel reducer', () => {
  const shown = reduceRecovery(RECOVERY_CLOSED, { kind: 'show', key: 'KEY-1', origin: 'create' });

  it('shows the key and cannot be dismissed before the acknowledgement', () => {
    expect(shown).toMatchObject({ phase: 'shown', key: 'KEY-1', acknowledged: false });
    expect(canDismissRecovery(shown)).toBe(false);
    expect(reduceRecovery(shown, { kind: 'dismiss' })).toBe(shown);
  });

  it('dismisses after the acknowledgement and the closed state holds no key', () => {
    const done = reduceRecovery(reduceRecovery(shown, { kind: 'acknowledge', acknowledged: true }), { kind: 'dismiss' });
    expect(done).toEqual(RECOVERY_CLOSED);
    expect(JSON.stringify(done)).not.toContain('KEY-1');
  });

  it('un-ticking the acknowledgement blocks dismissal again', () => {
    const ticked = reduceRecovery(shown, { kind: 'acknowledge', acknowledged: true });
    expect(canDismissRecovery(reduceRecovery(ticked, { kind: 'acknowledge', acknowledged: false }))).toBe(false);
  });

  it('force-clear (lock, sign-out, leaving) drops the key even when it was not saved', () => {
    expect(reduceRecovery(shown, { kind: 'force-clear' })).toEqual(RECOVERY_CLOSED);
  });

  it('ignores acknowledge and copy while closed, and a rotate key is marked as such', () => {
    expect(reduceRecovery(RECOVERY_CLOSED, { kind: 'acknowledge', acknowledged: true })).toBe(RECOVERY_CLOSED);
    expect(reduceRecovery(RECOVERY_CLOSED, { kind: 'copied' })).toBe(RECOVERY_CLOSED);
    expect(reduceRecovery(RECOVERY_CLOSED, { kind: 'show', key: 'K', origin: 'rotate' }).origin).toBe('rotate');
  });
});

describe('the destroy flow reducer (the confirmation boundary)', () => {
  it('walks open, previewing, ready with counts and the token held only in ready', () => {
    const previewing = reduceDestroy(DESTROY_CLOSED, { kind: 'open' });
    expect(previewing.phase).toBe('previewing');
    expect(previewing.token).toBeNull();
    const flow = ready();
    expect(flow).toMatchObject({ phase: 'ready', token: 'tok', counts: { items: 3, trashed: 1, revisions: 4 } });
    expect(destroyCountRows(flow.counts!).map((row) => row.value)).toEqual(['3', '1', '4', '2']);
  });

  it('cannot apply without a preview, without the phrase, with a wrong phrase or with a stale preview', () => {
    expect(beginDestroyApply(DESTROY_CLOSED, 0)).toBeNull();
    expect(beginDestroyApply(reduceDestroy(DESTROY_CLOSED, { kind: 'open' }), 0)).toBeNull();
    expect(beginDestroyApply(ready(), 1_001)).toBeNull();
    expect(beginDestroyApply(withPhrase(ready(), 'destroy'), 1_001)).toBeNull();
    expect(beginDestroyApply(withPhrase(ready(), 'Destroy Vault'), 1_001)).toBeNull();
    expect(beginDestroyApply(withPhrase(ready(1_000)), 1_000 + DESTROY_TOKEN_TTL_MS)).toBeNull();
    expect(canApplyDestroy(withPhrase(ready(1_000)), 1_000 + DESTROY_TOKEN_TTL_MS - 1)).toBe(true);
  });

  it('hands the token over once: the next state holds none and cannot apply again', () => {
    const begun = beginDestroyApply(withPhrase(ready()), 2_000)!;
    expect(begun.confirmToken).toBe('tok');
    expect(begun.next).toMatchObject({ phase: 'applying', token: null });
    expect(beginDestroyApply(begun.next, 2_001)).toBeNull();
  });

  it('accepts the phrase with surrounding spaces and ignores phrase edits outside ready', () => {
    expect(canApplyDestroy(withPhrase(ready(), `  ${DESTROY_PHRASE} `), 1_001)).toBe(true);
    expect(withPhrase(DESTROY_CLOSED, DESTROY_PHRASE).phrase).toBe('');
  });

  it('a failed apply ends in failed with no token (a new preview is required) and a result closes it out', () => {
    const applying = beginDestroyApply(withPhrase(ready()), 2_000)!.next;
    const failed = reduceDestroy(applying, { kind: 'apply-failed', error: new SaveSphereError('rejected', 'x', 'confirmation-required') });
    expect(failed).toMatchObject({ phase: 'failed', token: null });
    expect(beginDestroyApply(withPhrase(failed), 2_001)).toBeNull();
    expect(reduceDestroy(applying, { kind: 'applied', result: { items: 3, revisions: 4 } })).toMatchObject({ phase: 'done', token: null, result: { items: 3 } });
  });

  it('cannot be closed while applying, and results or failures are ignored outside applying', () => {
    const applying = beginDestroyApply(withPhrase(ready()), 2_000)!.next;
    expect(reduceDestroy(applying, { kind: 'close' })).toBe(applying);
    expect(reduceDestroy(applying, { kind: 'open' })).toBe(applying);
    expect(reduceDestroy(ready(), { kind: 'applied', result: { items: 1, revisions: 1 } }).phase).toBe('ready');
  });
});
