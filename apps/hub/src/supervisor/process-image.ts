import { execFile } from 'node:child_process';
import { readFile, readlink } from 'node:fs/promises';
import path from 'node:path';

/** The executable path of a running process, or null when it is gone or cannot be read. */
export type ProcessImagePath = (pid: number) => Promise<string | null>;

/**
 * Windows has no Node API for another process's image path, so this asks CIM through PowerShell (a fixed script; the pid is an
 * integer we validated, never interpolated text from outside). It runs only when an orphan sweep finds a pid file, never on a
 * hot path. Linux reads `/proc/<pid>/exe`.
 */
export const defaultProcessImagePath: ProcessImagePath = async (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${String(pid)}").ExecutablePath`],
        { windowsHide: true, timeout: 15_000 },
        (error, stdout) => resolve(error ? null : stdout.trim() || null),
      );
    });
  }
  try { return await readlink(`/proc/${String(pid)}/exe`); } catch { return null; }
};

/** When a running process was created (ms since the epoch), or null when it is gone or cannot be read. */
export type ProcessStartedAt = (pid: number) => Promise<number | null>;

/** Windows asks CIM, as above; Linux adds `/proc/<pid>/stat`'s start time (in 1/100 s ticks) to the boot time in `/proc/stat`. */
export const defaultProcessStartedAt: ProcessStartedAt = async (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${String(pid)}").CreationDate.ToUniversalTime().ToString('o')`],
        { windowsHide: true, timeout: 15_000 },
        (error, stdout) => { const at = Date.parse(String(stdout).trim()); resolve(error || Number.isNaN(at) ? null : at); },
      );
    });
  }
  try {
    const stat = await readFile(`/proc/${String(pid)}/stat`, 'utf8');
    // Field 22; the command name (field 2) may hold spaces, so count from the closing bracket.
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
    const boot = Number(/^btime (\d+)$/m.exec(await readFile('/proc/stat', 'utf8'))?.[1]);
    return Number.isFinite(ticks) && Number.isFinite(boot) ? boot * 1000 + ticks * 10 : null;
  } catch { return null; }
};

/** Case-insensitive on Windows, exact elsewhere; both sides are resolved first. */
export function sameImagePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}
