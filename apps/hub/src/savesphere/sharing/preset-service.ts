import { BUILTIN_SHARE_PRESETS, SHARING_LIMITS, builtinSharePreset, isValidSharePresetName, parseStoredCapabilities, validateShareCapabilities } from '@dude-devtools/savesphere';
import type { ShareCapability } from '@dude-devtools/savesphere';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';

/**
 * Share presets (32-SS6, Milestone 1059, PD-272): the four built-in constants plus the owner's own rows of `share_presets`. A preset only fills the share dialog: a share copies capabilities and keeps no link
 * to it, so nothing here changes what a guest may do. Each write is one transaction with its `audit_outbox` row (ids and counts; never a name).
 */
export interface SharePresetRecord {
  id: string;
  name: string;
  capabilities: ShareCapability[];
  builtin: boolean;
}

interface PresetRow { id: string; name: string; capabilities: string; revision: number }

export function createSharePresetService(ctx: SaveSphereContext) {
  const { db } = ctx;

  const recordOf = (row: PresetRow): SharePresetRecord => ({ id: row.id, name: row.name, capabilities: parseStoredCapabilities(row.capabilities), builtin: false });
  const requireOwn = (id: string): PresetRow => {
    if (builtinSharePreset(id) !== undefined) throw new SaveSphereError('builtin-protected', 'A built-in preset cannot be changed.');
    const row = db.prepare('SELECT id, name, capabilities, revision FROM share_presets WHERE id = ?').get(id) as PresetRow | undefined;
    if (row === undefined) throw new SaveSphereError('not-found', 'That preset does not exist.');
    return row;
  };

  function nameOf(value: string, excluding?: string): string {
    if (!isValidSharePresetName(value)) throw new SaveSphereError('invalid', 'The preset name is not valid.');
    const name = value.trim();
    const taken = db.prepare('SELECT 1 AS x FROM share_presets WHERE name = ? COLLATE NOCASE AND id IS NOT ?').get(name, excluding ?? null);
    if (taken !== undefined) throw new SaveSphereError('name-taken', 'A preset with that name already exists.');
    return name;
  }

  function capabilitiesOf(values: readonly ShareCapability[]): string {
    const set = validateShareCapabilities(values);
    if (set === null) throw new SaveSphereError('invalid', 'The capabilities are not valid.');
    return JSON.stringify(set);
  }

  const audited = (event: 'share.preset-created' | 'share.preset-updated' | 'share.preset-deleted', id: string, actor: SaveSphereActor, at: number): void =>
    auditEvent(ctx, { event, actor, at, dedupeKey: `${event}:${id}:${ctx.newId()}`, detail: { presetId: id } });

  return {
    list(): SharePresetRecord[] {
      const own = db.prepare('SELECT id, name, capabilities, revision FROM share_presets ORDER BY name COLLATE NOCASE, id').all() as unknown as PresetRow[];
      return [...BUILTIN_SHARE_PRESETS.map((p) => ({ id: p.id, name: p.name, capabilities: [...p.capabilities], builtin: true })), ...own.map(recordOf)];
    },

    create(input: { name: string; capabilities: readonly ShareCapability[] }, actor: SaveSphereActor): SharePresetRecord {
      return commit(ctx, () => {
        const count = db.prepare('SELECT COUNT(*) AS n FROM share_presets').get() as { n: number | bigint };
        if (Number(count.n) >= SHARING_LIMITS.ownerPresets) throw new SaveSphereError('limit-exceeded', `At most ${SHARING_LIMITS.ownerPresets} presets of your own can be saved.`);
        const at = ctx.now();
        const id = ctx.newId();
        db.prepare('INSERT INTO share_presets(id, name, capabilities, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run(id, nameOf(input.name), capabilitiesOf(input.capabilities), iso(at), iso(at));
        audited('share.preset-created', id, actor, at);
        return recordOf(requireOwn(id));
      });
    },

    update(id: string, input: { name?: string; capabilities?: readonly ShareCapability[] }, actor: SaveSphereActor): SharePresetRecord {
      return commit(ctx, () => {
        const row = requireOwn(id);
        const at = ctx.now();
        const name = input.name === undefined ? row.name : nameOf(input.name, id);
        const capabilities = input.capabilities === undefined ? row.capabilities : capabilitiesOf(input.capabilities);
        if (name === row.name && capabilities === row.capabilities) return recordOf(row);
        db.prepare('UPDATE share_presets SET name = ?, capabilities = ?, revision = revision + 1, updated_at = ? WHERE id = ?').run(name, capabilities, iso(at), id);
        audited('share.preset-updated', id, actor, at);
        return recordOf(requireOwn(id));
      });
    },

    remove(id: string, actor: SaveSphereActor): void {
      commit(ctx, () => {
        requireOwn(id);
        db.prepare('DELETE FROM share_presets WHERE id = ?').run(id);
        audited('share.preset-deleted', id, actor, ctx.now());
      });
    },
  };
}
