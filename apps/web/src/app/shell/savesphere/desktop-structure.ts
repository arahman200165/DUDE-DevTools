import { InjectionToken, inject } from '@angular/core';
import type { SaveSphereLocalQueryResult } from '@dude-devtools/contracts';
import type { SaveSphereQueryResult } from '@dude-devtools/contracts/hub';
import type { DesktopHubResult, DesktopOwnerBridge, DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { PLATFORM_BRIDGE } from '../../core/platform/platform-bridge.adapter';
import { SaveSphereError } from '../../core/savesphere/savesphere.port';
import { localToItem, mapReplicaError } from '../../core/savesphere/savesphere-replica-map';
import { SAVESPHERE } from '../../core/savesphere/savesphere.token';
import { QueryRefusedError } from './views/views-errors';

/**
 * What every desktop structure adapter (tasks, reminders, journal, review, properties, types, views; 32-SS5, Milestone 1021) reads of the desktop: the SaveSphere bridge, and whether the replica is available and the
 * preload carries the structure methods. `available` is a getter so a port built once follows the replica being enabled, disabled or still starting. Lives in the lazy `/savesphere` chunk: only the lazy tokens import it.
 */
export interface DesktopStructureHost {
  readonly available: boolean;
  bridge(): DesktopSaveSphereBridge | undefined;
  /** The owner bridge, for defining types, properties and views on the Hub (Milestone 1101); absent on a build without it, where they are read only. */
  owner?(): DesktopOwnerBridge | undefined;
}

export const DESKTOP_STRUCTURE_HOST = new InjectionToken<DesktopStructureHost>('DUDE-DevTools SaveSphere desktop structure host', {
  providedIn: 'root',
  factory: () => {
    const bridge = inject(PLATFORM_BRIDGE);
    const saveSphere = inject(SAVESPHERE);
    return {
      get available(): boolean {
        return saveSphere.available && saveSphere.capabilities.structure === true;
      },
      bridge: () => bridge.get()?.savesphere,
      owner: () => bridge.get()?.owner,
    };
  },
});

export const STRUCTURE_REPLICA_UNAVAILABLE = 'The desktop SaveSphere copy is not available in this build.';

/**
 * Fixed sentences for the closed refusals of the replica's structure methods. Like every sentence in SaveSphere these never contain Agent or user text. A code this map does not know falls back to the shared replica
 * sentences (`mapReplicaError`).
 */
export const REPLICA_REASON_MESSAGES: Readonly<Record<string, { kind: 'conflict' | 'rejected' | 'not-found'; message: string }>> = {
  'invalid-value': { kind: 'rejected', message: 'That value is not valid for the property.' },
  'unknown-property': { kind: 'rejected', message: 'That property no longer exists on this type.' },
  'computed-property': { kind: 'rejected', message: 'A formula or rollup is computed; it has no stored value to write.' },
  'already-finished': { kind: 'rejected', message: 'That item is not a task, or it is already done.' },
  'not-recurring': { kind: 'rejected', message: 'That task does not repeat, so there is no occurrence to skip.' },
  'series-over': { kind: 'rejected', message: 'The last occurrence of this repeating task has passed.' },
  'invalid-time': { kind: 'rejected', message: 'That time is not valid for a reminder.' },
  unchanged: { kind: 'rejected', message: 'Nothing changed.' },
  derived: { kind: 'rejected', message: 'A reminder that comes from a task\'s due date follows the task. Dismiss it instead of changing or deleting it.' },
  'invalid-date': { kind: 'rejected', message: 'That date is not valid.' },
  'nothing-to-undo': { kind: 'conflict', message: 'There is nothing left to undo.' },
  'not-synced': { kind: 'rejected', message: 'This device has not synced with the Hub yet, so it cannot open a journal entry offline. Sync once first, then try again.' },
  'not-found': { kind: 'not-found', message: 'That item, task, reminder or card is not on this device any more.' },
  'hub-only': { kind: 'rejected', message: 'That search mode needs the Hub.' },
  'invalid-query': { kind: 'rejected', message: 'The query was refused.' },
};

/** An Agent error (`{ code }`) or a thrown IPC failure as a `SaveSphereError` with a fixed sentence. */
export function mapStructureReplicaError(error: { readonly code: string; readonly message?: string } | undefined): SaveSphereError {
  const known = error === undefined ? undefined : REPLICA_REASON_MESSAGES[error.code];
  return known === undefined ? mapReplicaError(error) : new SaveSphereError(known.kind, known.message, error?.code);
}

/**
 * Calls one bridge method and returns its result, or throws a `SaveSphereError`. `pick` returns the call, or undefined when the preload does not have the method (an older build): that is `unavailable`, never a
 * `TypeError`. A thrown IPC failure is "no answer".
 */
export async function runOnDesktop<T>(host: DesktopStructureHost, pick: (bridge: DesktopSaveSphereBridge) => Promise<DesktopHubResult<T>> | undefined): Promise<T> {
  const bridge = host.bridge();
  const call = bridge === undefined ? undefined : pick(bridge);
  if (call === undefined) throw new SaveSphereError('unavailable', STRUCTURE_REPLICA_UNAVAILABLE);
  let result: DesktopHubResult<T>;
  try {
    result = await call;
  } catch {
    throw mapStructureReplicaError(undefined);
  }
  if (!result.ok) throw mapStructureReplicaError(result.error);
  return result.result;
}

/** A method this host cannot do (no replica operation exists for it): rejects `unavailable` with the one sentence the screen shows. */
export const needsHub = (message: string): (() => Promise<never>) => () => Promise.reject(new SaveSphereError('unavailable', message, 'needs-hub'));

// ---- Shapes ---------------------------------------------------------------------------------------------------------------------------------------

/** A replica query answer as the Hub's `SaveSphereQueryResult` (the rows carry the Hub item shape). */
export function toHubQueryResult(result: SaveSphereLocalQueryResult): SaveSphereQueryResult {
  return {
    rows: result.rows.map((row) => ({ item: localToItem(row.item), values: row.values, computed: row.computed })),
    groups: result.groups.map((group) => ({ key: group.key, itemIds: [...group.itemIds] })),
    nextCursor: result.nextCursor, plan: result.plan, volatile: result.volatile, truncated: result.truncated, queryHash: result.queryHash, evaluatedAt: result.evaluatedAt,
  };
}

/** A refused query on the replica (`invalid-query`) is the same `QueryRefusedError` the Hub's 400 is, so the builder shows its "refused" state; the closed issues travel only in the Agent's message and are not shown. */
export function mapQueryReplicaError(error: unknown): SaveSphereError {
  if (error instanceof SaveSphereError && error.reason === 'invalid-query') return new QueryRefusedError([]);
  return error instanceof SaveSphereError ? error : mapStructureReplicaError(undefined);
}
