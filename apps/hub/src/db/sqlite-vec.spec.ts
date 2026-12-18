import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { probeSqliteVec, sqliteVecPin, SQLITE_VEC_DLL_SHA256, SQLITE_VEC_LINUX_X64_SO_SHA256, SQLITE_VEC_VERSION } from './sqlite-vec.js';

const root = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const pin = sqliteVecPin();
const vendored = path.join(root, 'build', 'vendor', 'sqlite-vec', pin?.fileName ?? 'vec0.dll');

describe('sqlite-vec pin', () => {
  it('matches the fetch script', () => {
    const script = readFileSync(path.join(root, 'scripts', 'fetch-sqlite-vec.mjs'), 'utf8');
    expect(script).toContain(`SQLITE_VEC_VERSION = '${SQLITE_VEC_VERSION}'`);
    expect(script).toContain(`SQLITE_VEC_DLL_SHA256 = '${SQLITE_VEC_DLL_SHA256}'`);
    expect(script).toContain(`SQLITE_VEC_LINUX_X64_SO_SHA256 = '${SQLITE_VEC_LINUX_X64_SO_SHA256}'`);
  });
});

describe('the pin per platform (Milestone 1028)', () => {
  it('pins the vendored DLL on Windows x64 and the npm-packed vec0.so on Linux x64 (glibc), and nothing elsewhere', () => {
    expect(sqliteVecPin('win32', 'x64')).toMatchObject({ fileName: 'vec0.dll', sha256: SQLITE_VEC_DLL_SHA256 });
    expect(sqliteVecPin('linux', 'x64')).toMatchObject({ fileName: 'vec0.so', sha256: SQLITE_VEC_LINUX_X64_SO_SHA256 });
    expect(sqliteVecPin('linux', 'arm64')).toBeUndefined();
    expect(sqliteVecPin('darwin', 'arm64')).toBeUndefined();
  });

  it('is the same pin the Hub Dockerfile installs (version and sha256), on a glibc base', () => {
    const dockerfile = readFileSync(path.join(root, 'apps', 'hub', 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain(`sqlite-vec-linux-x64@${SQLITE_VEC_VERSION}`);
    expect(dockerfile).toContain(SQLITE_VEC_LINUX_X64_SO_SHA256);
    expect(dockerfile).toMatch(/FROM node:24-slim AS build/);
    expect(dockerfile).not.toMatch(/FROM node:\d+-alpine/);
  });
});

describe('probeSqliteVec', () => {
  it('reports a missing library as unavailable, not an error', () => {
    const state = probeSqliteVec(path.join(os.tmpdir(), 'dude-no-such-dir', 'vec0.dll'));
    expect(state.available).toBe(false);
  });

  it('refuses a library whose hash does not match the pin without loading it', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dude-vec-'));
    try {
      const fake = path.join(dir, 'vec0.dll');
      writeFileSync(fake, 'not a library');
      const state = probeSqliteVec(fake);
      expect(state.available).toBe(false);
      if (!state.available && pin !== undefined) expect(state.reason).toMatch(/hash mismatch/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(pin === undefined || !existsSync(vendored))('loads the pinned library and reports its version', () => {
    const state = probeSqliteVec(vendored);
    expect(state).toMatchObject({ available: true });
    if (state.available) expect(state.version).toContain(SQLITE_VEC_VERSION);
  });
});
