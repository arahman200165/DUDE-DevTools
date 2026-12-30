import { SHARING_LIMITS } from './limits.js';
import type { ShareCapability } from './capabilities.js';

/**
 * The four built-in presets (PD-272), constants rather than rows: the owner's own presets are stored beside them and never use a `builtin:` ID. A preset is only a starting point: a share copies the
 * capabilities, so changing a preset never changes an existing share.
 */
export const BUILTIN_SHARE_PRESET_PREFIX = 'builtin:';

export interface SharePresetDefinition {
  readonly id: string;
  readonly name: string;
  readonly capabilities: readonly ShareCapability[];
}

const VIEWER: readonly ShareCapability[] = ['download', 'search', 'aiText'];
const COMMENTER: readonly ShareCapability[] = ['comment', ...VIEWER];
const EDITOR: readonly ShareCapability[] = ['comment', 'edit', 'add', 'tasks', 'history', 'download', 'search', 'aiText'];
const FULL: readonly ShareCapability[] = ['comment', 'edit', 'add', 'tasks', 'move', 'trash', 'organize', 'history', 'download', 'search', 'aiText'];

export const BUILTIN_SHARE_PRESETS: readonly SharePresetDefinition[] = [
  { id: `${BUILTIN_SHARE_PRESET_PREFIX}viewer`, name: 'Viewer', capabilities: VIEWER },
  { id: `${BUILTIN_SHARE_PRESET_PREFIX}commenter`, name: 'Commenter', capabilities: COMMENTER },
  { id: `${BUILTIN_SHARE_PRESET_PREFIX}editor`, name: 'Editor', capabilities: EDITOR },
  { id: `${BUILTIN_SHARE_PRESET_PREFIX}full`, name: 'Full collaborator', capabilities: FULL },
];

export function builtinSharePreset(id: string): SharePresetDefinition | undefined {
  return BUILTIN_SHARE_PRESETS.find((preset) => preset.id === id);
}

/** An owner preset name: non-blank, bounded, no NUL, and not the name of a built-in (compared without case). */
export function isValidSharePresetName(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > SHARING_LIMITS.presetNameMaxLength || value.includes('\u0000')) return false;
  const name = value.trim().toLowerCase();
  return !BUILTIN_SHARE_PRESETS.some((preset) => preset.name.toLowerCase() === name);
}
