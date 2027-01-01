import type { OwnerFailureCode, OwnerOp, OwnerOpParams, OwnerOpResult } from '@dude-devtools/contracts';
import { OWNER_FAILURE_MESSAGES, isOwnerFailureCode } from '@dude-devtools/contracts';
import { SaveSphereError, type SaveSphereErrorKind } from '../../core/savesphere/savesphere.port';
import type { DesktopStructureHost } from './desktop-structure';

/**
 * The Hub side of the desktop structure and views adapters (32-SS6, Milestone 1101, PD-289): the `types.*`, `properties.*` and `views.*` entries of the closed owner bridge, with the owner signed in on this
 * computer's Device Agent. A write is followed by a sync, so this device's copy (which queries and values read) has the change. Holds no data and logs nothing.
 */
export const DESKTOP_STRUCTURE_SIGN_IN = 'Sign in as the Hub owner in Settings > Environment & Hub, then try again.';
/** After an unreachable Hub, reads use this device's copy for this long instead of waiting on the Hub again. */
export const OFFLINE_RETRY_MS = 30_000;
/** How long a change waits for the sync that follows it; a longer sync finishes in the background. */
export const SYNC_WAIT_MS = 5_000;

const KINDS: Partial<Record<OwnerFailureCode, SaveSphereErrorKind>> = {
  'signed-out': 'unauthorized', 'session-expired': 'unauthorized', offline: 'unreachable', untrusted: 'unreachable', 'not-enrolled': 'unavailable', unavailable: 'unavailable',
  'not-found': 'not-found', conflict: 'conflict', 'revision-conflict': 'conflict', 'too-large': 'too-large',
};
/** A read with one of these failures is answered from this device's copy. */
const LOCAL_KINDS: readonly SaveSphereErrorKind[] = ['unauthorized', 'unreachable', 'unavailable'];
const BAD_REQUEST: readonly string[] = ['invalid-query', 'invalid-config', 'invalid-formula', 'invalid-value', 'unknown-property', 'computed-property'];

type Answer<O extends OwnerOp> = Exclude<OwnerOpResult<O>, { refused: string }>;

export function createDesktopOwnerStructure(host: DesktopStructureHost, mapRefusal: (error: unknown) => SaveSphereError) {
  let offlineUntil = 0;

  const failure = (code: string): SaveSphereError => {
    const known: OwnerFailureCode = isOwnerFailureCode(code) ? code : 'failed';
    if (known === 'offline') offlineUntil = Date.now() + OFFLINE_RETRY_MS;
    const message = known === 'signed-out' || known === 'session-expired' ? DESKTOP_STRUCTURE_SIGN_IN : OWNER_FAILURE_MESSAGES[known];
    return new SaveSphereError(KINDS[known] ?? 'rejected', message, known);
  };

  async function call<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<Answer<O>> {
    const bridge = host.owner?.();
    if (bridge === undefined) throw failure('unavailable');
    const answer = await bridge.call(op, params).catch(() => ({ ok: false as const, error: { code: 'unavailable', message: '' } }));
    if (!answer.ok) throw failure(answer.error.code);
    const value = answer.result as object;
    if ('refused' in value) {
      const reason = (value as { refused: string }).refused;
      // The same sentences as Hub web: the refusal is handed to its mapper in the shape of the Hub's own error.
      throw mapRefusal({ name: 'HubApiError', status: BAD_REQUEST.includes(reason) ? 400 : 409, reason });
    }
    return value as Answer<O>;
  }

  async function sync(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, SYNC_WAIT_MS)));
    await Promise.race([Promise.resolve(host.bridge()?.syncNow?.()).then(() => undefined, () => undefined), limit]);
    clearTimeout(timer);
  }

  return {
    call,
    /** The Hub's answer, or this device's copy when the owner is not signed in or the Hub cannot be reached. */
    async read<T>(remote: () => Promise<T>, local: () => Promise<T>): Promise<T> {
      if (host.owner?.() === undefined || Date.now() < offlineUntil) return local();
      try {
        return await remote();
      } catch (error) {
        if (error instanceof SaveSphereError && LOCAL_KINDS.includes(error.kind)) return local();
        throw error;
      }
    },
    /** A preview counts what the Hub holds, so this device's unsent edits go up first. */
    async preview<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<Answer<O>> {
      await sync();
      return call(op, params);
    },
    async write<O extends OwnerOp>(op: O, params: OwnerOpParams<O>): Promise<Answer<O>> {
      const result = await call(op, params);
      await sync();
      return result;
    },
  };
}
