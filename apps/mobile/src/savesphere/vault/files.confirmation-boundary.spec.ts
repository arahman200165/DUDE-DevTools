import { describe, expect, it } from 'vitest';
import { createVaultController } from './controller';
import { PICKER_LOCK_AFTER_MS, fieldLimitProblem } from './model';
import { PASSWORD, fakeClipboard, fakeClock, fakeDeviceFiles, fakeHub, flush } from './vault-test-kit';

/** Vault files on Android (Milestone 1088): the two-step delete, a save that only ever writes a new document, and the lock around the system picker. */
async function rig() {
  const clock = fakeClock();
  const hub = fakeHub({ now: clock.now });
  hub.state.seed({ id: 'note-1', type: 'secure-note', title: 'Deeds', fields: { body: '' } });
  const device = fakeDeviceFiles();
  const vault = createVaultController({ hub: hub.port, now: clock.now, clipboard: fakeClipboard(), timers: clock.timers, files: device.port });
  vault.setAvailability({ connected: true, enrolled: true });
  vault.openPrompt();
  await vault.unlock(PASSWORD);
  await vault.openItem('note-1');
  await vault.loadFiles('note-1');
  const calls = (name: string) => hub.state.calls.filter((call) => call.name === name);
  return { clock, hub, device, vault, calls };
}
const rows = (vault: Awaited<ReturnType<typeof rig>>['vault']) => vault.view().files.rows?.map((row) => row.name);

describe('vault file delete is preview then confirm', () => {
  it('confirms nothing without a preview, previews without deleting, and sends the token once', async () => {
    const { vault, calls } = await rig();
    await vault.addFile();
    expect((await vault.confirmFileDelete()).ok).toBe(false);
    await vault.previewFileDelete('file-1');
    expect(calls('deleteFile')).toEqual([]);
    expect(JSON.stringify(vault.view())).not.toContain('confirm-file-1');
    await vault.confirmFileDelete();
    await vault.confirmFileDelete();
    expect(calls('deleteFile')).toHaveLength(1);
    expect(rows(vault)).toEqual([]);
  });

  it('a cancelled or expired preview deletes nothing', async () => {
    const { vault, clock, calls } = await rig();
    await vault.addFile();
    await vault.previewFileDelete('file-1');
    vault.cancelFileDelete();
    await vault.confirmFileDelete();
    await vault.previewFileDelete('file-1');
    clock.advance(61_000);
    expect((await vault.confirmFileDelete()).ok).toBe(false);
    expect(calls('deleteFile')).toEqual([]);
    expect(rows(vault)).toEqual(['scan.pdf']);
  });

  it('a delete that needs a newer password says so and keeps the vault open', async () => {
    const { vault, hub } = await rig();
    await vault.addFile();
    hub.state.stepUpRequired = true;
    expect(await vault.previewFileDelete('file-1')).toMatchObject({ ok: false, kind: 'step-up' });
    expect(vault.view().state).toBe('unlocked');
    expect(vault.view().files.problem).toContain('unlock it again');
  });
});

describe('adding and saving', () => {
  it('uploads the picked bytes and saves them into a new document', async () => {
    const { vault, device } = await rig();
    expect((await vault.addFile()).ok).toBe(true);
    expect(device.closedPicks).toBe(1);
    expect((await vault.saveFile('file-1')).ok).toBe(true);
    expect(device.documents).toEqual([{ name: 'scan.pdf', bytes: [...device.bytes], closed: true, removed: false }]);
  });

  it('a failed write removes the new document', async () => {
    const { vault, device } = await rig();
    await vault.addFile();
    device.failWrite = true;
    expect((await vault.saveFile('file-1')).ok).toBe(false);
    expect(device.documents).toMatchObject([{ removed: true, closed: false }]);
    expect(vault.view().files.progress).toBeNull();
  });

  it('a lock during a save removes the new document and drops the names', async () => {
    const { vault, device } = await rig();
    await vault.addFile();
    const unsubscribe = vault.subscribe(() => { if (vault.view().files.progress?.done) void vault.lock(); });
    expect((await vault.saveFile('file-1')).ok).toBe(false);
    unsubscribe();
    expect(device.documents).toMatchObject([{ removed: true, closed: false }]);
    expect(vault.view().files).toMatchObject({ itemId: null, rows: null });
  });
});

describe('the system picker and the lock', () => {
  it('going to the background for our own picker does not lock, and the next one does', async () => {
    const { vault, device } = await rig();
    device.during = () => { vault.handleAppState('background'); };
    expect((await vault.addFile()).ok).toBe(true);
    expect(vault.view().state).toBe('unlocked');
    vault.handleAppState('background');
    await flush();
    expect(vault.view().state).toBe('locked');
  });

  it('a picker left up for too long locks on return and sends nothing', async () => {
    const { vault, device, clock, calls } = await rig();
    device.during = () => { clock.advance(PICKER_LOCK_AFTER_MS); };
    expect((await vault.addFile()).ok).toBe(false);
    expect(vault.view().state).toBe('locked');
    expect(calls('uploadFile')).toEqual([]);
    expect(device.closedPicks).toBe(1);
  });
});

describe('field limits', () => {
  it('allows a 1 MiB note body and 64 KiB elsewhere, counted in UTF-8 bytes', () => {
    expect(fieldLimitProblem('secure-note', { body: 'a'.repeat(1024 * 1024) })).toBeNull();
    expect(fieldLimitProblem('secure-note', { body: 'é'.repeat(512 * 1024 + 1) })).toContain('1 MiB');
    expect(fieldLimitProblem('credential', { notes: 'a'.repeat(64 * 1024 + 1) })).toContain('64 KiB');
  });
});
