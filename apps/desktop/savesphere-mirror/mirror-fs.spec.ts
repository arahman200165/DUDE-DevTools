import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMirrorEngine } from './mirror-engine';
import { createNodeMirrorFs } from './mirror-fs';
import { MIRROR_FS_VERBS, MirrorFsError } from './mirror-ports';
import { createMemJournal, createMemTrash, createMemAttachments, createMemMirrorFs, payload, testGrant } from './mirror-test-kit';

let base: string;
beforeAll(() => { base = mkdtempSync(join(tmpdir(), 'dude-mirrorfs-')); });
afterAll(() => { rmSync(base, { recursive: true, force: true }); });
const strip = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('the mirror file system cannot overwrite, and deletes only through its two removal verbs', () => {
  it('exposes exactly the listed verbs', () => {
    expect(Object.keys(createNodeMirrorFs()).sort()).toEqual([...MIRROR_FS_VERBS].sort());
    expect([...MIRROR_FS_VERBS]).toEqual(['lstat', 'hashFile', 'mkdirp', 'writeTemp', 'writeNew', 'rename', 'readdir', 'readFile', 'removeFile', 'removeEmptyDir']);
    expect(Object.keys(createMemMirrorFs().fs).sort()).toEqual([...MIRROR_FS_VERBS].sort());
  });

  it('no mirror module but the file system itself contains a deleting call, and none truncates, links or changes permissions', () => {
    const forbidden = /\b(unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync|truncate|truncateSync|ftruncate|copyFile|copyFileSync|cp|cpSync|symlink|symlinkSync|link|linkSync|chmod|chown|utimes|writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|trashItem|emptyDir|removeSync|remove)\s*\(/;
    expect(strip(readFileSync(join(__dirname, 'mirror-fs.ts'), 'utf8')).match(/\bfs\.(unlink|rmdir|rm)\(/g)).toEqual(['fs.unlink(', 'fs.rmdir(']);
    // the engine reaches the two verbs only in `removeInner`, the one path for a permanently removed item
    const engine = strip(readFileSync(join(__dirname, 'mirror-engine.ts'), 'utf8'));
    const outside = engine.slice(0, engine.indexOf('async function removeInner')) + engine.slice(engine.indexOf('async removeCopies(grant'));
    expect(outside).not.toMatch(/fs\.remove(File|EmptyDir)/);
    for (const name of ['mirror-engine.ts', 'mirror-service.ts', 'mirror-paths.ts', 'mirror-validation.ts', 'mirror-ports.ts', 'agent-mirror-port.ts', 'mirror-bridge.ts', 'mirror-guard.ts', 'mirror-incoming.ts', 'mirror-incoming-service.ts', 'mirror-watcher.ts']) {
      expect(strip(readFileSync(join(__dirname, name), 'utf8')), name).not.toMatch(forbidden);
    }
  });

  it('the engine, service, paths, validation and ports import neither Electron nor node:fs', () => {
    for (const name of ['mirror-engine.ts', 'mirror-service.ts', 'mirror-paths.ts', 'mirror-validation.ts', 'mirror-ports.ts', 'mirror-guard.ts', 'mirror-incoming.ts', 'mirror-incoming-service.ts']) {
      const source = strip(readFileSync(join(__dirname, name), 'utf8'));
      expect(source, name).not.toMatch(/from 'electron'/);
      expect(source, name).not.toMatch(/from 'node:fs/);
    }
  });

  it('only the bridge reaches the Recycle Bin wrapper, and only through the trash port', () => {
    expect(strip(readFileSync(join(__dirname, 'mirror-bridge.ts'), 'utf8'))).toContain('trashToRecycleBin');
    for (const name of ['mirror-engine.ts', 'mirror-service.ts', 'mirror-fs.ts', 'mirror-incoming.ts', 'mirror-incoming-service.ts']) expect(strip(readFileSync(join(__dirname, name), 'utf8')), name).not.toMatch(/trashToRecycleBin|shell\./);
  });
});

describe('node mirror fs', () => {
  const fs = createNodeMirrorFs();

  it('lstat reports kinds and null for a missing path', async () => {
    const dir = join(base, 'k'); mkdirSync(dir);
    writeFileSync(join(dir, 'a.md'), 'hello');
    expect(await fs.lstat(join(dir, 'a.md'))).toMatchObject({ kind: 'file', size: 5 });
    expect(await fs.lstat(dir)).toMatchObject({ kind: 'dir' });
    expect(await fs.lstat(join(dir, 'nope'))).toBeNull();
    expect(await fs.lstat(join(dir, 'a.md', 'child'))).toBeNull();
  });

  it('writeNew creates and then refuses to replace; the file keeps its content', async () => {
    const path = join(base, 'new.md');
    await fs.writeNew(path, Buffer.from('first'));
    await expect(fs.writeNew(path, Buffer.from('second'))).rejects.toMatchObject({ code: 'exists' });
    expect(readFileSync(path, 'utf8')).toBe('first');
  });

  it('writeTemp overwrites its own file and appends when asked', async () => {
    const path = join(base, 't.tmp');
    await fs.writeTemp(path, Buffer.from('aa'));
    await fs.writeTemp(path, Buffer.from('bb'), { append: true });
    expect(readFileSync(path, 'utf8')).toBe('aabb');
    await fs.writeTemp(path, Buffer.from('c'));
    expect(readFileSync(path, 'utf8')).toBe('c');
  });

  it('hashFile streams the sha-256 and reports a missing file', async () => {
    const path = join(base, 'h.bin');
    writeFileSync(path, Buffer.alloc(3_000_000, 3));
    expect(await fs.hashFile(path)).toEqual({ sha256: createHash('sha256').update(Buffer.alloc(3_000_000, 3)).digest('hex'), size: 3_000_000 });
    await expect(fs.hashFile(join(base, 'gone'))).rejects.toMatchObject({ code: 'missing' });
  });

  it('mkdirp creates parents and is idempotent; rename moves', async () => {
    const dir = join(base, 'x', 'y', 'z');
    await fs.mkdirp(dir); await fs.mkdirp(dir);
    writeFileSync(join(dir, 'a'), '1');
    await fs.rename(join(dir, 'a'), join(dir, 'b'));
    expect(existsSync(join(dir, 'a'))).toBe(false);
    expect(readFileSync(join(dir, 'b'), 'utf8')).toBe('1');
    await expect(fs.rename(join(dir, 'a'), join(dir, 'c'))).rejects.toBeInstanceOf(MirrorFsError);
  });
});

describe('the engine over the real file system: traversal and junctions', () => {
  function realEngine(root: string) {
    const journal = createMemJournal();
    const mem = createMemMirrorFs();
    const trash = createMemTrash(mem);
    const att = createMemAttachments();
    const engine = createMirrorEngine({ fs: createNodeMirrorFs(), journal: journal.port, trash: trash.port, attachments: att.source, sha256Hex: (b) => createHash('sha256').update(b).digest('hex'), now: () => Date.parse('2026-12-09T10:00:00Z'), deviceLabel: 'PC' });
    return { engine, grant: testGrant({ root }), journal };
  }
  const tree = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: false }).map(String).sort();

  it('writes a note into a real folder, atomically, with the temp file left under .savesphere/tmp', async () => {
    const root = join(base, 'vault1'); mkdirSync(root);
    const { engine, grant } = realEngine(root);
    expect(await engine.push(grant, payload())).toEqual({ outcome: 'written' });
    const files = tree(root).filter((f) => f.endsWith('.md') && !f.startsWith('.savesphere'));
    expect(files).toHaveLength(1);
    expect(readFileSync(join(root, files[0]!), 'utf8')).toContain('Hello world');
  });

  it('refuses to write through a directory junction or symlink that leads outside the folder', async (ctx) => {
    const root = join(base, 'vault2'); mkdirSync(root);
    const outside = join(base, 'outside'); mkdirSync(outside);
    try { symlinkSync(outside, join(root, 'Work'), process.platform === 'win32' ? 'junction' : 'dir'); } catch { ctx.skip(); return; }
    const { engine, grant } = realEngine(root);
    expect(await engine.push(grant, payload())).toEqual({ outcome: 'refused', reason: 'link-in-path' });
    expect(readdirSync(outside)).toEqual([]);
  });

  it('refuses when the .savesphere state directory is a junction to elsewhere', async (ctx) => {
    const root = join(base, 'vault3'); mkdirSync(root);
    const outside = join(base, 'outside3'); mkdirSync(outside);
    try { symlinkSync(outside, join(root, '.savesphere'), process.platform === 'win32' ? 'junction' : 'dir'); } catch { ctx.skip(); return; }
    const { engine, grant } = realEngine(root);
    const result = await engine.push(grant, payload());
    expect(result.outcome).toBe('refused');
    expect(readdirSync(outside)).toEqual([]);
  });

  it('refuses when the granted root itself is a link', async (ctx) => {
    const target = join(base, 'real4'); mkdirSync(target);
    const link = join(base, 'link4');
    try { symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch { ctx.skip(); return; }
    const { engine, grant } = realEngine(link);
    expect(await engine.push(grant, payload())).toEqual({ outcome: 'refused', reason: 'link-in-path' });
    expect(readdirSync(target)).toEqual([]);
  });

  it('never leaves the folder for a hostile notebook name or title', async () => {
    const root = join(base, 'vault5'); mkdirSync(root);
    const { engine, grant } = realEngine(root);
    await engine.push(grant, payload({ collectionIds: ['nb-aaaaaaaa'], notebooks: [{ id: 'nb-aaaaaaaa', name: '..\\..\\..\\Windows', parentId: null }], title: '../../escape' }));
    expect(existsSync(join(base, 'escape.md'))).toBe(false);
    expect(readdirSync(base).filter((n) => /escape|Windows/.test(n))).toEqual([]);
  });

  it('a file edited outside is left exactly as it is, byte for byte', async () => {
    const root = join(base, 'vault6'); mkdirSync(root);
    const { engine, grant } = realEngine(root);
    await engine.push(grant, payload());
    const rel = tree(root).find((f) => f.endsWith('.md') && !f.startsWith('.savesphere'))!;
    writeFileSync(join(root, rel), 'my edit');
    expect(await engine.push(grant, payload({ body: 'app change\n', updated: '2026-12-10T10:00:00.000Z' }))).toEqual({ outcome: 'needs-attention', reason: 'edited-outside' });
    expect(readFileSync(join(root, rel), 'utf8')).toBe('my edit');
  });
});
