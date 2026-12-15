import { useMemo } from 'react';
import { useSaveSphere } from '../use-savesphere';
import { createStructurePort, unavailablePort } from './structure-port';
import type { StructurePort } from './structure-port';

/** The structure port of the current SaveSphere runtime (the `unavailable` port when there is none), with the replica `revision` a screen puts in an effect's dependencies to reload after a sync or a local edit. */
export function useStructure(): { readonly port: StructurePort; readonly revision: number; readonly ready: boolean } {
  const { runtime, revision } = useSaveSphere();
  const port = useMemo(() => (runtime === null ? unavailablePort() : createStructurePort(runtime.replica)), [runtime]);
  return { port, revision, ready: runtime !== null };
}
