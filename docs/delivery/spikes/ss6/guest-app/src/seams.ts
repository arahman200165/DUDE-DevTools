// The minimum DI seams that let the OWNER components render for a guest, with no component edited. Every owner class used as a DI token is still
// bundled (the import is what costs); the report lists what a real refactor would cut.
import { signal, type Provider } from '@angular/core';
import { SAVESPHERE } from '../../../../../../apps/web/src/app/core/savesphere/savesphere.token';
import type { SaveSpherePort } from '../../../../../../apps/web/src/app/core/savesphere/savesphere.port';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../../../../apps/web/src/app/core/savesphere/savesphere-doc.token';
import { SAVESPHERE_INK_RECOGNIZER } from '../../../../../../apps/web/src/app/core/savesphere/savesphere-ink-recognizer.token';
import { SaveSphereStore } from '../../../../../../apps/web/src/app/core/savesphere/savesphere.store';
import { SaveSphereCaptureStore } from '../../../../../../apps/web/src/app/core/savesphere/savesphere-capture.store';
import { SaveSphereNavigator } from '../../../../../../apps/web/src/app/core/savesphere/savesphere-navigator';
import { SaveSphereImages } from '../../../../../../apps/web/src/app/core/savesphere/savesphere-images.service';
import { SaveSphereCanvasCards } from '../../../../../../apps/web/src/app/core/savesphere/canvas/savesphere-canvas-cards.service';
import { createSnapshotTransport } from './snapshot-transport';
import { CANVAS_STATE, NOTE_STATE } from './seed.generated';

export const fromBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Stands for the guest read model: only what the renderers call. Everything else is absent, so `port.replica`, `ensureAnnotationLayer`... are undefined. */
const guestPort = {
  available: true,
  capabilities: {},
  blobUrl: (sha: string) => `/api/v1/guest/blobs/${sha}`,
  listAttachments: async () => ({ attachments: [] }),
  getItem: async () => Promise.reject(new Error('Private item')),
} as unknown as SaveSpherePort;

export const guestProviders: Provider[] = [
  // providedIn:'root' services that inject SAVESPHERE must be re-provided here, or they resolve the OWNER port from the root injector.
  SaveSphereImages,
  SaveSphereCanvasCards,
  { provide: SAVESPHERE, useValue: guestPort },
  { provide: SAVESPHERE_DOC_TRANSPORT, useValue: createSnapshotTransport(async (_item, doc) => fromBase64(doc?.startsWith('canvas:') ? CANVAS_STATE : NOTE_STATE)) },
  { provide: SAVESPHERE_INK_RECOGNIZER, useValue: null },
  { provide: SaveSphereStore, useValue: { canUploadFiles: false, findItems: async () => [], createNote: async () => null, adoptAttachment: () => undefined } },
  { provide: SaveSphereCaptureStore, useValue: { available: signal(false) } },
  { provide: SaveSphereNavigator, useValue: { openItem: async () => undefined } },
];
