import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import * as Y from 'yjs';
import {
  ATTACHMENTS_PER_ITEM_MAX, COLLECTIONS_PER_ITEM_MAX, COLLECTION_DEPTH_MAX, EXPORT_MANIFEST_PATH, EXPORT_MAX_PARTS, EXPORT_STATES_DIR, EXPORT_STRUCTURE_PATH, EXPORT_VAULT_PATH,
  LINKS_PER_ITEM_MAX, TAGS_PER_ITEM_MAX, EXPORT_EXCLUDED_ARTIFACT_KINDS, exportCollisionKey, isSafeExportPath, isValidCollectionName, isValidLinkLabel, isValidTitle, normalizeTagName, normalizeUrl, parseExportManifest,
  validateExportNoteState, validateExportStructure, verifyExportParts,
} from '@dude-devtools/savesphere';
import type { ActualPart, ExportManifest, ExportStructure, ManifestProblem } from '@dude-devtools/savesphere';
import { DOC_STATE_CEILING_BYTES, createNoteDoc } from '@dude-devtools/savesphere-doc';
import type { SaveSphereImportRefusal } from '@dude-devtools/contracts/hub';
import { PackageFormatError, readPackage } from '../export/package-reader.js';
import { ANNOTATION_ORDINAL_BASE, DERIVED_ORDINAL_BASE } from '../processing/derived-passages.js';

/**
 * The verification half of the SaveSphere import (32-SS2, Milestone 886, PD-178, PD-179): ONE streaming pass over an export package that touches nothing but a private work
 * directory. The order is the contract. Every entry is read once, hashed as it goes and its PATH checked against the closed export path set (a traversal, an absolute path, a
 * backslash, a device name, a duplicate by collision key and anything past the entry cap is refused before its bytes matter); the manifest, which is LAST in a package, is then
 * parsed (format id, version, every count, every part record, the vault record) and its SELF-HASH checked; every listed part must exist with the listed size and SHA-256 and no
 * other file may be present; only after all of that are the deferred per-part verdicts (a note state that is too big or does not decode) and the structure document (shape, ids,
 * references, the PD-161 ceilings, the counts against the manifest) judged. A part that was changed is therefore always `part-damaged` and a manifest that was edited always
 * `manifest-tampered`, never a downstream surprise. A refusal is ONE closed code (`SaveSphereImportRefusal`), never a name, a path or a message from the package.
 *
 * Note states are decoded here, size-checked against the 4 MiB ceiling and, when `workDir` is given, spooled as raw bytes (`states/<itemId>.bin`) for the apply; the vault part is
 * spooled byte for byte (it is ciphertext); markdown copies and originals are only hashed (the Markdown is never read to build a note: the exact Yjs state is). Memory is one
 * entry at a time except the manifest and `structure.json`, which are capped (`jsonBytes`).
 */
export class ImportRefusal extends Error {
  constructor(readonly reason: SaveSphereImportRefusal) {
    super(reason);
    this.name = 'ImportRefusal';
  }
}

export interface PackageLimits {
  /** A note's Yjs state (PD-161). */
  stateBytes: number;
  /** `manifest.json` and `structure.json`. */
  jsonBytes: number;
  /** Entries a package may hold. */
  maxEntries: number;
}

export const DEFAULT_PACKAGE_LIMITS: PackageLimits = { stateBytes: DOC_STATE_CEILING_BYTES, jsonBytes: 128 * 1024 * 1024, maxEntries: EXPORT_MAX_PARTS + 2 };

export interface VerifiedOriginal { path: string; sha256: string; bytes: number }

export interface VerifiedPackage {
  manifest: ExportManifest;
  structure: ExportStructure;
  /** Item id to the spooled raw Yjs state (only when a work directory was given). */
  stateFiles: Map<string, string>;
  /** The spooled `vault.enc` (only when a work directory was given and the package holds the vault). */
  vaultFile: string | null;
  /** The distinct originals the attachments use, with the listed size and SHA-256 (what the apply streams into the blob store). */
  originals: VerifiedOriginal[];
  originalBytes: number;
}

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const STATE_PATH = /^states\/([A-Za-z0-9_-]{1,64})\.json$/;

/** Which closed refusal a manifest problem is, most specific first. */
const MANIFEST_REFUSAL: Record<ManifestProblem['code'], SaveSphereImportRefusal> = {
  'not-json': 'manifest-invalid', 'wrong-format': 'not-a-package', 'unsupported-version': 'unsupported-version', malformed: 'manifest-invalid', 'unsafe-path': 'unsafe-path',
  'duplicate-path': 'duplicate-path', 'kind-mismatch': 'manifest-invalid', 'bad-hash': 'manifest-invalid', 'too-many-parts': 'limit-exceeded', 'self-hash-mismatch': 'manifest-tampered',
  'vault-inconsistent': 'manifest-invalid', 'missing-part': 'part-damaged', 'unlisted-part': 'part-damaged', 'size-mismatch': 'part-damaged', 'hash-mismatch': 'part-damaged',
};
const PRIORITY: readonly SaveSphereImportRefusal[] = ['not-a-package', 'unsupported-version', 'manifest-tampered', 'manifest-invalid', 'unsafe-path', 'duplicate-path', 'limit-exceeded', 'part-damaged'];

export function refusalOfProblems(problems: readonly ManifestProblem[]): SaveSphereImportRefusal {
  const reasons = new Set(problems.map((problem) => MANIFEST_REFUSAL[problem.code]));
  return PRIORITY.find((reason) => reasons.has(reason)) ?? 'manifest-invalid';
}

async function readWhole(body: AsyncIterable<Uint8Array>, size: number, max: number): Promise<Buffer> {
  if (size > max) throw new ImportRefusal('limit-exceeded');
  const parts: Buffer[] = [];
  for await (const chunk of body) parts.push(Buffer.from(chunk));
  return Buffer.concat(parts);
}

interface StateVerdict { problem: 'state-invalid' | 'state-too-large' | null; state?: Uint8Array; docKind?: 'canvas' }

/** A note state document: the format envelope, base64, the ceiling and a real Yjs update. */
function judgeState(bytes: Buffer, itemId: string, limit: number): StateVerdict {
  let json: unknown;
  try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return { problem: 'state-invalid' }; }
  if (!validateExportNoteState(json, itemId)) return { problem: 'state-invalid' };
  const state = new Uint8Array(Buffer.from(json.yjsStateBase64, 'base64'));
  if (state.byteLength > limit) return { problem: 'state-too-large' };
  const scratch = createNoteDoc();
  try { Y.applyUpdate(scratch, state); } catch { return { problem: 'state-invalid' }; } finally { scratch.destroy(); }
  return { problem: null, state, ...(json.docKind === 'canvas' ? { docKind: 'canvas' as const } : {}) };
}

function spoolTo(file: string, bytes: Uint8Array): void {
  const fd = openSync(file, 'wx', 0o600);
  try {
    let at = 0;
    while (at < bytes.length) at += writeSync(fd, bytes, at, bytes.length - at);
  } finally {
    closeSync(fd);
  }
}

/**
 * Verifies the package `open` streams. With `workDir` the note states and the vault part are spooled there; without it (a preview) nothing is written anywhere. Throws
 * `ImportRefusal` with the closed reason; any other error (the disk) is the caller's `write-failed`.
 */
export async function verifyPackage(open: () => Promise<Readable>, options: { workDir?: string; limits?: Partial<PackageLimits> } = {}): Promise<VerifiedPackage> {
  const limits = { ...DEFAULT_PACKAGE_LIMITS, ...options.limits };
  const { workDir } = options;
  // A state document is its state in base64 plus a small envelope.
  const stateEntryMax = Math.ceil(limits.stateBytes * 4 / 3) + 4096;
  const seen = new Set<string>();
  const actual: ActualPart[] = [];
  const deferred = new Map<string, 'state-invalid' | 'state-too-large'>();
  const stateFiles = new Map<string, string>();
  const stateSeen = new Set<string>();
  /** The items whose state part is a canvas document (`docKind: 'canvas'`); every other state is a note body. */
  const canvasStates = new Set<string>();
  let manifestBytes: Buffer | undefined;
  let structureBytes: Buffer | undefined;
  let vaultFile: string | null = null;
  if (workDir !== undefined) mkdirSync(path.join(workDir, 'states'), { recursive: true, mode: 0o700 });

  const stream = await open();
  try {
    let entries = 0;
    for await (const entry of readPackage(() => stream)) {
      entries += 1;
      if (entries > limits.maxEntries) throw new ImportRefusal('limit-exceeded');
      if (!isSafeExportPath(entry.path)) throw new ImportRefusal('unsafe-path');
      const key = exportCollisionKey(entry.path);
      if (seen.has(key)) throw new ImportRefusal('duplicate-path');
      seen.add(key);

      if (entry.path === EXPORT_MANIFEST_PATH) {
        manifestBytes = await readWhole(entry.body, entry.size, limits.jsonBytes);
        continue;
      }
      const hash = createHash('sha256');
      let bytes = 0;
      const stateMatch = STATE_PATH.exec(entry.path);
      let whole: Buffer | undefined;
      if (entry.path === EXPORT_STRUCTURE_PATH) {
        whole = await readWhole(entry.body, entry.size, limits.jsonBytes);
        structureBytes = whole;
        hash.update(whole);
        bytes = whole.length;
      } else if (stateMatch !== null && entry.size <= stateEntryMax) {
        whole = await readWhole(entry.body, entry.size, stateEntryMax);
        hash.update(whole);
        bytes = whole.length;
      } else if (entry.path === EXPORT_VAULT_PATH && workDir !== undefined) {
        vaultFile = path.join(workDir, 'vault.enc');
        const fd = openSync(vaultFile, 'wx', 0o600);
        try {
          for await (const chunk of entry.body) {
            hash.update(chunk);
            bytes += chunk.length;
            let at = 0;
            while (at < chunk.length) at += writeSync(fd, chunk, at, chunk.length - at);
          }
        } finally {
          closeSync(fd);
        }
      } else {
        // Markdown copies, originals and everything else: hashed as they stream, never kept.
        for await (const chunk of entry.body) { hash.update(chunk); bytes += chunk.length; }
        if (stateMatch !== null) deferred.set(entry.path, 'state-too-large');
      }
      actual.push({ path: entry.path, bytes, sha256: hash.digest('hex') });

      if (stateMatch !== null && whole !== undefined) {
        const itemId = stateMatch[1]!;
        const verdict = judgeState(whole, itemId, limits.stateBytes);
        if (verdict.problem !== null) deferred.set(entry.path, verdict.problem);
        else if (workDir !== undefined && verdict.state !== undefined) {
          const file = path.join(workDir, 'states', `${itemId}.bin`);
          spoolTo(file, verdict.state);
          stateFiles.set(itemId, file);
        }
        stateSeen.add(itemId);
        if (verdict.docKind === 'canvas') canvasStates.add(itemId);
      }
    }
  } catch (error) {
    if (error instanceof ImportRefusal) throw error;
    // Not gzip, not tar, truncated, a bad header checksum, an unreadable blob: the package cannot be read at all. Disk faults of the work directory keep their own error.
    const code = (error as { code?: unknown }).code;
    if (error instanceof PackageFormatError || (typeof code === 'string' && code.startsWith('Z_')) || (error as Error).message?.includes('unexpected end of file')) throw new ImportRefusal('not-a-package');
    throw error;
  } finally {
    stream.destroy();
  }

  // 1. The manifest: format, version, self-hash.
  if (manifestBytes === undefined) throw new ImportRefusal('manifest-invalid');
  const parsed = parseExportManifest(manifestBytes, sha256Hex);
  if (parsed.manifest === null) throw new ImportRefusal(refusalOfProblems(parsed.problems));
  const { manifest } = parsed;
  // 2. Every part, by size and SHA-256, and nothing unlisted.
  const partProblems = verifyExportParts(manifest, actual);
  if (partProblems.length > 0) throw new ImportRefusal(refusalOfProblems(partProblems));
  // 3. Note states.
  const stateProblems = [...deferred.values()];
  if (stateProblems.includes('state-too-large')) throw new ImportRefusal('state-too-large');
  if (stateProblems.length > 0) throw new ImportRefusal('state-invalid');
  // 4. The structure.
  if (structureBytes === undefined) throw new ImportRefusal('structure-invalid');
  let json: unknown;
  try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(structureBytes)); } catch { throw new ImportRefusal('structure-invalid'); }
  if (validateExportStructure(json, manifest.exportId).length > 0) throw new ImportRefusal('structure-invalid');
  const structure = json as ExportStructure;
  const originals = checkStructure(structure, manifest, stateSeen, canvasStates);
  return {
    manifest, structure, stateFiles, vaultFile, originals: originals.list, originalBytes: originals.bytes,
  };
}

/** Cross-checks the structure against the manifest and the PD-161 ceilings; returns the distinct originals. Throws `structure-invalid` or `limit-exceeded`. */
function checkStructure(structure: ExportStructure, manifest: ExportManifest, stateSeen: ReadonlySet<string>, canvasStates: ReadonlySet<string>): { list: VerifiedOriginal[]; bytes: number } {
  const bad = (): never => { throw new ImportRefusal('structure-invalid'); };
  const over = (): never => { throw new ImportRefusal('limit-exceeded'); };
  const partByPath = new Map(manifest.parts.map((part) => [part.path, part]));

  const tagNames = new Set<string>();
  const tagIds = new Set<string>();
  for (const tag of structure.tags) {
    if (normalizeTagName(tag.name) !== tag.name) bad();
    if (tagNames.has(tag.name) || tagIds.has(tag.id)) bad();
    tagNames.add(tag.name);
    tagIds.add(tag.id);
  }

  const parentOf = new Map(structure.collections.map((c) => [c.id, c.parentId]));
  for (const collection of structure.collections) {
    if (!isValidCollectionName(collection.name) || !Number.isSafeInteger(collection.sort)) bad();
    let depth = 1;
    for (let at = collection.parentId; at !== null; at = parentOf.get(at) ?? null) {
      depth += 1;
      if (depth > COLLECTION_DEPTH_MAX + 1) break;
    }
    if (depth > COLLECTION_DEPTH_MAX + 1) bad(); // a cycle never ends
    if (depth > COLLECTION_DEPTH_MAX) over();
  }

  const itemById = new Map(structure.items.map((item) => [item.id, item]));
  const statePaths = new Set<string>();
  for (const item of structure.items) {
    if (!isValidTitle(item.title)) over();
    if (item.tags.length > TAGS_PER_ITEM_MAX || item.collectionIds.length > COLLECTIONS_PER_ITEM_MAX) over();
    if (new Set(item.tags).size !== item.tags.length || new Set(item.collectionIds).size !== item.collectionIds.length) bad();
    for (const name of item.tags) if (normalizeTagName(name) !== name) bad();
    if (item.conflictOf === item.id) bad();
    const markdown = partByPath.get(item.markdownPath);
    if (markdown === undefined || markdown.kind !== 'item-markdown') bad();
    if (item.statePath !== null) {
      if (item.statePath !== `${EXPORT_STATES_DIR}/${item.id}.json` || !stateSeen.has(item.id) || partByPath.get(item.statePath)?.kind !== 'structure') bad();
      // A canvas's state part says it is one, and a note's does not: a canvas document is never placed as a note body or the other way round.
      if ((item.type === 'canvas') !== canvasStates.has(item.id)) bad();
      statePaths.add(item.statePath as string);
    }
  }
  // A state part with no note is stray content, not something the apply could place.
  for (const part of manifest.parts) if (part.path.startsWith(`${EXPORT_STATES_DIR}/`) && !statePaths.has(part.path)) bad();

  const linksFrom = new Map<string, number>();
  const linkIds = new Set<string>();
  for (const link of structure.links) {
    if (linkIds.has(link.id)) bad();
    linkIds.add(link.id);
    linksFrom.set(link.fromItemId, (linksFrom.get(link.fromItemId) ?? 0) + 1);
    if (link.label !== null && !isValidLinkLabel(link.label)) bad();
    if (link.toBlockId !== null && link.toItemId === null) bad();
    if (link.toItemId === null && link.targetText === null) bad();
    if (link.source === 'wikilink' && (link.targetText === null || link.targetText.length === 0)) bad();
    if (link.toItemId !== null && link.toItemId === link.fromItemId && link.kind === 'conflict-of') bad();
  }
  for (const count of linksFrom.values()) if (count > LINKS_PER_ITEM_MAX) over();

  const perItem = new Map<string, number>();
  const originalsOfItem = new Map<string, number>();
  const distinct = new Map<string, VerifiedOriginal>();
  const attachmentIds = new Set<string>();
  for (const attachment of structure.attachments) {
    if (attachmentIds.has(attachment.id)) bad();
    attachmentIds.add(attachment.id);
    const item = itemById.get(attachment.itemId);
    if (item === undefined) bad();
    perItem.set(attachment.itemId, (perItem.get(attachment.itemId) ?? 0) + 1);
    if (attachment.name.length < 1 || attachment.name.length > 255 || attachment.mediaType.length < 3 || attachment.mediaType.length > 127) bad();
    // A file's own file and a bookmark's archived media are `original`; a file keeps its earlier versions as attachments.
    if (attachment.role === 'original' && item!.type !== 'file' && item!.type !== 'bookmark') bad();
    if (attachment.role === 'original') {
      originalsOfItem.set(attachment.itemId, (originalsOfItem.get(attachment.itemId) ?? 0) + 1);
      if (attachment.trashedAt !== null) bad();
    }
    const part = partByPath.get(attachment.path);
    if (part === undefined || part.kind !== 'original' || part.sha256 !== attachment.sha256 || part.bytes !== attachment.size) bad();
    distinct.set(attachment.sha256, { path: attachment.path, sha256: attachment.sha256, bytes: attachment.size });
  }
  for (const count of perItem.values()) if (count > ATTACHMENTS_PER_ITEM_MAX) over();
  for (const count of originalsOfItem.values()) if (count > 1) bad();

  // The manifest's counts are the exporter's own claim about this structure; a package whose counts differ was not written by DUDE-DevTools's exporter.
  const c = manifest.counts;
  const notes = structure.items.filter((item) => item.type === 'note').length;
  const canvases = structure.items.filter((item) => item.type === 'canvas').length;
  const matches = c.items === structure.items.length && c.notes === notes && c.files === structure.items.filter((item) => item.type === 'file').length && (c.canvases ?? 0) === canvases
    && c.trashedItems === structure.items.filter((item) => item.trashedAt !== null).length && c.collections === structure.collections.length && c.tags === structure.tags.length
    && c.links === structure.links.length && c.attachments === structure.attachments.length && c.originals === manifest.parts.filter((part) => part.kind === 'original').length
    && c.vaultItems === (manifest.vault.present ? manifest.vault.items : 0);
  if (!matches) bad();
  for (const blob of structure.blobs) {
    const part = partByPath.get(blob.path);
    if (part === undefined || part.kind !== 'original' || part.sha256 !== blob.sha256 || part.bytes !== blob.size) bad();
    distinct.set(blob.sha256, { path: blob.path, sha256: blob.sha256, bytes: blob.size });
  }
  // A record may only name a blob the package itself carries, never one that merely happens to be on the receiving Hub.
  const carried = new Set(structure.blobs.map((blob) => blob.sha256));
  const { bookmarks, derivedArtifacts, derivedPassages } = structure.records;
  for (const row of bookmarks) {
    for (const sha of [row['icon_sha256'], row['image_sha256']]) if (sha !== null && !carried.has(sha as string)) bad();
    if (typeof row['url'] !== 'string' || normalizeUrl(row['url']) === null) bad();
  }
  for (const row of derivedArtifacts) {
    if ((EXPORT_EXCLUDED_ARTIFACT_KINDS as readonly string[]).includes(row['kind'] as string)) bad();
    if (row['output_sha256'] !== null && !carried.has(row['output_sha256'] as string)) bad();
  }
  for (const row of derivedPassages) if (typeof row['ordinal'] !== 'number' || row['ordinal'] < DERIVED_ORDINAL_BASE || row['ordinal'] >= ANNOTATION_ORDINAL_BASE) bad();
  const list = [...distinct.values()];
  return { list, bytes: list.reduce((sum, original) => sum + original.bytes, 0) };
}
