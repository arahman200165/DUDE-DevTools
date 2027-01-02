import { DeviceStoreError } from './agent-host';
import { PROVISION_CONFIRMATION_MS, parseProvisionRequest } from './hub-provision';
import { SECRET_PASSPHRASE, SessionError, setupProvision } from './hub-provision.fixture';

/**
 * The Destructive-Action Contract's boundary in main for the Hub maintenance steps (Milestone 1118): an apply is accepted only for the confirmation the matching
 * preview of this session returned (same destination, 60 seconds, once); the folder comes only from the native dialog; starting the service is its own elevated
 * command and reading its state elevates nothing.
 */
const preview = (token: string) => ({ confirmToken: token, expiresAt: 'later', consequenceClass: ['system-config'], summary: {} });
const serve = (op: string): unknown => (op.endsWith('-preview') && op.startsWith('maint-') ? preview(`tok-${op}`) : op.startsWith('maint-') ? {} : undefined);
const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try { await promise; } catch (error) { return (error as DeviceStoreError).code; }
  throw new Error('did not reject');
};
const APPLIES = [
  { step: 'maint-remove', destination: 'd-1', confirmToken: 'tok-maint-remove-preview' },
  { step: 'maint-prune', destination: 'd-1', confirmToken: 'tok-maint-prune-preview' },
  { step: 'maint-passphrase', confirmToken: 'tok-maint-passphrase-preview', passphrase: SECRET_PASSPHRASE },
  { step: 'maint-cleanup', confirmToken: 'tok-maint-cleanup-preview' },
  { step: 'maint-stop', confirmToken: 'tok-maint-stop-preview' },
] as const;
const PREVIEWS = [
  { step: 'maint-remove-preview', destination: 'd-1' }, { step: 'maint-prune-preview', destination: 'd-1' },
  { step: 'maint-passphrase-preview' }, { step: 'maint-cleanup-preview' }, { step: 'maint-stop-preview' },
] as const;

describe('hub maintenance confirmation boundary', () => {
  it('sends no apply without its preview', async () => {
    const t = setupProvision({ serve });
    await t.controller.open();
    for (const apply of APPLIES) expect(await codeOf(t.controller.step(apply))).toBe('stale-preview');
    expect(t.ops()).toEqual(['status']);
  });

  it('accepts each apply once, within 60 seconds, for the destination previewed', async () => {
    const t = setupProvision({ serve });
    await t.controller.open();
    for (const [i, apply] of APPLIES.entries()) {
      await t.controller.step(PREVIEWS[i]!);
      t.clock.t += PROVISION_CONFIRMATION_MS + 1;
      expect(await codeOf(t.controller.step(apply))).toBe('stale-preview');
      await t.controller.step(PREVIEWS[i]!);
      await t.controller.step(apply);
      expect(await codeOf(t.controller.step(apply))).toBe('stale-preview');
    }
    await t.controller.step({ step: 'maint-remove-preview', destination: 'd-1' });
    expect(await codeOf(t.controller.step({ step: 'maint-remove', destination: 'd-2', confirmToken: 'tok-maint-remove-preview' }))).toBe('stale-preview');
    expect(t.ops().filter((op) => APPLIES.some((a) => a.step === op))).toEqual(APPLIES.map((a) => a.step));
  });

  it('takes the folder from the native dialog only, and keeps the passphrase out of errors', async () => {
    expect(parseProvisionRequest({ step: 'maint-add-folder', passphrase: 'x', folder: 'C:/evil' })).toBeNull();
    const t = setupProvision({ serve: (op) => { if (op === 'maint-add-folder') throw new SessionError('refused', `bad ${SECRET_PASSPHRASE}`); return undefined; } });
    await t.controller.open();
    expect(await codeOf(t.controller.step({ step: 'maint-add-folder', passphrase: SECRET_PASSPHRASE }))).toBe('bad-request');
    await t.controller.chooseBackupFolder();
    const error = await t.controller.step({ step: 'maint-add-folder', passphrase: SECRET_PASSPHRASE }).then(() => null, (e: Error) => e);
    expect(error!.message).not.toContain(SECRET_PASSPHRASE);
    expect(t.sent.at(-1)!.params).toEqual({ passphrase: SECRET_PASSPHRASE, folder: 'D:\\Hub backups' });
  });

  it('elevates only to start the service, with a fixed command, and reads its state without elevation', async () => {
    const t = setupProvision({ exitWithoutConnecting: 0 });
    const calls: string[] = [];
    const inner = t.deps.exec;
    t.deps.exec = (file, args, options) => {
      calls.push(file);
      return file === 'sc.exe' ? Promise.resolve({ stdout: '        STATE              : 1  STOPPED', code: 0 }) : inner(file, args, options);
    };
    expect(await t.controller.serviceState()).toEqual({ state: 'stopped' });
    expect(calls).toEqual(['sc.exe']);
    expect(t.elevated).toEqual([]);
    await t.controller.startService();
    expect(t.elevated).toHaveLength(1);
    expect(JSON.parse(t.elevated[0]!.env!['DUDE_ELEVATE_ARGS']!).slice(0, 2)).toEqual(['service', 'start']);
  });
});
