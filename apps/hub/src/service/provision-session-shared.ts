import type { Duplex } from 'node:stream';
import type { ResolvedDeps, ServiceDeps } from './common.js';

/** The parameter checks and admin-call helpers the elevated session's operation files share. */
export interface ProvisionSessionDeps extends ServiceDeps {
  /** TEST seam: the stream the session reads requests from and writes answers to (default: the named pipe `\\.\pipe\<pipeName>`). */
  connect?: (pipeName: string) => Promise<Duplex>;
}

export interface ProvisionSessionContext {
  d: ResolvedDeps; dataRoot: string; installDir: string; deps: ProvisionSessionDeps;
  /** The one outstanding confirmation of `maint-stop`. */
  stopConfirmation?: { token: string; at: number };
}

export type Handler = (c: ProvisionSessionContext, params: unknown) => Promise<unknown>;

export class Refusal extends Error {
  constructor(readonly code: string, message: string, readonly detail?: unknown) {
    super(message);
  }
}

/** A backup destination id (`d-` and hex), with no path or shell characters. */
export const DESTINATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const bad = (): Refusal => new Refusal('bad-request', 'The request is not valid.');
export const record = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad();
  return value as Record<string, unknown>;
};
export const exactly = (params: unknown, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> => {
  const input = record(params);
  for (const key of Object.keys(input)) if (!keys.includes(key) && !optional.includes(key)) throw bad();
  for (const key of keys) if (!(key in input)) throw bad();
  return input;
};
export const text = (value: unknown, min: number, max: number): string => {
  if (typeof value !== 'string' || value.length < min || value.length > max) throw bad();
  return value;
};
export const flag = (value: unknown): boolean => {
  if (typeof value !== 'boolean') throw bad();
  return value;
};
export const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

export const CALL_MS = 60_000;
export const call = (c: ProvisionSessionContext, method: string, params: unknown, timeoutMs = CALL_MS): Promise<unknown> => c.d.call(c.dataRoot, method, params, timeoutMs);

/** A read that may fail without failing the session: the status view shows what it could read. */
export async function tolerant(c: ProvisionSessionContext, method: string): Promise<Record<string, unknown> | null> {
  try { return asRecord(await call(c, method, {})); } catch { return null; }
}

/** Deps for the service commands: their output would go to a console nobody sees. */
export const quiet = (c: ProvisionSessionContext): ServiceDeps => ({ ...c.deps, stdout: () => undefined, stderr: () => undefined });
