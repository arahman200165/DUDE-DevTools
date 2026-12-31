import { isSha256Hex } from '../ids.js';
import { EXPORT_FORMAT_ID, EXPORT_FORMAT_VERSION, EXPORT_MANIFEST_PATH, EXPORT_MAX_PARTS, EXPORT_PART_KINDS, EXPORT_VAULT_PATH } from './format.js';
import type { ExportCounts, ExportManifest, ExportPart, ExportVaultRecord } from './format.js';
import { exportCollisionKey, exportKindOfPath, isSafeExportPath } from './paths.js';

/** The host's SHA-256 of bytes as lower-case hex (Node `crypto`, `@noble/hashes`, Web Crypto): injected so this package stays host-free. */
export type Sha256Hex = (bytes: Uint8Array) => string;

const encoder = new TextEncoder();

/** JSON with object keys sorted at every level and no whitespace: the byte-stable form the self-hash covers. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

/** SHA-256 over the canonical JSON of the manifest without `selfSha256`. */
export function manifestSelfHash(manifest: Omit<ExportManifest, 'selfSha256'> | ExportManifest, sha256Hex: Sha256Hex): string {
  const { selfSha256: _omitted, ...rest } = manifest as ExportManifest;
  return sha256Hex(encoder.encode(canonicalJson(rest)));
}

/** Builds a complete manifest, stamping its self-hash. */
export function sealManifest(input: Omit<ExportManifest, 'format' | 'version' | 'selfSha256'>, sha256Hex: Sha256Hex): ExportManifest {
  const body = { format: EXPORT_FORMAT_ID, version: EXPORT_FORMAT_VERSION, ...input } as const;
  return { ...body, selfSha256: manifestSelfHash(body as Omit<ExportManifest, 'selfSha256'>, sha256Hex) };
}

export type ManifestProblemCode =
  | 'not-json' | 'wrong-format' | 'unsupported-version' | 'malformed' | 'unsafe-path' | 'duplicate-path' | 'kind-mismatch' | 'bad-hash' | 'too-many-parts'
  | 'self-hash-mismatch' | 'vault-inconsistent' | 'missing-part' | 'unlisted-part' | 'size-mismatch' | 'hash-mismatch';

export interface ManifestProblem { code: ManifestProblemCode; path?: string; message: string }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const COUNT_KEYS: readonly (keyof ExportCounts)[] = ['items', 'notes', 'files', 'trashedItems', 'collections', 'tags', 'links', 'attachments', 'originals', 'vaultItems'];

function parseVault(value: unknown, problems: ManifestProblem[]): ExportVaultRecord | null {
  if (!isRecord(value) || typeof value['present'] !== 'boolean') { problems.push({ code: 'malformed', message: 'The vault record is missing.' }); return null; }
  if (value['present'] === false) return { present: false };
  const kdf = value['kdf'];
  const ok = value['passphraseRequired'] === true && value['cipher'] === 'xchacha20poly1305' && value['part'] === EXPORT_VAULT_PATH && value['nonce'] === 'per-frame'
    && isCount(value['items']) && isRecord(kdf) && kdf['name'] === 'argon2id' && isCount(kdf['m']) && isCount(kdf['t']) && isCount(kdf['p']) && typeof kdf['salt'] === 'string';
  if (!ok) { problems.push({ code: 'vault-inconsistent', message: 'The vault record is not valid.' }); return null; }
  return value as unknown as ExportVaultRecord;
}

/**
 * Parses and validates `manifest.json`. Checks the format id and version, every count, every part (safe path, no duplicate path by `exportCollisionKey`,
 * a kind that matches the path, a real SHA-256, a size), the vault record against the parts, and the self-hash. Returns every problem found; the manifest
 * is returned only when there is none.
 */
export function parseExportManifest(bytes: Uint8Array, sha256Hex: Sha256Hex): { manifest: ExportManifest | null; problems: ManifestProblem[] } {
  const problems: ManifestProblem[] = [];
  let json: unknown;
  try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return { manifest: null, problems: [{ code: 'not-json', message: 'The manifest is not valid JSON.' }] }; }
  if (!isRecord(json) || json['format'] !== EXPORT_FORMAT_ID) return { manifest: null, problems: [{ code: 'wrong-format', message: 'This is not a DUDE-DevTools SaveSphere export.' }] };
  if (json['version'] !== EXPORT_FORMAT_VERSION) return { manifest: null, problems: [{ code: 'unsupported-version', message: 'This export uses a format this version does not read.' }] };
  if (typeof json['exportId'] !== 'string' || json['exportId'].length === 0 || typeof json['createdAt'] !== 'string' || Number.isNaN(Date.parse(json['createdAt']))) problems.push({ code: 'malformed', message: 'The export id or date is missing.' });
  const counts = json['counts'];
  if (!isRecord(counts) || COUNT_KEYS.some((key) => !isCount(counts[key])) || (counts['canvases'] !== undefined && !isCount(counts['canvases']))) problems.push({ code: 'malformed', message: 'The counts are not valid.' });
  const rawParts = json['parts'];
  const parts: ExportPart[] = [];
  if (!Array.isArray(rawParts)) problems.push({ code: 'malformed', message: 'The part list is missing.' });
  else if (rawParts.length > EXPORT_MAX_PARTS) problems.push({ code: 'too-many-parts', message: 'The export lists too many parts.' });
  else {
    const seen = new Set<string>();
    for (const raw of rawParts) {
      if (!isRecord(raw) || typeof raw['path'] !== 'string' || !isCount(raw['bytes']) || typeof raw['sha256'] !== 'string' || typeof raw['kind'] !== 'string') {
        problems.push({ code: 'malformed', message: 'A part record is not valid.' });
        continue;
      }
      const path = raw['path'];
      if (!isSafeExportPath(path) || path === EXPORT_MANIFEST_PATH) { problems.push({ code: 'unsafe-path', path: path.slice(0, 80), message: 'A part has an unsafe path.' }); continue; }
      const key = exportCollisionKey(path);
      if (seen.has(key)) { problems.push({ code: 'duplicate-path', path, message: 'Two parts share a path.' }); continue; }
      seen.add(key);
      if (!(EXPORT_PART_KINDS as readonly string[]).includes(raw['kind']) || exportKindOfPath(path) !== raw['kind']) { problems.push({ code: 'kind-mismatch', path, message: 'A part kind does not match its path.' }); continue; }
      if (!isSha256Hex(raw['sha256'])) { problems.push({ code: 'bad-hash', path, message: 'A part checksum is not a SHA-256.' }); continue; }
      parts.push({ path, bytes: raw['bytes'], sha256: raw['sha256'], kind: raw['kind'] as ExportPart['kind'] });
    }
  }
  const vault = parseVault(json['vault'], problems);
  if (vault !== null) {
    const listed = parts.some((part) => part.kind === 'vault');
    if (vault.present !== listed) problems.push({ code: 'vault-inconsistent', message: 'The vault record and the part list disagree.' });
  }
  if (typeof json['selfSha256'] !== 'string' || json['selfSha256'] !== manifestSelfHash(json as unknown as ExportManifest, sha256Hex)) problems.push({ code: 'self-hash-mismatch', message: 'The manifest was changed after it was written.' });
  if (problems.length > 0) return { manifest: null, problems };
  return { manifest: { ...(json as unknown as ExportManifest), parts, vault: vault as ExportVaultRecord }, problems };
}

export interface ActualPart { path: string; bytes: number; sha256: string }

/**
 * Checks what a reader actually found against the manifest: every listed part present with the listed size and SHA-256, and nothing in the package the
 * manifest does not list. `actual` is whatever the reader hashed (it may stream); `manifest.json` itself is not a part. Returns every problem.
 */
export function verifyExportParts(manifest: ExportManifest, actual: Iterable<ActualPart>): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  const found = new Map<string, ActualPart>();
  for (const part of actual) {
    if (part.path === EXPORT_MANIFEST_PATH) continue;
    if (found.has(part.path)) problems.push({ code: 'duplicate-path', path: part.path, message: 'The package holds a path twice.' });
    found.set(part.path, part);
  }
  const listed = new Set<string>();
  for (const part of manifest.parts) {
    listed.add(part.path);
    const got = found.get(part.path);
    if (got === undefined) problems.push({ code: 'missing-part', path: part.path, message: 'A listed part is missing.' });
    else if (got.bytes !== part.bytes) problems.push({ code: 'size-mismatch', path: part.path, message: 'A part has a different size than listed.' });
    else if (got.sha256 !== part.sha256) problems.push({ code: 'hash-mismatch', path: part.path, message: 'A part does not match its checksum.' });
  }
  for (const path of found.keys()) if (!listed.has(path)) problems.push({ code: 'unlisted-part', path, message: 'The package holds a file the manifest does not list.' });
  return problems;
}

/** The whole check over bytes already in memory: parse and self-hash the manifest, then compare every given file (by path) with its listing. */
export function verifyExportBytes(files: ReadonlyMap<string, Uint8Array>, sha256Hex: Sha256Hex): { manifest: ExportManifest | null; problems: ManifestProblem[] } {
  const raw = files.get(EXPORT_MANIFEST_PATH);
  if (raw === undefined) return { manifest: null, problems: [{ code: 'missing-part', path: EXPORT_MANIFEST_PATH, message: 'The package has no manifest.' }] };
  const parsed = parseExportManifest(raw, sha256Hex);
  if (parsed.manifest === null) return parsed;
  const actual: ActualPart[] = [];
  for (const [path, bytes] of files) if (path !== EXPORT_MANIFEST_PATH) actual.push({ path, bytes: bytes.length, sha256: sha256Hex(bytes) });
  const problems = verifyExportParts(parsed.manifest, actual);
  return { manifest: problems.length === 0 ? parsed.manifest : null, problems };
}
