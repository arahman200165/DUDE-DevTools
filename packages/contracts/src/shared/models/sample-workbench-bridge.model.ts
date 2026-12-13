import type { AgentAppliedChange } from '../../device-store/agent-protocol.js';
import type { PlatformBridge } from './platform-bridge.model.js';

/** The temporary Device Agent's workbench operations, available only to its desktop sample window. */
export interface DesktopSampleWorkbenchBridge extends Pick<PlatformBridge['store'],
  'hydrate' | 'commitKv' | 'commitKvNoWait' | 'onFlushRequest' | 'commitEntity' | 'importEntities'> {
  /** Publish staged records before exposing the workbench. */
  publish(): Promise<void>;
  onApplied(listener: (changes: readonly AgentAppliedChange[]) => void): () => void;
}
