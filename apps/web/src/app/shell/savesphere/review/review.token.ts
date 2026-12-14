import { InjectionToken, inject } from '@angular/core';
import { downloadFile } from '../../../shared/utils/download-file';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { createHubWebReview, createUnavailableReview } from './review.adapter';
import type { SaveSphereReviewPort } from './review.port';

/** The flashcard port of the current host: only Hub web is real (a desktop renderer holds no Hub credential; offline review is Milestone 1021). */
export const SAVESPHERE_REVIEW_PORT = new InjectionToken<SaveSphereReviewPort>('DUDE-DevTools SaveSphere flashcards', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    return platform.hostKind === 'hub-web' ? createHubWebReview({ loadApiClient: loadHubClient }) : createUnavailableReview();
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
