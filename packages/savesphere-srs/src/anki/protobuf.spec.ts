import { describe, expect, it } from 'vitest';
import { ApkgRefused } from './codes.js';
import {
  decideSchema, decidePackageVersion, decodeMediaEntries, decodeNotetypeKind, decodePackageMetadata, decodeTemplateConfig, encodeMediaEntries, encodeNotetypeConfig, encodePackageMetadata, encodeTemplateConfig,
} from './meta.js';
import { ProtoError, concatBytes, encodeBytesField, encodeVarint, encodeVarintField, readFields, readVarint } from './protobuf.js';
import { utf8Decode, utf8Encode } from './utf8.js';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

describe('protobuf codec', () => {
  it('round-trips varints, including values over 2^32', () => {
    for (const n of [0, 1, 127, 128, 300, 16383, 16384, 2 ** 32 - 1, 2 ** 32, 2 ** 40 + 5, Number.MAX_SAFE_INTEGER]) expect(readVarint(encodeVarint(n), 0)).toEqual([n, encodeVarint(n).length]);
    expect(() => encodeVarint(-1)).toThrow(RangeError);
  });

  it('reads the pinned meta vectors', () => {
    expect([...encodePackageMetadata(3)]).toEqual([0x08, 0x03]);
    expect(decodePackageMetadata(Uint8Array.from([0x08, 0x03]))).toBe(3);
    expect(decodePackageMetadata(new Uint8Array(0))).toBe(0);
    expect(decodePackageMetadata(concatBytes([encodeVarintField(2, 9), encodeVarintField(1, 2)]))).toBe(2);
  });

  it('round-trips the media list, the note type config and the template config', () => {
    const list = [{ name: 'a.png', size: 5, sha1: '00'.repeat(20) }, { name: 'é.mp3', size: 70_000, sha1: 'ff'.repeat(20) }];
    expect(decodeMediaEntries(encodeMediaEntries(list), 10).map((e) => ({ name: e.name, size: e.size, sha1: e.sha1 }))).toEqual(list);
    expect(decodeNotetypeKind(encodeNotetypeConfig({ kind: 1, css: '.x{}' }))).toBe(1);
    expect(decodeNotetypeKind(encodeNotetypeConfig({ kind: 0 }))).toBe(0);
    expect(decodeTemplateConfig(encodeTemplateConfig({ qfmt: '{{Front}}', afmt: '{{Back}}' }))).toEqual({ qfmt: '{{Front}}', afmt: '{{Back}}' });
  });

  it('refuses a malformed or oversized message with a typed refusal', () => {
    expect(() => readFields(Uint8Array.from([0x08]))).toThrow(ProtoError);
    expect(() => readFields(Uint8Array.from([0x0b]))).toThrow(ProtoError); // group
    expect(() => readFields(Uint8Array.from([0x00, 0x01]))).toThrow(ProtoError); // field 0
    expect(() => readFields(Uint8Array.from([0x12, 0x05, 0x01]))).toThrow(ProtoError); // truncated length
    expect(() => readVarint(new Uint8Array(11).fill(0x80), 0)).toThrow(ProtoError);
    expect(() => readFields(concatBytes(Array.from({ length: 20 }, () => encodeVarintField(1, 1))), 16)).toThrow(ProtoError);
    expect(() => decodePackageMetadata(Uint8Array.from([0x08]))).toThrowError(expect.objectContaining({ reason: 'meta-invalid' }));
    expect(() => decodePackageMetadata(new Uint8Array(2000))).toThrow(ApkgRefused);
    expect(() => decodeMediaEntries(Uint8Array.from([0x0a, 0x7f]), 10)).toThrowError(expect.objectContaining({ reason: 'media-map-invalid' }));
    const many = concatBytes(Array.from({ length: 11 }, () => encodeBytesField(1, encodeBytesField(1, utf8Encode('x')))));
    expect(() => decodeMediaEntries(many, 10)).toThrowError(expect.objectContaining({ reason: 'too-many-media' }));
    expect(() => decodeNotetypeKind(Uint8Array.from([0xff]))).toThrowError(expect.objectContaining({ reason: 'sqlite-malformed' }));
  });

  it('hostile fuzz: 20,000 random and mutated messages only ever succeed or throw a typed error', () => {
    const rand = rng(1019);
    const valid = [
      encodePackageMetadata(3), encodeMediaEntries([{ name: 'a.png', size: 5, sha1: 'ab'.repeat(20) }]), encodeNotetypeConfig({ kind: 1, css: 'x' }), encodeTemplateConfig({ qfmt: 'a', afmt: 'b' }),
    ];
    const decoders: ((b: Uint8Array) => unknown)[] = [
      (b) => decodePackageMetadata(b), (b) => decodeMediaEntries(b, 50), (b) => decodeNotetypeKind(b), (b) => decodeTemplateConfig(b), (b) => readFields(b, 64),
    ];
    for (let i = 0; i < 20_000; i++) {
      let bytes: Uint8Array;
      if (i % 2 === 0) { bytes = new Uint8Array(Math.floor(rand() * 64)); for (let k = 0; k < bytes.length; k++) bytes[k] = Math.floor(rand() * 256); }
      else { bytes = Uint8Array.from(valid[i % valid.length]!); for (let m = 0; m < 1 + Math.floor(rand() * 4); m++) bytes[Math.floor(rand() * bytes.length)] = Math.floor(rand() * 256); if (rand() < 0.3) bytes = bytes.subarray(0, Math.floor(rand() * bytes.length)); }
      for (const d of decoders) {
        try { d(bytes); } catch (e) { expect(e instanceof ApkgRefused || e instanceof ProtoError).toBe(true); }
      }
    }
  });
});

describe('version and schema decisions', () => {
  it('refuses a meta version above 3', () => {
    expect(decidePackageVersion(3)).toEqual({ ok: true });
    expect(decidePackageVersion(1)).toEqual({ ok: true });
    expect(decidePackageVersion(4)).toEqual({ ok: false, reason: 'package-too-new' });
  });

  it('decides col.ver: above 18 too new, 12 to 17 unsupported, 11 and 18 by container', () => {
    expect(decideSchema(18, true)).toEqual({ ok: true });
    expect(decideSchema(11, false)).toEqual({ ok: true });
    expect(decideSchema(19, true)).toEqual({ ok: false, reason: 'schema-too-new' });
    expect(decideSchema(19, false)).toEqual({ ok: false, reason: 'schema-too-new' });
    for (let v = 12; v <= 17; v++) { expect(decideSchema(v, true)).toEqual({ ok: false, reason: 'schema-unsupported' }); expect(decideSchema(v, false)).toEqual({ ok: false, reason: 'schema-unsupported' }); }
    expect(decideSchema(10, false)).toEqual({ ok: false, reason: 'schema-unsupported' });
    expect(decideSchema(11, true)).toEqual({ ok: false, reason: 'sqlite-not-anki' });
    expect(decideSchema(18, false)).toEqual({ ok: false, reason: 'sqlite-not-anki' });
    expect(decideSchema(Number.NaN, true)).toEqual({ ok: false, reason: 'sqlite-not-anki' });
    expect(decideSchema(11.5, false)).toEqual({ ok: false, reason: 'sqlite-not-anki' });
  });
});

describe('utf8', () => {
  it('round-trips text and replaces invalid sequences', () => {
    for (const s of ['', 'abc', 'é', '日本語', '😀 mix', '\u0000x']) expect(utf8Decode(utf8Encode(s))).toBe(s);
    expect(utf8Decode(Uint8Array.from([0xff, 0x61, 0xc0, 0x80, 0xe2, 0x82]))).toBe('�a����');
    expect([...utf8Encode('é')]).toEqual([0xc3, 0xa9]);
  });
});
