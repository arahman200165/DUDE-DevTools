/**
 * `FLAG_SECURE` for the Android vault screens (32-SS5, Milestone 1042, PD-261). The native module `dude-devtools-secure-screen` counts owners (one id per open secure screen) and keeps the flag on the
 * Activity window while any is registered, so the screen is out of screenshots, screen recording and the recents thumbnail. Only an owner id and a boolean cross the bridge.
 *
 * FAIL CLOSED (a recorded decision): a vault screen renders none of its content until the module has confirmed, by reading the flag back from the window, that it is set. No module (a build without
 * it, a test run), a refusal, a thrown error or a missing window is `failed`, and the screen then shows a warning instead of the vault. A vault screen therefore never shows content on a window that
 * can be captured.
 */
export interface SecureScreenPort {
  /** True only when the window carries the flag after the call. */
  acquire(owner: string): Promise<boolean>;
  release(owner: string): Promise<boolean>;
  reapply(): Promise<boolean>;
}

export type SecureScreenStatus = 'securing' | 'secure' | 'failed';

/**
 * How long the flag stays after a screen leaves, so the screen's own exit animation is not captured on an unprotected window. A screen that comes back within it simply keeps the flag (the owner id is the
 * same). The native count makes a second screen's acquire and this release independent.
 */
export const SECURE_RELEASE_GRACE_MS = 400;

export interface SecureScreenSession {
  /** The screen is focused: ask for the flag (idempotent) and report the outcome. */
  start(): void;
  /** The screen left (blur or unmount): release the flag after the grace. */
  stop(): void;
  /** The app is active again: confirm the flag is still on the window (an activity recreation drops it). */
  refresh(): void;
  status(): SecureScreenStatus;
}

export interface SecureScreenTimers { readonly set: (fn: () => void, ms: number) => unknown; readonly clear: (handle: unknown) => void }
const REAL_TIMERS: SecureScreenTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (handle) => { clearTimeout(handle as ReturnType<typeof setTimeout>); } };

/**
 * One secure screen's claim on the flag. The status is `securing` until the native module answers, `secure` after a true answer, `failed` after anything else. A result that arrives after `stop()` is ignored
 * (the release is queued behind the acquire natively, so the last word is the release).
 */
export function createSecureScreenSession(port: SecureScreenPort | null, owner: string, onChange: (status: SecureScreenStatus) => void, timers: SecureScreenTimers = REAL_TIMERS): SecureScreenSession {
  let current: SecureScreenStatus = 'securing';
  let active = false;
  let generation = 0;
  let pendingRelease: unknown = null;
  const set = (next: SecureScreenStatus): void => { if (next !== current) { current = next; onChange(next); } };
  const ask = (call: () => Promise<boolean>): void => {
    const mine = ++generation;
    let result: Promise<boolean>;
    try { result = call(); } catch { set('failed'); return; }
    result.then((ok) => { if (mine === generation && active) set(ok === true ? 'secure' : 'failed'); }, () => { if (mine === generation && active) set('failed'); });
  };
  return {
    start() {
      if (pendingRelease !== null) { timers.clear(pendingRelease); pendingRelease = null; }
      active = true;
      if (port === null) { set('failed'); return; }
      set('securing');
      ask(() => port.acquire(owner));
    },
    stop() {
      if (!active) return;
      active = false;
      generation++;
      if (port === null) return;
      if (pendingRelease !== null) timers.clear(pendingRelease);
      pendingRelease = timers.set(() => {
        pendingRelease = null;
        // A failed release leaves the flag ON, which is the safe direction; there is nothing to show the owner.
        try { void port.release(owner).catch(() => undefined); } catch { /* the module is gone */ }
      }, SECURE_RELEASE_GRACE_MS);
    },
    refresh() {
      if (!active) return;
      if (port === null) { set('failed'); return; }
      // Re-assert OUR claim (it is idempotent) rather than only reading the window: a recreated activity has a new window.
      ask(() => port.acquire(owner));
    },
    status: () => current,
  };
}

/** What a secure screen shows for its status: the vault content only when the flag is confirmed (or is being re-confirmed after the screen had been secure: then it stays mounted but hidden). */
export type SecureGateView = 'content' | 'hidden' | 'securing' | 'warning';
export function secureGateView(status: SecureScreenStatus, wasSecure: boolean): SecureGateView {
  if (status === 'secure') return 'content';
  if (status === 'failed') return 'warning';
  return wasSecure ? 'hidden' : 'securing';
}

export const SECURE_SCREEN_FAILED_TITLE = 'This screen cannot be protected';
export const SECURE_SCREEN_FAILED_TEXT = 'DUDE-DevTools could not stop screenshots and screen recording on this screen, so the vault is not shown. Go back and try again; if it keeps happening, restart the app.';
