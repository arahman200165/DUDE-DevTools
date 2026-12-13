import { DestroyRef, Injectable, InjectionToken, inject } from '@angular/core';
import type { DesktopMirrorBridge, DesktopMirrorStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { PLATFORM_BRIDGE } from '../../platform/platform-bridge.adapter';
import { MirrorDriver, type MirrorPayloadSource } from './mirror-driver';
import { mergeText3 } from '@dude-devtools/sync';
import { MirrorIncomingRunner, type IncomingDocs } from './mirror-incoming';
import { replicaIncomingDocs } from './mirror-incoming-docs';
import { MirrorPayloadBuilder, replicaDocToBody, replicaDocToCanvas, replicaDocToSidecars } from './mirror-payload-builder';

/** How the driver reads an item (a seam for specs; the default is the replica-backed builder, which loads Yjs and the document package on its first use). */
export const MIRROR_PAYLOAD_SOURCE = new InjectionToken<() => MirrorPayloadSource>('DUDE-DevTools mirror payload source', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PLATFORM_BRIDGE);
    return () => new MirrorPayloadBuilder({ replica: () => platform.get()?.savesphere, docToBody: replicaDocToBody(() => platform.get()?.savesphere), docToSidecars: replicaDocToSidecars(() => platform.get()?.savesphere), docToCanvas: replicaDocToCanvas(() => platform.get()?.savesphere) });
  },
});

/** The document side of the incoming runner (a seam for specs; the default loads Yjs on its first use). */
export const MIRROR_INCOMING_DOCS = new InjectionToken<() => IncomingDocs>('DUDE-DevTools mirror incoming docs', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PLATFORM_BRIDGE);
    return () => replicaIncomingDocs(() => platform.get()?.savesphere);
  },
});

/** How often the runner asks main for waiting changes besides its own ping (a lost ping must never strand a change). */
export const MIRROR_INCOMING_POLL_MS = 60_000;

/**
 * Wires the Markdown mirror's driver to the desktop (32-SS3, Milestone 919 part B; PD-195). LAZY: this file, the driver, the builder and (through the builder) Yjs are only ever reached by the dynamic
 * import in `mirror-driver.lazy.ts`, which runs only where `window.dude.savesphereMirror` exists. While at least one grant exists it keeps a `MirrorDriver` running, feeds it the replica's change feed
 * (`savesphere.onChanged`: the ids of changed items and documents, and a rescan when the feed lost track), runs the initial sync of every grant that has not finished it, and follows the grants as
 * they appear and disappear (`onStatusChanged`). With no grant nothing is subscribed to and nothing is pushed.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereMirrorDriverService {
  private readonly platform = inject(PLATFORM_BRIDGE);
  private readonly makeSource = inject(MIRROR_PAYLOAD_SOURCE);
  private driver: MirrorDriver | null = null;
  private grantIds: readonly string[] = [];
  private started = false;
  private unsubscribeStatus: (() => void) | null = null;
  private unsubscribeChanges: (() => void) | null = null;
  private runner: MirrorIncomingRunner | null = null;
  private unsubscribeIncoming: (() => void) | null = null;
  private incomingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly makeDocs = inject(MIRROR_INCOMING_DOCS);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** The running driver, or null while there is no grant (for specs and diagnostics). */
  get activeDriver(): MirrorDriver | null { return this.driver; }

  /** The running incoming runner, or null while there is no grant (for specs and diagnostics). */
  get activeRunner(): MirrorIncomingRunner | null { return this.runner; }

  /** Subscribes to the grants and reads them once. Idempotent; does nothing where the mirror bridge is absent. */
  async start(): Promise<void> {
    const mirror = this.platform.get()?.savesphereMirror;
    if (this.started || mirror === undefined) return;
    this.started = true;
    this.unsubscribeStatus = mirror.onStatusChanged((status) => this.apply(mirror, status));
    try {
      const result = await mirror.status();
      if (result.ok && this.started) this.apply(mirror, result.result);
    } catch {
      // The main process is not answering: the next status event applies the grants.
    }
  }

  stop(): void {
    this.started = false;
    this.unsubscribeStatus?.();
    this.unsubscribeStatus = null;
    this.stopDriver();
  }

  private apply(mirror: DesktopMirrorBridge, status: DesktopMirrorStatus): void {
    if (!this.started) return;
    this.grantIds = status.grants.map((grant) => grant.grantId);
    if (status.grants.length === 0) { this.stopDriver(); return; }
    const driver = this.driver ?? this.startDriver(mirror);
    if (this.runner === null) this.startRunner(mirror);
    for (const grant of status.grants) {
      if (!grant.initialSync.done) void driver.initialSync(grant.grantId).catch(() => undefined);
    }
  }

  private startDriver(mirror: DesktopMirrorBridge): MirrorDriver {
    const driver = new MirrorDriver({ bridge: { pushItem: (payload) => mirror.pushItem(payload), initialSync: (params) => mirror.initialSync(params) }, source: this.makeSource() });
    driver.start();
    this.driver = driver;
    this.unsubscribeChanges = this.platform.get()?.savesphere?.onChanged((change) => {
      if (change.itemsTruncated) void driver.rescanAll(this.grantIds).catch(() => undefined);
      for (const id of change.items) driver.notifyChanged(id);
      for (const id of change.docs) driver.notifyChanged(id);
    }) ?? null;
    return driver;
  }

  /** The incoming side (Milestone 920): pumps the events main queued, on its ping, at start and on a slow timer. */
  private startRunner(mirror: DesktopMirrorBridge): void {
    const runner = new MirrorIncomingRunner({
      bridge: { takeIncoming: (params) => mirror.takeIncoming(params), resolveIncoming: (result) => mirror.resolveIncoming(result) },
      replica: () => this.platform.get()?.savesphere,
      docs: this.makeDocs(),
      mergeText: mergeText3,
    });
    this.runner = runner;
    this.unsubscribeIncoming = mirror.onIncomingReady(() => { void runner.pump(); });
    this.incomingTimer = setInterval(() => { void runner.pump(); }, MIRROR_INCOMING_POLL_MS);
    void runner.pump();
  }

  private stopRunner(): void {
    this.unsubscribeIncoming?.();
    this.unsubscribeIncoming = null;
    if (this.incomingTimer !== null) clearInterval(this.incomingTimer);
    this.incomingTimer = null;
    this.runner?.stop();
    this.runner = null;
  }

  private stopDriver(): void {
    this.stopRunner();
    this.unsubscribeChanges?.();
    this.unsubscribeChanges = null;
    this.driver?.stop();
    this.driver = null;
  }
}
