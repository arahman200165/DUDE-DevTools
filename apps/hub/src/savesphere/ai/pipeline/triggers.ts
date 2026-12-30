import { PIN_FIELDS } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { parsePinsText } from '../../item-pins.js';
import { contentHashOfItem, eligibleItem, recordingsOf } from './source.js';
import type { AiPipeline } from './pipeline.js';

/**
 * What queues AI work (32-SS5, Milestone 1027; PD-254): ONE service the existing write and capture sites call, so no other code knows the AI queue kinds. Every method is cheap, total (it never throws into the caller's
 * write path) and silent when there is nothing to do: the task is off, the item is gone, in the trash or the vault, or the kind's processor is still a fail-closed stub.
 *
 * - `onContentWritten(itemId)` (a note body write): queues `ai.embed` for the item after a 60-second DEBOUNCE coalesced per item. The pending (queued, not yet running) embed job of the item is REPLACED by a fresh one 60
 *   seconds out, so a burst of writes is one job after the last of them (a trailing debounce; a job already running is left alone and the new one follows it). The delay is the queue's own `runAfter`, so it survives a restart.
 * - `onCaptured(itemIds)` (the capture service, after commit): queues `ai.organize` a few seconds out (the body and the page's readable text settle first; Milestone 1032: it is queued explicitly for the item, never through the
 *   backfill's targets, and never for an item whose title, type, tags and destination are all pinned), and `ai.transcribe` for each audio or video attachment the new item came with.
 * - `onAttachmentStored(itemId, attachmentId)`: queues `ai.transcribe` for an audio or video attachment added later.
 * The vault is never queued (`eligibleItem`), and the owner's per-item "never send to cloud" flag does not stop a local job: only the broker applies it, and only to a cloud provider.
 */
export const EMBED_DEBOUNCE_MS = 60_000;
/** How long after a capture its organization job waits (the document is materialized and a bookmark's first fetch has had a moment). */
export const ORGANIZE_DELAY_MS = 20_000;

export interface AiTriggers {
  onContentWritten(itemId: string): void;
  onCaptured(itemIds: readonly string[]): void;
  onAttachmentStored(itemId: string, attachmentId: string): void;
}

export function createAiTriggers(deps: { pipeline: Pick<AiPipeline, 'enqueueItem' | 'enqueueTarget' | 'supersedePending'>; db: Db; now?: () => number; debounceMs?: number }): AiTriggers {
  const now = deps.now ?? Date.now;
  const debounceMs = deps.debounceMs ?? EMBED_DEBOUNCE_MS;
  const quietly = (work: () => void): void => { try { work(); } catch { /* a trigger never fails the write that fired it */ } };
  /** Nothing to organize when the owner already decided every field the AI could suggest. */
  const allPinned = (itemId: string): boolean => {
    const row = deps.db.prepare('SELECT pins FROM items WHERE id = ?').get(itemId) as { pins: string } | undefined;
    if (row === undefined) return true;
    const pins = parsePinsText(row.pins);
    return PIN_FIELDS.every((field) => pins[field] === true);
  };
  const organizeCaptured = (itemId: string): void => {
    if (allPinned(itemId)) return;
    deps.pipeline.enqueueTarget('ai.organize', { itemId, contentHash: contentHashOfItem(deps.db, itemId) }, { runAfter: now() + ORGANIZE_DELAY_MS });
  };
  return {
    onContentWritten: (itemId) => quietly(() => {
      if (!eligibleItem(deps.db, itemId)) return;
      deps.pipeline.supersedePending('ai.embed', itemId);
      deps.pipeline.enqueueItem('ai.embed', itemId, { runAfter: now() + debounceMs });
    }),
    onCaptured: (itemIds) => quietly(() => {
      for (const itemId of itemIds) {
        if (!eligibleItem(deps.db, itemId)) continue;
        organizeCaptured(itemId);
        deps.pipeline.enqueueItem('ai.transcribe', itemId);
      }
    }),
    onAttachmentStored: (itemId, attachmentId) => quietly(() => {
      // A guest never causes an AI call by uploading (Milestone 1069).
      if (!eligibleItem(deps.db, itemId) || deps.db.prepare('SELECT 1 AS x FROM guest_attachments WHERE attachment_id = ?').get(attachmentId) !== undefined) return;
      const recording = recordingsOf(deps.db, itemId).find((a) => a.id === attachmentId);
      if (recording !== undefined) deps.pipeline.enqueueTarget('ai.transcribe', { itemId, contentHash: recording.sha256, attachmentId });
    }),
  };
}
