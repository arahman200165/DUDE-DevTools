import * as Y from 'yjs';
import { restoreAsForwardEdit } from '@dude-devtools/savesphere-doc';
import type { SaveSphereHistoryRestoreResponse } from '@dude-devtools/contracts/hub';
import { documentState, noteDocument, openDocument } from './simulation-doc-model';
import { fromBase64, type SimulationState, type SimulationVersion } from './simulation-state';

export function restoreSimulationVersion(
  state: SimulationState,
  id: string,
  target: SimulationVersion,
  saveVersion: (text: string, encoded: string, seq: number) => string,
): SaveSphereHistoryRestoreResponse {
  const doc = openDocument(state, id, id);
  const targetDoc = target.state ? undefined : noteDocument(target.text);
  const versions = state.journal.versions[id];
  try {
    const seq = state.journal.docs[id]?.seq ?? 0;
    const before = documentState(state, doc, id, id, seq);
    const snapshot = target.state ? fromBase64(target.state) : Y.encodeStateAsUpdate(targetDoc!);
    const beforeBytes = Y.encodeStateAsUpdate(doc);
    restoreAsForwardEdit(doc, snapshot);
    const afterBytes = Y.encodeStateAsUpdate(doc);
    const changed = afterBytes.length !== beforeBytes.length || afterBytes.some((byte, index) => byte !== beforeBytes[index]);
    const preRestoreVersionId = changed ? saveVersion(before.passages.map(row => row.text).join('\n'), before.state, seq) : null;
    if (changed) state.putDoc(id, documentState(state, doc, id, id, seq + 1));
    return { itemId: id, restoredVersionId: target.version.id, preRestoreVersionId, changed, seq: changed ? seq + 1 : seq };
  } catch (error) {
    if (versions === undefined) delete state.journal.versions[id];
    else state.journal.versions[id] = versions;
    throw error;
  } finally {
    doc.destroy();
    targetDoc?.destroy();
  }
}
