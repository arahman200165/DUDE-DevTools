/**
 * The Anki package messages and the schema and version decisions (32-SS5, Milestone 1019, PD-250).
 *
 * Field numbers from ankitects/anki `proto/anki/import_export.proto` and `notetypes.proto` (read 2026-12-13, Milestone 1005):
 * `PackageMetadata { Version version = 1 }`, `MediaEntries { repeated MediaEntry entries = 1 }`,
 * `MediaEntry { string name = 1; uint32 size = 2; bytes sha1 = 3; optional uint32 legacy_zip_filename = 255 }`,
 * `Notetype.Config { Kind kind = 1 (0 normal, 1 cloze); string css = 3 }`, `Notetype.Template.Config { string q_format = 1; string a_format = 2 }`.
 *
 * Every decoder throws `ApkgRefused` (a closed reason) and nothing else.
 */
import { ApkgRefused, type ApkgRefusedReason } from './codes.js';
import { concatBytes, encodeBytesField, encodeVarintField, readFields, ProtoError } from './protobuf.js';
import { fromHex, toHex, utf8Decode, utf8Encode } from './utf8.js';

export const PACKAGE_VERSION = { UNKNOWN: 0, LEGACY_1: 1, LEGACY_2: 2, LATEST: 3 } as const;
/** The newest `meta` version this reader understands. */
export const MAX_PACKAGE_VERSION = 3;
/** The newest collection schema this reader understands. */
export const MAX_SCHEMA_VERSION = 18;

/** Pure decision over the `meta` version number. */
export function decidePackageVersion(version: number): { ok: true } | { ok: false; reason: 'package-too-new' } {
  return Number.isInteger(version) && version > MAX_PACKAGE_VERSION ? { ok: false, reason: 'package-too-new' } : { ok: true };
}

export type SchemaDecision = { ok: true } | { ok: false; reason: Extract<ApkgRefusedReason, 'schema-too-new' | 'schema-unsupported' | 'sqlite-not-anki'> };

/**
 * Pure decision over `col.ver`. `latest` is the format (a `collection.anki21b` package carries schema 18; the legacy files carry schema 11).
 * Above 18 is `schema-too-new`; 12 to 17 and anything below 11 is `schema-unsupported`; the other known schema in the wrong container
 * (11 in a latest package, 18 in a legacy one) and a non-integer are `sqlite-not-anki`.
 */
export function decideSchema(colVer: number, latest: boolean): SchemaDecision {
  if (!Number.isInteger(colVer)) return { ok: false, reason: 'sqlite-not-anki' };
  if (colVer > MAX_SCHEMA_VERSION) return { ok: false, reason: 'schema-too-new' };
  const expected = latest ? 18 : 11;
  if (colVer === expected) return { ok: true };
  if (colVer === 11 || colVer === 18) return { ok: false, reason: 'sqlite-not-anki' };
  return { ok: false, reason: 'schema-unsupported' };
}

function guard<T>(reason: ApkgRefusedReason, body: () => T): T {
  try { return body(); } catch (e) {
    if (e instanceof ApkgRefused) throw e;
    throw new ApkgRefused(reason);
  }
}

export function decodePackageMetadata(buf: Uint8Array): number {
  return guard('meta-invalid', () => {
    if (buf.length > 1024) throw new ProtoError();
    let version = 0;
    for (const f of readFields(buf, 16)) if (f.field === 1 && f.wire === 0) version = f.value;
    return version;
  });
}

export const encodePackageMetadata = (version: number): Uint8Array => encodeVarintField(1, version);

export interface MediaEntry {
  name: string;
  size: number;
  /** Lowercase hex, or null when the entry has none. */
  sha1: string | null;
  /** `legacy_zip_filename`, the zip entry number when it is not the position. */
  legacyIndex: number | null;
}

export function decodeMediaEntries(buf: Uint8Array, maxEntries: number): MediaEntry[] {
  return guard('media-map-invalid', () => {
    const out: MediaEntry[] = [];
    for (const f of readFields(buf, maxEntries * 5 + 16)) {
      if (f.field !== 1 || f.wire !== 2) continue;
      if (out.length >= maxEntries) throw new ApkgRefused('too-many-media');
      const e: MediaEntry = { name: '', size: 0, sha1: null, legacyIndex: null };
      for (const g of readFields(f.value, 16)) {
        if (g.field === 1 && g.wire === 2) e.name = utf8Decode(g.value);
        else if (g.field === 2 && g.wire === 0) e.size = g.value;
        else if (g.field === 3 && g.wire === 2) e.sha1 = toHex(g.value);
        else if (g.field === 255 && g.wire === 0) e.legacyIndex = g.value;
      }
      out.push(e);
    }
    return out;
  });
}

export function encodeMediaEntries(entries: readonly { name: string; size: number; sha1: string }[]): Uint8Array {
  return concatBytes(entries.map((e) => encodeBytesField(1, concatBytes([
    encodeBytesField(1, utf8Encode(e.name)),
    encodeVarintField(2, e.size),
    encodeBytesField(3, fromHex(e.sha1) ?? new Uint8Array(0)),
  ]))));
}

/** The note type kind of a schema 18 `notetypes.config` blob: 0 normal, 1 cloze. */
export function decodeNotetypeKind(buf: Uint8Array): 0 | 1 {
  return guard('sqlite-malformed', () => {
    let kind = 0;
    for (const f of readFields(buf, 4096)) if (f.field === 1 && f.wire === 0) kind = f.value;
    return kind === 1 ? 1 : 0;
  });
}

export const encodeNotetypeConfig = (config: { kind: 0 | 1; css?: string }): Uint8Array => concatBytes([encodeVarintField(1, config.kind), encodeBytesField(3, utf8Encode(config.css ?? ''))]);

/** The question and answer formats of a schema 18 `templates.config` blob. They are compared with field names and never executed. */
export function decodeTemplateConfig(buf: Uint8Array): { qfmt: string; afmt: string } {
  return guard('sqlite-malformed', () => {
    let qfmt = '';
    let afmt = '';
    for (const f of readFields(buf, 4096)) {
      if (f.field === 1 && f.wire === 2) qfmt = utf8Decode(f.value);
      else if (f.field === 2 && f.wire === 2) afmt = utf8Decode(f.value);
    }
    return { qfmt, afmt };
  });
}

export const encodeTemplateConfig = (t: { qfmt: string; afmt: string }): Uint8Array => concatBytes([encodeBytesField(1, utf8Encode(t.qfmt)), encodeBytesField(2, utf8Encode(t.afmt))]);
