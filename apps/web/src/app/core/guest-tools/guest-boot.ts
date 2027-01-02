import { HUB_GUEST_PATHS } from '@dude-devtools/contracts/hub/guest-paths';
import { setGuestTools } from '../platform/guest-tools-flag';
import { installGuestStorage } from './guest-storage';

const PROBE_TIMEOUT_MS = 5000;

/** Is this browser signed in as a guest? Anything but a session (401, sharing off, no answer) is no. The guest cookie travels by itself. */
export async function probeGuestSession(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetchFn(HUB_GUEST_PATHS.session, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (!response.ok) return false;
    const body = (await response.json()) as { guest?: unknown } | null;
    return typeof body?.guest === 'object' && body.guest !== null;
  } catch {
    return false;
  }
}

/**
 * Pages that never enter guest tools: the Hub's root and its own `/hub/` pages are the owner's way in. A browser holding only a guest
 * cookie (the owner's phone after trying an invite) gets the sign-in page there, not the public landing page.
 */
export function isOwnerEntryPath(pathname: string): boolean {
  return pathname === '/' || pathname.startsWith('/hub/');
}

/**
 * Turns on guest tools mode (32-SS6, Milestone 1066, PD-278) when a guest is signed in. The caller has already found that there is no owner session; an owner session always wins. Storage is
 * renamed before the flag is set and before Angular starts.
 */
export async function enterGuestTools(fetchFn?: typeof fetch, install: () => void = () => installGuestStorage()): Promise<boolean> {
  if (!(await probeGuestSession(fetchFn))) return false;
  install();
  setGuestTools(true);
  return true;
}
