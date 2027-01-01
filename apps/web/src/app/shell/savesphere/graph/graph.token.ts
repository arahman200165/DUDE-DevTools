import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { PlatformService } from '../../../core/platform/platform.service';
import { createDesktopReplicaGraph, createHubWebGraph, createUnavailableGraph } from './graph.adapter';
import type { SaveSphereGraphPort } from './graph.port';
import { GraphLayoutCache } from './layout/graph-layout-cache';
import { createDefaultTransport, type LayoutTransportFactory } from './layout/graph-layout-client';

/** The graph port of the current host: Hub web asks the Hub, a desktop asks its replica (Milestone 1103). */
export const SAVESPHERE_GRAPH_PORT = new InjectionToken<SaveSphereGraphPort>('DUDE-DevTools SaveSphere graph', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    if (platform.hostKind === 'hub-web') return createHubWebGraph({ loadApiClient: loadHubClient });
    const bridge = inject(PLATFORM_BRIDGE);
    return bridge.get()?.savesphere?.graphGlobal === undefined ? createUnavailableGraph() : createDesktopReplicaGraph(() => bridge.get()?.savesphere);
  },
});

/** What the graph view reads from the browser (replaced in specs): the layout transport (a Worker, or the main-thread fallback) and reduced motion. */
export interface GraphEnvironment {
  createTransport: LayoutTransportFactory;
  prefersReducedMotion(): boolean;
  devicePixelRatio(): number;
}

export const GRAPH_ENVIRONMENT = new InjectionToken<GraphEnvironment>('DUDE-DevTools SaveSphere graph environment', {
  providedIn: 'root',
  factory: () => ({
    createTransport: createDefaultTransport,
    prefersReducedMotion: () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
    devicePixelRatio: () => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1),
  }),
});

/** The settled layouts of this session, by `layoutCacheKey` (memory only; a stable graph is not laid out again on every open). */
export const GRAPH_LAYOUT_CACHE = new InjectionToken<GraphLayoutCache>('DUDE-DevTools SaveSphere graph layout cache', {
  providedIn: 'root',
  factory: () => new GraphLayoutCache(),
});
