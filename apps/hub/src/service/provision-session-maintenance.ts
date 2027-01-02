import { randomBytes } from 'node:crypto';
import { EXIT_OK, serviceState } from './common.js';
import { runServiceControl } from './lifecycle.js';
import { Refusal, DESTINATION_ID, asRecord, bad, call, exactly, quiet, text, tolerant } from './provision-session-shared.js';
import type { Handler, ProvisionSessionContext } from './provision-session-shared.js';

/**
 * The maintenance operations of the elevated session (Milestone 1118, the desktop Hub maintenance screen): the closed list of what an owner does to a running
 * Hub, each mapped to the admin methods the CLI already calls. The Hub's own two-step confirmations carry every destructive one; stopping the service has no
 * admin method, so this module issues its own single-use 60-second confirmation for it. Restore and purge are not here.
 */
export const MAINTENANCE_SESSION_OPS = [
  'maint-status', 'maint-add-folder', 'maint-verify', 'maint-remove-preview', 'maint-remove', 'maint-backup-now', 'maint-drill',
  'maint-prune-preview', 'maint-prune', 'maint-passphrase-preview', 'maint-passphrase', 'maint-schedule', 'maint-schedule-off',
  'maint-cleanup-preview', 'maint-cleanup', 'maint-unblock', 'maint-restart', 'maint-stop-preview', 'maint-stop',
] as const;
export type MaintenanceSessionOp = (typeof MAINTENANCE_SESSION_OPS)[number];

/** A backup, drill, verify, prune or re-wrap of a large library; the desktop waits a minute longer than this. */
export const MAINTENANCE_CALL_MS = 30 * 60_000;
const STOP_CONFIRM_MS = 60_000;

const destinationId = (value: unknown): string => {
  const id = text(value, 1, 64);
  if (!DESTINATION_ID.test(id)) throw bad();
  return id;
};
const tokenOf = (value: unknown): string => text(value, 1, 256);
const strOr = (value: unknown, fallback: string | null = null): string | null => (typeof value === 'string' ? value : fallback);
const rows = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(asRecord) : []);
const long = (c: ProvisionSessionContext, method: string, params: unknown): Promise<unknown> => call(c, method, params, MAINTENANCE_CALL_MS);
const confirmation = (preview: Record<string, unknown>): Record<string, unknown> =>
  ({ confirmToken: preview['confirmToken'], expiresAt: preview['expiresAt'], consequenceClass: preview['consequenceClass'] });

async function previewOf(c: ProvisionSessionContext, method: string, params: unknown): Promise<Record<string, unknown>> {
  const preview = asRecord(await long(c, method, params));
  return { ...confirmation(preview), summary: asRecord(preview['summary']) };
}

const destinationRow = (d: Record<string, unknown>): Record<string, unknown> => {
  const state = asRecord(d['state']);
  return {
    id: d['id'], kind: d['kind'], label: d['label'], location: strOr(d['folder']) ?? strOr(d['bucket']),
    lastSuccessAt: strOr(state['lastSuccessAt']), lastVerifiedAt: strOr(state['lastVerifiedAt']), lastDrillAt: strOr(state['lastDrillAt']),
    lastDrillOutcome: strOr(state['lastDrillOutcome']), lastError: state['lastOutcome'] === 'failure' ? strOr(state['lastError'], 'unknown') : null,
  };
};

export const MAINTENANCE_HANDLERS: Record<MaintenanceSessionOp, Handler> = {
  async 'maint-status'(c, params) {
    exactly(params, []);
    const service = await serviceState(c.d);
    if (service !== 'running' && service !== 'unknown') return { service, destinations: null, schedule: null, blocks: null };
    const [list, schedule, blocks] = await Promise.all([tolerant(c, 'backup.destination.list'), tolerant(c, 'backup.schedule.status'), tolerant(c, 'security.blocks.list')]);
    const last = asRecord(schedule?.['last']);
    return {
      service,
      destinations: list === null ? null : rows(list['destinations']).map(destinationRow),
      schedule: schedule === null ? null : { intervalHours: schedule['intervalHours'] ?? null, lastAt: strOr(last['at']), lastOk: typeof last['ok'] === 'boolean' ? last['ok'] : null },
      blocks: blocks === null ? null : rows(blocks['blocks']).map((b) => ({ ip: b['ip'], blockedUntil: b['blockedUntil'], reason: b['reason'] })),
    };
  },

  async 'maint-add-folder'(c, params) {
    const input = exactly(params, ['folder', 'passphrase']);
    const result = asRecord(await long(c, 'backup.destination.add', { kind: 'local-folder', folder: text(input['folder'], 1, 1024), passphrase: text(input['passphrase'], 1, 1024) }));
    return { added: result['added'] === true, adopted: result['adopted'] === true };
  },

  async 'maint-verify'(c, params) {
    const input = exactly(params, ['destination']);
    const result = asRecord(await long(c, 'backup.destination.verify', { id: destinationId(input['destination']) }));
    return { ok: result['ok'] === true, backupId: result['backupId'] };
  },

  async 'maint-remove-preview'(c, params) {
    return previewOf(c, 'backup.destination.remove.preview', { id: destinationId(exactly(params, ['destination'])['destination']) });
  },

  async 'maint-remove'(c, params) {
    const input = exactly(params, ['destination', 'confirmToken']);
    const result = asRecord(await long(c, 'backup.destination.remove.apply', { id: destinationId(input['destination']), confirmToken: tokenOf(input['confirmToken']) }));
    return { removed: result['removed'] === true, scheduleOff: result['scheduleOff'] === true };
  },

  async 'maint-backup-now'(c, params) {
    exactly(params, []);
    const result = asRecord(await long(c, 'backup.run', {}));
    return { results: rows(result['results']).map((r) => ({ destination: r['destination'], outcome: r['ok'] === true ? 'ok' : 'failed', reason: strOr(r['error']) })) };
  },

  async 'maint-drill'(c, params) {
    exactly(params, []);
    const result = asRecord(await long(c, 'backup.drill', {}));
    return { results: rows(result['results']).map((r) => ({ destination: r['destinationId'], outcome: r['outcome'] === 'passed' ? 'ok' : r['outcome'] === 'skipped' ? 'skipped' : 'failed', reason: strOr(r['reason']) })) };
  },

  async 'maint-prune-preview'(c, params) {
    return previewOf(c, 'backup.prune.preview', { destination: destinationId(exactly(params, ['destination'])['destination']) });
  },

  async 'maint-prune'(c, params) {
    const input = exactly(params, ['destination', 'confirmToken']);
    const result = asRecord(await long(c, 'backup.prune.apply', { destination: destinationId(input['destination']), confirmToken: tokenOf(input['confirmToken']) }));
    return { manifests: result['manifests'], bytes: result['bytes'], kept: result['kept'] };
  },

  async 'maint-passphrase-preview'(c, params) {
    exactly(params, []);
    return previewOf(c, 'backup.rewrap.preview', {});
  },

  async 'maint-passphrase'(c, params) {
    const input = exactly(params, ['confirmToken', 'passphrase']);
    const result = asRecord(await long(c, 'backup.rewrap.apply', { confirmToken: tokenOf(input['confirmToken']), passphrase: text(input['passphrase'], 1, 1024) }));
    return { results: rows(result['results']).map((r) => ({ destination: r['id'], outcome: r['ok'] === true ? 'ok' : 'failed', reason: strOr(r['error']) })) };
  },

  async 'maint-schedule'(c, params) {
    const hours = exactly(params, ['intervalHours'])['intervalHours'];
    if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 8760) throw bad();
    const result = asRecord(await call(c, 'backup.schedule.set', { intervalHours: hours }));
    return { intervalHours: result['intervalHours'] ?? hours };
  },

  async 'maint-schedule-off'(c, params) {
    exactly(params, []);
    await call(c, 'backup.schedule.off', {});
    return { intervalHours: null };
  },

  async 'maint-cleanup-preview'(c, params) {
    exactly(params, []);
    return previewOf(c, 'blobs.cleanup.preview', {});
  },

  async 'maint-cleanup'(c, params) {
    const input = exactly(params, ['confirmToken']);
    const result = asRecord(await long(c, 'blobs.cleanup.apply', { confirmToken: tokenOf(input['confirmToken']) }));
    return { deleted: result['deleted'], bytes: result['bytes'], moreRemain: result['moreRemain'] === true };
  },

  async 'maint-unblock'(c, params) {
    const result = asRecord(await call(c, 'security.blocks.clear', { ip: text(exactly(params, ['ip'])['ip'], 1, 64) }));
    return { cleared: result['cleared'] === true };
  },

  async 'maint-restart'(c, params) {
    exactly(params, []);
    return { restarted: (await runServiceControl('restart', { dataDir: c.dataRoot, installDir: c.installDir }, quiet(c))) === EXIT_OK };
  },

  async 'maint-stop-preview'(c, params) {
    exactly(params, []);
    const at = c.d.now();
    const confirmToken = randomBytes(24).toString('base64url');
    c.stopConfirmation = { token: confirmToken, at };
    return { confirmToken, expiresAt: new Date(at + STOP_CONFIRM_MS).toISOString(), consequenceClass: ['process-management'], summary: {} };
  },

  async 'maint-stop'(c, params) {
    const token = tokenOf(exactly(params, ['confirmToken'])['confirmToken']);
    const pending = c.stopConfirmation;
    delete c.stopConfirmation;
    if (pending === undefined || pending.token !== token || c.d.now() - pending.at > STOP_CONFIRM_MS) throw new Refusal('confirmation-required', 'The confirmation is missing, expired or already used.');
    if ((await runServiceControl('stop', { dataDir: c.dataRoot, installDir: c.installDir }, quiet(c))) !== EXIT_OK) throw new Refusal('stop-failed', 'The Hub service did not stop.');
    return { stopped: true };
  },
};
