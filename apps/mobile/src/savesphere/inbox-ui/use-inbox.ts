import { useMemo } from 'react';
import { useSaveSphere } from '../use-savesphere';
import { createInboxPort, unavailableInboxPort } from './inbox-port';
import type { InboxPort } from './inbox-port';

/** The inbox port of the current SaveSphere runtime (the `unavailable` port when there is none), with the replica `revision` a screen puts in an effect's dependencies to reload after a sync or a local edit, and whether the Hub is connected and how many changes wait and how many the Hub refused (for the offline banner; `outstanding` counts the refused ones, so they are taken out of the waiting count). */
export function useInbox(): { readonly port: InboxPort; readonly revision: number; readonly ready: boolean; readonly connected: boolean; readonly waiting: number; readonly failed: number } {
  const { runtime, revision, snapshot } = useSaveSphere();
  const port = useMemo(() => (runtime === null ? unavailableInboxPort() : createInboxPort(runtime.replica)), [runtime]);
  return { port, revision, ready: runtime !== null, connected: snapshot?.connected ?? false, waiting: Math.max(0, (snapshot?.save.outstanding ?? 0) - (snapshot?.save.failed ?? 0)), failed: snapshot?.save.failed ?? 0 };
}
