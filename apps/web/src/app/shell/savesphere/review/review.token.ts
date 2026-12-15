import { InjectionToken, inject } from '@angular/core';
import { downloadFile } from '../../../shared/utils/download-file';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { DESKTOP_STRUCTURE_HOST } from '../desktop-structure';
import { browserTimeZone } from '../tasks/tasks-model';
import { createDesktopReview } from './desktop-review.adapter';
import { createHubWebReview, createUnavailableReview } from './review.adapter';
import type { SaveSphereReviewPort } from './review.port';

/** The flashcard port of the current host: Hub web (live) and a desktop (its replica, Milestone 1021); anywhere else it is unavailable. */
export const SAVESPHERE_REVIEW_PORT = new InjectionToken<SaveSphereReviewPort>('DUDE-DevTools SaveSphere flashcards', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    if (platform.hostKind === 'hub-web') return createHubWebReview({ loadApiClient: loadHubClient });
    return platform.hostKind === 'desktop' ? createDesktopReview(inject(DESKTOP_STRUCTURE_HOST), browserTimeZone) : createUnavailableReview();
  },
});

/** The clock and the id source a review session reads (replaced in specs): the duration of a rating is measured from when its question was shown, and every rating and undo carries a fresh id. */
export interface ReviewEnvironment {
  /** Epoch milliseconds. */
  now(): number;
  newId(): string;
  /** Hands a finished file to the browser's Save As (Milestone 1019: the deck export). */
  download(bytes: Uint8Array, fileName: string, mediaType: string): void;
}

export const REVIEW_ENVIRONMENT = new InjectionToken<ReviewEnvironment>('DUDE-DevTools SaveSphere review clock', {
  providedIn: 'root',
  factory: () => ({ now: () => Date.now(), newId: () => globalThis.crypto.randomUUID(), download: downloadFile }),
});
