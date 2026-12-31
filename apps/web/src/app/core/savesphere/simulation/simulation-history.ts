import type { SaveSphereHistoryContent, SaveSphereHistorySettings, SaveSphereHistoryVersion } from '@dude-devtools/contracts/hub';
import { DEFAULT_TIER_SETTINGS, diffLines, TIER_LIMITS, validateTierSettings } from '@dude-devtools/savesphere';
import { SaveSphereError, type SaveSpherePort } from '../savesphere.port';
import { cursor, newId, now, page, requireRow, type SimulationState, type SimulationVersion } from './simulation-state';

type SimulationHistoryPort = Pick<SaveSpherePort, 'history' | 'compareVersions' | 'restoreVersion' | 'nameVersion' | 'getHistorySettings' | 'setHistorySettings'>;

export function createSimulationHistory(state: SimulationState): SimulationHistoryPort {
  const versions = (id: string): SimulationVersion[] => {
    requireRow(state.items.get(id));
    return [
      ...(state.journal.versions[id] ?? []),
      ...(state.records.get(id)?.revisions ?? []).map((entry, index): SimulationVersion => ({
        version: { id: 'doc.sample-' + index, source: 'document', kind: 'named', createdAt: entry.at,
          label: index === 0 ? 'First draft' : 'Review draft', seq: index, revision: null, bytes: new TextEncoder().encode(entry.text).byteLength },
        text: entry.text,
      })),
    ].sort((left, right) => right.version.createdAt.localeCompare(left.version.createdAt));
  };
  const currentText = (id: string) => state.journal.docs[id]?.passages.map(row => row.text).join('\n') ?? state.source(id);
  const content = (id: string, ref: string): SaveSphereHistoryContent => {
    if (ref === 'current') return { id: ref, source: 'document', kind: 'current', createdAt: null, label: null, text: currentText(id), truncated: false };
    const entry = requireRow(versions(id).find(row => row.version.id === ref));
    return { ...entry.version, text: entry.text, truncated: false };
  };
  const settings = (): SaveSphereHistorySettings => {
    const saved = state.journal.history;
    return { tiers: saved ? { keepAllDays: saved.keepAllDays, dailyUntilDays: saved.dailyUntilDays } : DEFAULT_TIER_SETTINGS,
      defaults: DEFAULT_TIER_SETTINGS, limits: TIER_LIMITS, updatedAt: saved?.updatedAt ?? null };
  };
  return {
    history: async (id, options) => {
      await state.ready;
      const result = page(versions(id).map(row => row.version), Number(options?.cursor), options?.limit ?? 50);
      return { itemId: id, versions: result.rows, nextCursor: cursor(result.nextOffset) };
    },
    compareVersions: async (id, from, to) => {
      await state.ready;
      requireRow(state.items.get(id));
      const left = content(id, from);
      const right = content(id, to);
      return { itemId: id, from: left, to: right, ...diffLines(left.text, right.text) };
    },
    restoreVersion: async (id, versionId) => {
      await state.ready;
      const target = requireRow(versions(id).find(row => row.version.id === versionId));
      const { restoreSimulationVersion } = await import('./simulation-version-restore');
      return restoreSimulationVersion(state, id, target, (text, encoded, seq) => {
        const version: SaveSphereHistoryVersion = { id: 'doc.' + newId(), source: 'document', kind: 'pre-restore',
          createdAt: now(), label: null, seq, revision: null, bytes: Math.floor(encoded.length * 3 / 4) };
        const list = state.journal.versions[id] ?? [];
        state.journal.versions[id] = [{ version, text, state: encoded }, ...list];
        return version.id;
      });
    },
    nameVersion: async (id, label) => {
      await state.ready;
      requireRow(state.items.get(id));
      const text = currentText(id);
      const version: SaveSphereHistoryVersion = { id: 'doc.' + newId(), source: 'document', kind: 'named', createdAt: now(), label, seq: null, revision: null, bytes: new TextEncoder().encode(text).byteLength };
      state.journal.versions[id] = [{ version, text }, ...(state.journal.versions[id] ?? [])];
      state.flush();
      return version;
    },
    getHistorySettings: async () => { await state.ready; return settings(); },
    setHistorySettings: async request => {
      const validated = validateTierSettings(request);
      if (!validated.ok) throw new SaveSphereError('rejected', 'Enter valid sample history settings.', 'invalid');
      state.journal.history = { ...validated.settings, updatedAt: now() };
      state.flush();
      return settings();
    },
  };
}
