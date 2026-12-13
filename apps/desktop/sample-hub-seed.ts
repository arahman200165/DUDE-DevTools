import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { bytesSource, HubApiError, uploadFileResumable, type HubClient } from '@dude-devtools/api-client';
import type { SaveSphereAgentMethodMap } from '@dude-devtools/contracts';
import { saveSphereBase64Size } from '@dude-devtools/contracts';
import { SAVESPHERE_DOC_UPDATE_CEILING_BYTES, type SaveSphereItem, type SaveSphereItemPatch } from '@dude-devtools/contracts/hub';
import type { DesktopSampleDocumentTarget, DesktopSampleDocumentUpdate } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import type { SampleCounts, SampleDataset, SampleMedia, SampleRecord, SampleRunReport } from '@dude-devtools/sample-data';
import type { SampleHubSession } from './sample-hub';

const HUB_GROUPS = ['notes', 'captures', 'files', 'ink', 'processing'] as const;
const BATCH_SIZE = 4;
const VERIFY_PASSES = 6;
/** The Hub snapshots a note body only after minutes of quiet, and no typed route creates one, so seeded revisions are forward edits without a stored version. */
export const REVISION_HISTORY_WARNING = 'Revision history is generated in Quick Simulation only. Real Hub notes keep their final content and the Hub\u2019s own metadata versions.';
const MAX_DOCUMENT_UPDATE_CHARS = Math.ceil(SAVESPHERE_DOC_UPDATE_CEILING_BYTES / 3) * 4;

export interface SampleHubDocumentTarget extends DesktopSampleDocumentTarget {
  readonly trashAfterSeed: boolean;
}

interface SampleHubSeed {
  readonly report: SampleRunReport;
  readonly documentTargets: readonly SampleHubDocumentTarget[];
}

function sha256(value: Uint8Array | string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function inBatches<T>(items: readonly T[], signal: AbortSignal, action: (item: T) => Promise<void>): Promise<void> {
  for (let offset = 0; offset < items.length; offset += BATCH_SIZE) {
    signal.throwIfAborted();
    const batch = await Promise.allSettled(items.slice(offset, offset + BATCH_SIZE).map(action));
    signal.throwIfAborted();
    for (const result of batch) if (result.status === 'rejected') throw result.reason;
  }
}

function describeError(error: unknown): string {
  return error instanceof HubApiError ? `HTTP ${error.status} (${error.code})` : 'request failed';
}

function collectionResolver(owner: HubClient, signal: AbortSignal) {
  const collections = new Map<string, Promise<string>>();
  return async (path: readonly string[]): Promise<string[]> => {
    let id: string | null = null;
    for (let index = 0; index < path.length; index++) {
      signal.throwIfAborted();
      const key = JSON.stringify(path.slice(0, index + 1));
      let pending = collections.get(key);
      if (!pending) {
        pending = owner.saveSphereCreateCollection(undefined, { name: path[index]!, parentId: id }).then((collection) => collection.id);
        collections.set(key, pending);
      }
      id = await pending;
    }
    return id === null ? [] : [id];
  };
}

type Organization = Pick<SaveSphereItemPatch, 'tags' | 'collectionIds' | 'archived' | 'pinned'>;

async function makeNote(owner: HubClient, record: SampleRecord, patch: Organization, signal: AbortSignal): Promise<SaveSphereItem> {
  if (record.text.length === 0) return owner.saveSphereCreateItem(undefined, { ...patch, type: 'note', title: record.title });
  // The Hub's regular capture path turns Markdown into its native document. Its
  // versioned capture contract also makes real forward edits and snapshots.
  const revisions = record.revisions ?? [{ at: record.createdAt, text: record.text }];
  const channel = revisions.length > 1 ? 'watch-folder' : 'quick';
  const versionKey = channel === 'watch-folder' ? sha256(`sample-note:${record.id}`) : undefined;
  let id: string | undefined;
  for (const [index, revision] of revisions.entries()) {
    signal.throwIfAborted();
    const receipt = await owner.saveSphereCapture(undefined, {
      idempotencyKey: index === 0 ? record.id : sha256(`sample-note:${record.id}:${index}`),
      channel, ...(versionKey ? { versionKey } : {}),
      title: record.title, text: revision.text, clientAt: revision.at,
      ...(record.url ? { url: record.url } : {}),
    });
    if (id && id !== receipt.itemId) throw new Error('The temporary Hub did not version the existing note.');
    id = receipt.itemId;
  }
  if (!id) throw new Error('The temporary Hub returned no captured item.');
  signal.throwIfAborted();
  const item = await owner.saveSphereGetItem(undefined, id);
  signal.throwIfAborted();
  const updated = await owner.saveSphereUpdateItem(undefined, id, { basedOnRevision: item.revision, patch });
  if (updated.status === 'conflict-copied') throw new Error('The temporary Hub copied a conflicting item.');
  return updated.item;
}

function processingMedia(record: SampleRecord, source: SampleRecord | undefined): SampleMedia {
  if (source?.media) return source.media;
  const text = source?.text || 'Atlas staging release: save the correlation ID before publishing the replay receipts.';
  return { filename: `atlas-processing-${record.id}.txt`, mimeType: 'text/plain', bytes: new TextEncoder().encode(text) };
}

function uploadMedia(owner: HubClient, media: SampleMedia, signal: AbortSignal) {
  return uploadFileResumable(owner, bytesSource(media.bytes), {
    name: media.filename, mime: media.mimeType, sha256: sha256(media.bytes), sha256Hex: async (bytes) => sha256(bytes), signal,
  });
}

async function ensureSamplePdfLayer(owner: HubClient, itemId: string, media: SampleMedia | undefined, signal: AbortSignal): Promise<string> {
  if (media?.mimeType !== 'application/pdf') throw new Error('The sample annotation source must be a PDF.');
  const { attachments } = await owner.saveSphereListAttachments(undefined, itemId);
  const original = attachments.find(attachment => attachment.role === 'original' && attachment.mediaType === 'application/pdf');
  if (!original || original.sha256 !== sha256(media.bytes)) throw new Error('The sample PDF original was not found.');
  signal.throwIfAborted();
  const layer = await owner.saveSphereEnsureAnnotationLayer(undefined, itemId, original.id);
  if (layer.itemId !== itemId || layer.attachmentId !== original.id || layer.sourceSha256 !== original.sha256
      || layer.docId !== `pdf-annotations:${original.id}:${original.sha256}`) {
    throw new Error('The temporary Hub registered an unexpected PDF annotation layer.');
  }
  return layer.docId;
}

async function verifyReplica(
  hub: SampleHubSession, ids: ReadonlyMap<string, string>, signal: AbortSignal,
): Promise<boolean> {
  const sampleId = ids.values().next().value;
  if (!sampleId) return true;
  for (let pass = 0; pass < VERIFY_PASSES; pass++) {
    signal.throwIfAborted();
    const status = await hub.agent.call('savesphere.syncNow', {});
    if (status.phase === 'idle' && status.feedSeq >= status.headSeq && (status.counts?.items ?? 0) >= ids.size) {
      const item: SaveSphereAgentMethodMap['savesphere.items.get']['result'] = await hub.agent.call('savesphere.items.get', { itemId: sampleId });
      if (item?.id === sampleId) return true;
    }
    await delay(250, undefined, { signal });
  }
  return false;
}

/** Populate only the newly started sample session through its pinned API client. */
export async function seedSampleHub(hub: SampleHubSession, dataset: SampleDataset, signal: AbortSignal): Promise<SampleHubSeed> {
  const started = performance.now();
  const { owner } = hub;
  const verification: string[] = [];
  const warnings = [...dataset.report.warnings];
  const failureCounts = new Map<string, number>();
  const reportFailure = (operation: string, error: unknown): void => {
    signal.throwIfAborted();
    const reason = `${operation} (${describeError(error)})`;
    failureCounts.set(reason, (failureCounts.get(reason) ?? 0) + 1);
  };
  const created: { -readonly [Group in keyof SampleCounts]: number } = {
    workbench: 0, projects: 0, pipelines: 0, notes: 0, captures: 0, files: 0, ink: 0, processing: 0,
  };
  const records = HUB_GROUPS.flatMap((group) => [...dataset.records[group]]);
  const byId = new Map(records.map((record) => [record.id, record]));
  const items = new Map<string, string>();
  const documentTargets = new Map<string, SampleHubDocumentTarget>();
  const pdfIds = new Set<string>();
  let savedImage = false;
  let mediaBytes = 0;
  let linked = 0;
  const collectionIdsFor = collectionResolver(owner, signal);

  await inBatches(records, signal, async (record) => {
    try {
      const collectionIds = await collectionIdsFor(record.collectionPath);
      const patch = { tags: [...record.tags], collectionIds, archived: record.archived, pinned: record.pinned };
      const source = byId.get(record.linkIds[0] ?? '');
      const media = record.group === 'processing' ? processingMedia(record, source) : record.media;
      let item: SaveSphereItem;
      if (media) {
        const file = await uploadMedia(owner, media, signal);
        signal.throwIfAborted();
        item = await owner.saveSphereCreateItem(undefined, {
          ...patch, type: 'file', id: record.id,
          title: record.group === 'processing' ? `Atlas processing source — ${record.id.slice(-8)}` : record.title,
          file: { uploadId: file.uploadId, name: media.filename, mediaType: media.mimeType },
        });
        mediaBytes += media.bytes.byteLength;
        if (media.mimeType === 'application/pdf' && !record.trashed) pdfIds.add(item.id);
        if (media.mimeType === 'image/png') savedImage = true;
      } else {
        item = await makeNote(owner, record, patch, signal);
      }
      items.set(record.id, item.id);
      created[record.group]++;

      if (record.kind === 'ink-note' || record.kind === 'annotated-pdf') {
        try {
          signal.throwIfAborted();
          const docId = record.kind === 'ink-note' ? `note-body:${item.id}` : await ensureSamplePdfLayer(owner, item.id, media, signal);
          documentTargets.set(record.id, { recordId: record.id, itemId: item.id, docId, kind: record.kind, trashAfterSeed: record.trashed });
        } catch (error) {
          reportFailure('SaveSphere PDF annotation layer', error);
        }
      }

      // Organizing an item normally clears its capture inbox marker. Set the intended
      // inbox state afterwards, using the current revision from the Hub.
      if (!record.archived && !record.trashed && (record.group === 'captures' || record.state === 'needs-review')) {
        signal.throwIfAborted();
        await owner.saveSphereUpdateItem(undefined, item.id, {
          basedOnRevision: item.revision,
          patch: { inboxAt: record.createdAt, inboxReason: record.state === 'needs-review' ? 'needs-review' : 'capture' },
        });
      }
    } catch (error) {
      reportFailure(`SaveSphere ${record.group}`, error);
    }
  });

  const liveNote = dataset.records.notes.find((record) => !record.trashed && items.has(record.id));
  const illustration = dataset.records.files.find((record) => record.media?.mimeType === 'image/png')?.media;
  if (liveNote && illustration) {
    try {
      const file = await uploadMedia(owner, illustration, signal);
      signal.throwIfAborted();
      await owner.saveSphereAddAttachment(undefined, items.get(liveNote.id)!, {
        uploadId: file.uploadId, name: illustration.filename, mediaType: illustration.mimeType, role: 'attachment',
      });
      mediaBytes += illustration.bytes.byteLength;
      savedImage = true;
      verification.push('The temporary Hub accepted a sample image as a note attachment.');
    } catch (error) {
      reportFailure('SaveSphere note attachment', error);
    }
  }

  await inBatches(records, signal, async (record) => {
    const fromItemId = items.get(record.id);
    if (!fromItemId) return;
    for (const target of record.linkIds) {
      const toItemId = items.get(target);
      if (!toItemId) continue;
      signal.throwIfAborted();
      try {
        await owner.saveSphereCreateLink(undefined, { fromItemId, toItemId, kind: record.group === 'processing' ? 'source' : 'related' });
        linked++;
      } catch (error) {
        reportFailure('SaveSphere link', error);
      }
    }
  });
  // Link creation requires both endpoints to be live. Apply lifecycle changes last.
  await inBatches(records.filter((record) => record.trashed && !documentTargets.has(record.id)), signal, async (record) => {
    const itemId = items.get(record.id);
    if (!itemId) return;
    try {
      await owner.saveSphereTrashItem(undefined, itemId);
    } catch (error) {
      reportFailure('SaveSphere trash', error);
    }
  });

  if (linked) verification.push(`The temporary Hub stored ${linked} explicit SaveSphere relationships.`);
  if (created.processing) warnings.push('Processing records use the installed Hub’s real processing queue. Results and timing depend on its engines.');
  if (savedImage) {
    try {
      const status = await owner.saveSphereRecognitionStatus(undefined);
      if (status.active.ocr) verification.push(`The temporary Hub reports an active OCR engine (${status.active.ocr}).`);
      else warnings.push('The temporary Hub has no active OCR engine.');
    } catch {
      signal.throwIfAborted();
      warnings.push('The installed Hub does not expose OCR engine status.');
    }
  }
  if (pdfIds.size) {
    try {
      let found = false;
      for (let pass = 0; pass < VERIFY_PASSES && !found; pass++) {
        signal.throwIfAborted();
        const search = await owner.saveSphereSearch(undefined, 'preserve event order', { type: 'file', archived: 'any', limit: 20 });
        found = search.results.some(({ item, snippet }) => pdfIds.has(item.id) && snippet !== null);
        if (!found) await delay(250, undefined, { signal });
      }
      if (found) verification.push('The temporary Hub returned a PDF text passage in search.');
      else warnings.push('PDF text extraction was still unverified when sample startup finished.');
    } catch {
      signal.throwIfAborted();
      warnings.push('The temporary Hub could not verify PDF text extraction.');
    }
  }
  // Notes with several revisions are applied as successive forward edits. The Hub creates a document version only
  // after a quiet period and offers no seeding route for one (and the plan adds none), so report that once.
  const versioned = records.find((record) => (record.revisions?.length ?? 0) > 1 && !record.trashed && items.has(record.id));
  if (versioned) {
    let documentVersions = 0;
    try {
      const history = await owner.saveSphereListHistory(undefined, items.get(versioned.id)!);
      documentVersions = history.versions.filter((version) => version.source === 'document').length;
    } catch {
      signal.throwIfAborted();
    }
    if (documentVersions > 0) verification.push(`The temporary Hub returned ${documentVersions} saved note revisions.`);
    else if (!warnings.includes(REVISION_HISTORY_WARNING)) warnings.push(REVISION_HISTORY_WARNING);
  }
  try {
    if (items.size) {
      if (await verifyReplica(hub, items, signal)) verification.push('The isolated desktop replica reached the Hub feed head and returned a sample item.');
      else warnings.push('The isolated desktop replica was still catching up when sample startup finished.');
    }
  } catch {
    signal.throwIfAborted();
    warnings.push('The isolated desktop replica could not verify synchronization.');
  }
  signal.throwIfAborted();
  const report: SampleRunReport = {
    mode: 'hub', requested: dataset.report.requested, created, warnings, verification, mediaBytes,
    failures: [...failureCounts].map(([reason, count]) => `${reason}: ${count}`),
    durationMs: Math.round(performance.now() - started),
  };
  return { report, documentTargets: [...documentTargets.values()] };
}

function documentUpdates(targets: readonly SampleHubDocumentTarget[], input: unknown): Map<string, DesktopSampleDocumentUpdate> {
  const invalid = (): Error => new Error('The sample document updates do not match the seed plan.');
  if (!Array.isArray(input) || input.length !== targets.length) throw invalid();
  const expected = new Set(targets.map(target => target.recordId));
  const updates = new Map<string, DesktopSampleDocumentUpdate>();
  for (const entry of input) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 2) throw invalid();
    const { recordId, update } = entry as Partial<DesktopSampleDocumentUpdate>;
    if (typeof recordId !== 'string' || !expected.delete(recordId) || typeof update !== 'string' || update.length > MAX_DOCUMENT_UPDATE_CHARS) throw invalid();
    const size = saveSphereBase64Size(update);
    if (size < 1 || size > SAVESPHERE_DOC_UPDATE_CEILING_BYTES) throw invalid();
    updates.set(recordId, { recordId, update });
  }
  return updates;
}

/** The Hub validates Yjs and derives passages. Main resolves every write from its private seed plan. */
export async function seedSampleHubDocuments(
  hub: SampleHubSession, targets: readonly SampleHubDocumentTarget[], input: unknown, report: SampleRunReport, signal: AbortSignal,
): Promise<SampleRunReport> {
  const updates = documentUpdates(targets, input);
  const started = performance.now();
  const verification = [...report.verification];
  const warnings = [...report.warnings];
  const failures = [...report.failures];
  const failureCounts = new Map<string, number>();
  const saved = new Map<SampleHubDocumentTarget, number>();
  const failed = (operation: string, error: unknown): void => {
    signal.throwIfAborted();
    const reason = `${operation} (${describeError(error)})`;
    failureCounts.set(reason, (failureCounts.get(reason) ?? 0) + 1);
  };

  await inBatches(targets, signal, async target => {
    try {
      const { update } = updates.get(target.recordId)!;
      const result = await hub.owner.saveSpherePushDocUpdates(undefined, target.itemId, [update], target.docId);
      const accepted = result.results[0];
      if (!accepted || accepted.seq < 1) throw new Error('The temporary Hub did not acknowledge the sample document update.');
      saved.set(target, accepted.seq);
    } catch (error) {
      failed(target.kind === 'ink-note' ? 'SaveSphere note ink' : 'SaveSphere PDF annotations', error);
    }
    if (target.trashAfterSeed) {
      try {
        signal.throwIfAborted();
        await hub.owner.saveSphereTrashItem(undefined, target.itemId);
      } catch (error) {
        failed('SaveSphere trash', error);
      }
    }
  });

  const inkCount = [...saved.keys()].filter(target => target.kind === 'ink-note').length;
  const pdfCount = saved.size - inkCount;
  if (inkCount) verification.push(`The temporary Hub stored ink in ${inkCount} sample notes.`);
  if (pdfCount) verification.push(`The temporary Hub stored annotation overlays for ${pdfCount} sample PDFs.`);
  if (targets.length) {
    const firstLiveInk = [...saved].find(([target]) => target.kind === 'ink-note' && !target.trashAfterSeed);
    try {
      let reached = false;
      for (let pass = 0; pass < VERIFY_PASSES && !reached; pass++) {
        signal.throwIfAborted();
        const status = await hub.agent.call('savesphere.syncNow', {}, { timeoutMs: 130_000 });
        if (status.phase === 'idle' && status.feedSeq >= status.headSeq) {
          if (!firstLiveInk) reached = true;
          else {
            const [target, seq] = firstLiveInk;
            const replicaDoc = await hub.agent.call('savesphere.doc.read', { itemId: target.itemId });
            reached = replicaDoc !== null && replicaDoc.lastSeq >= seq;
          }
        }
        if (!reached) await delay(250, undefined, { signal });
      }
      if (reached && firstLiveInk) verification.push('The isolated desktop replica received a seeded note ink update.');
      else if (!reached) warnings.push('The isolated desktop replica was still catching up after the document updates.');
    } catch {
      signal.throwIfAborted();
      warnings.push('The isolated desktop replica could not verify synchronization after the document updates.');
    }
  }
  signal.throwIfAborted();
  failures.push(...[...failureCounts].map(([reason, count]) => `${reason}: ${count}`));
  return {
    ...report, verification, warnings, failures,
    durationMs: (report.durationMs ?? 0) + Math.round(performance.now() - started),
  };
}
