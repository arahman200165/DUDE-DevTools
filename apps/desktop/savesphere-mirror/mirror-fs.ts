import { createReadStream, promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { MirrorFsError } from './mirror-ports';
import type { MirrorDirEntry } from './mirror-ports';
import type { MirrorEntryKind, MirrorFs, MirrorFsErrorCode } from './mirror-ports';

/**
 * The only file-system access of the Markdown mirror (32-SS3, Milestone 919 part B, PD-195): `lstat`, `hashFile`, `mkdirp`, `writeTemp`, `writeNew` and `rename`, plus `removeFile` and `removeEmptyDir` for the
 * copies of a permanently removed item (Milestone 1116). No verb truncates, links or overwrites a file the mirror did not make (`mirror-fs.spec.ts` asserts the verb list and that only this module deletes). `writeNew` opens with the exclusive flag, so
 * it fails with `exists` instead of replacing; `writeTemp` writes the engine's own temp file under `.savesphere/tmp` (a leftover is overwritten by the next write that needs it, never deleted).
 */

export function classifyMirrorError(error: unknown): MirrorFsErrorCode {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EEXIST') return 'exists';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
  if (code === 'EBUSY' || code === 'EAGAIN' || code === 'ETXTBSY') return 'locked';
  if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') return 'denied';
  return 'failed';
}
const fail = (error: unknown): never => { throw error instanceof MirrorFsError ? error : new MirrorFsError(classifyMirrorError(error)); };

function kindOf(info: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): MirrorEntryKind {
  if (info.isSymbolicLink()) return 'link';
  if (info.isDirectory()) return 'dir';
  return info.isFile() ? 'file' : 'other';
}

export function createNodeMirrorFs(): MirrorFs {
  return {
    async lstat(path) {
      try {
        const info = await fs.lstat(path);
        return { kind: kindOf(info), size: info.isDirectory() ? 0 : info.size, mtimeMs: Math.trunc(info.mtimeMs) };
      } catch (error) {
        if (classifyMirrorError(error) === 'missing') return null;
        return fail(error);
      }
    },
    async hashFile(path) {
      try {
        const hash = createHash('sha256');
        let size = 0;
        await new Promise<void>((resolve, reject) => {
          const input = createReadStream(path, { flags: 'r', highWaterMark: 1024 * 1024 });
          input.on('data', (chunk) => { size += (chunk as Buffer).length; hash.update(chunk as Buffer); });
          input.on('error', reject);
          input.on('end', () => resolve());
        });
        return { sha256: hash.digest('hex'), size };
      } catch (error) { return fail(error); }
    },
    async mkdirp(dir) {
      try { await fs.mkdir(dir, { recursive: true }); } catch (error) { fail(error); }
    },
    async writeTemp(path, data, options) {
      let handle: fs.FileHandle | undefined;
      try {
        handle = await fs.open(path, options?.append === true ? 'a' : 'w');
        await handle.write(data);
        await handle.sync();
      } catch (error) { fail(error); } finally { await handle?.close().catch(() => undefined); }
    },
    async writeNew(path, data) {
      let handle: fs.FileHandle | undefined;
      try {
        handle = await fs.open(path, 'wx');
        await handle.write(data);
        await handle.sync();
      } catch (error) { fail(error); } finally { await handle?.close().catch(() => undefined); }
    },
    async rename(from, to) {
      try { await fs.rename(from, to); } catch (error) { fail(error); }
    },
    async removeFile(path) {
      try { await fs.unlink(path); } catch (error) { if (classifyMirrorError(error) !== 'missing') fail(error); }
    },
    async removeEmptyDir(path) {
      try { await fs.rmdir(path); } catch { /* not empty, or not there */ }
    },
    async readdir(dir) {
      try {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        return entries.map((e): MirrorDirEntry => ({ name: e.name, kind: kindOf(e) }));
      } catch (error) { return fail(error); }
    },
    async readFile(path, maxBytes) {
      let handle: fs.FileHandle | undefined;
      try {
        handle = await fs.open(path, 'r');
        const info = await handle.stat();
        if (!info.isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' });
        if (info.size > maxBytes) return null;
        const buffer = Buffer.allocUnsafe(Math.min(info.size, maxBytes) + 1);
        let total = 0;
        for (;;) {
          const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
          if (bytesRead === 0) break;
          total += bytesRead;
          if (total > maxBytes) return null; // grew while it was read: the caller looks again later
          if (total === buffer.length) break;
        }
        return new Uint8Array(buffer.buffer, buffer.byteOffset, total);
      } catch (error) { return fail(error); } finally { await handle?.close().catch(() => undefined); }
    },
  };
}
