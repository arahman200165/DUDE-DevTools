import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { runInternalWorkerIfRequested } from '../../../workers/worker-mode.js';
import type { WorkerJobImplementation } from '../../../workers/job-worker-host.js';
import { APKG_WORKER_KIND, apkgImportWorker } from './apkg-worker.js';

/**
 * The esbuild entry of the Anki hostile corpus spec (spec support only, never imported by `main.ts`): the real worker protocol and the real `srs.apkg-import` implementation, with every `fs` and `fs/promises` WRITE call
 * traced (the wrappers are installed before the first job runs) and the answer extended with the trace, so the parent can prove "0 writes outside staging". Native SQLite I/O is not visible to a trace: the parent also diffs the
 * sandbox tree around each run.
 */
const writes: Array<[string, string]> = [];
const record = (op: string, ...paths: unknown[]): void => {
  for (const p of paths) if (typeof p === 'string' || p instanceof URL || Buffer.isBuffer(p)) writes.push([op, path.resolve(String(p))]);
};
const wrap = (module: object, name: string, indexes: number[] = [0]): void => {
  const holder = module as Record<string, (...args: unknown[]) => unknown>;
  const original = holder[name];
  if (typeof original !== 'function') return;
  holder[name] = function (this: unknown, ...args: unknown[]): unknown { record(name, ...indexes.map((i) => args[i])); return original.apply(this, args); };
};
for (const name of ['writeFileSync', 'appendFileSync', 'createWriteStream', 'mkdirSync', 'rmSync', 'unlinkSync', 'rmdirSync', 'truncateSync', 'mkdtempSync']) wrap(fs, name);
for (const name of ['renameSync', 'copyFileSync', 'symlinkSync', 'linkSync']) wrap(fs, name, [0, 1]);
for (const name of ['writeFile', 'appendFile', 'mkdir', 'rm', 'unlink', 'rmdir', 'truncate']) wrap(fsp, name);
for (const name of ['rename', 'copyFile', 'symlink', 'link']) wrap(fsp, name, [0, 1]);
const openSync = fs.openSync.bind(fs);
(fs as unknown as Record<string, unknown>)['openSync'] = (p: fs.PathLike, flags: fs.OpenMode = 'r', ...rest: unknown[]): number => {
  if (typeof flags === 'string' ? /[wa+]/.test(flags) : (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0) record(`open-write:${String(flags)}`, p);
  return (openSync as (...a: unknown[]) => number)(p, flags, ...rest);
};

const traced: WorkerJobImplementation = async (context) => {
  const result = await apkgImportWorker(context);
  const outputDir = path.resolve(String((context.payload as { outputDir?: unknown }).outputDir ?? ''));
  const inside = (p: string): boolean => p === outputDir || p.startsWith(outputDir + path.sep);
  const usage = process.resourceUsage();
  return {
    ...result,
    data: {
      ...result.data,
      trace: { writeCalls: writes.length, outside: writes.filter(([, p]) => !inside(p)).map(([op, p]) => `${op} ${p}`).slice(0, 20) },
      protoPolluted: Object.keys(Object.prototype).length !== 0 || ({} as Record<string, unknown>)['polluted'] !== undefined || (Array.prototype as unknown as Record<string, unknown>)['polluted'] !== undefined,
      maxRssMB: Math.round(usage.maxRSS / 1024),
    },
  };
};

void runInternalWorkerIfRequested(process.argv.slice(2), { jobHandlers: { [APKG_WORKER_KIND]: traced } }).then((code) => process.exit(code ?? 2));
