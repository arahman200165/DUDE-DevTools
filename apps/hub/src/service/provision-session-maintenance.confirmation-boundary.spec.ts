import { describe, expect, it } from 'vitest';
import { sessionHarness } from './provision-session-fixture.js';

/**
 * The Destructive-Action Contract's boundary for the maintenance operations of the elevated session (Milestone 1118): removing a backup destination, retention,
 * the passphrase change, file cleanup and stopping the service are a preview that changes nothing, then an apply that needs that preview's confirmation.
 */
const PASSPHRASE = 'correct horse battery staple 42';
const preview = { confirmToken: 'tok-m', expiresAt: 'later', consequenceClass: ['system-config'], summary: { label: 'B' } };
const script = (method: string): unknown => {
  if (method.endsWith('.preview')) return preview;
  switch (method) {
    case 'backup.destination.remove.apply': return { removed: true };
    case 'backup.prune.apply': return { manifests: 1, bytes: 2, kept: 3 };
    case 'backup.rewrap.apply': return { ok: true, results: [{ id: 'd-1', ok: true }] };
    case 'blobs.cleanup.apply': return { deleted: 1, bytes: 2, moreRemain: false };
    case 'backup.destination.list': return { destinations: [{ id: 'd-1', kind: 'local-folder', label: 'B', folder: 'D:\\B', state: { lastOutcome: 'success' } }] };
    case 'security.blocks.list': return { blocks: [] };
    case 'backup.run': return { ok: true, results: [{ destination: 'd-1', ok: true }] };
    default: return undefined;
  }
};
const stops = (h: ReturnType<typeof sessionHarness>): number => h.f.system.calls.filter((c) => /DudeDevToolsHub\.exe stop$/.test(c)).length;

describe('provision session maintenance confirmation boundary', () => {
  it('only previews on a preview, and refuses every apply that carries no confirmation', async () => {
    const h = sessionHarness({ script });
    for (const [op, params] of [['maint-remove', { destination: 'd-1' }], ['maint-prune', { destination: 'd-1' }], ['maint-passphrase', { passphrase: PASSPHRASE }], ['maint-cleanup', {}], ['maint-stop', {}]] as const) {
      expect((await h.ask(op, params)).error.code).toBe('bad-request');
    }
    expect(h.adminCalls()).toEqual([]);
    await h.ask('maint-remove-preview', { destination: 'd-1' });
    await h.ask('maint-prune-preview', { destination: 'd-1' });
    await h.ask('maint-passphrase-preview');
    await h.ask('maint-cleanup-preview');
    await h.ask('maint-stop-preview');
    expect(h.adminCalls().map((c) => c.method)).toEqual(['backup.destination.remove.preview', 'backup.prune.preview', 'backup.rewrap.preview', 'blobs.cleanup.preview']);
    expect(stops(h)).toBe(0);
    await h.close();
  });

  it('sends exactly the confirmation it was given to the Hub, and never echoes a passphrase', async () => {
    const h = sessionHarness({ script });
    expect((await h.ask('maint-remove', { destination: 'd-1', confirmToken: 'tok-m' })).ok).toBe(true);
    expect((await h.ask('maint-prune', { destination: 'd-1', confirmToken: 'tok-m' })).ok).toBe(true);
    const changed = await h.ask('maint-passphrase', { confirmToken: 'tok-m', passphrase: PASSPHRASE });
    expect(changed.result).toEqual({ results: [{ destination: 'd-1', outcome: 'ok', reason: null }] });
    expect(JSON.stringify(changed)).not.toContain(PASSPHRASE);
    expect((await h.ask('maint-cleanup', { confirmToken: 'tok-m' })).ok).toBe(true);
    expect(h.adminCalls().map((c) => [c.method, c.params['confirmToken']])).toEqual([
      ['backup.destination.remove.apply', 'tok-m'], ['backup.prune.apply', 'tok-m'], ['backup.rewrap.apply', 'tok-m'], ['blobs.cleanup.apply', 'tok-m'],
    ]);
    await h.close();
  });

  it('stops the service only with the confirmation of its own preview, once', async () => {
    const h = sessionHarness({ script });
    expect((await h.ask('maint-stop', { confirmToken: 'guess' })).error.code).toBe('confirmation-required');
    const first = await h.ask('maint-stop-preview');
    expect((await h.ask('maint-stop', { confirmToken: 'guess' })).error.code).toBe('confirmation-required');
    // A wrong token spends the preview.
    expect((await h.ask('maint-stop', { confirmToken: first.result.confirmToken })).error.code).toBe('confirmation-required');
    expect(stops(h)).toBe(0);
    await h.close();
  });

  it('reads the status, gives long operations half an hour, and offers no restore or purge', async () => {
    const h = sessionHarness({ script });
    const status = await h.ask('maint-status');
    expect(status.result).toMatchObject({ service: 'running', destinations: [{ id: 'd-1', location: 'D:\\B', lastError: null }], blocks: [] });
    await h.ask('maint-backup-now');
    expect(h.adminCalls().find((c) => c.method === 'backup.run')!.timeoutMs).toBe(30 * 60_000);
    for (const op of ['backup.restore', 'purge', 'maint-restore', 'maint-purge', 'backup.prune.apply']) expect((await h.ask(op)).error.code).toBe('unknown-operation');
    expect((await h.ask('maint-remove-preview', { destination: '../x' })).error.code).toBe('bad-request');
    await h.close();
  });
});
