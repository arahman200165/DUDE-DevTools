import { InjectionToken, inject } from '@angular/core';
import { loadHubClient } from '../../../core/hub/hub-client-loader';
import { PlatformService } from '../../../core/platform/platform.service';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';
import { browserTimeZone } from '../tasks/tasks-model';
import type { TemplateApplyResult } from '../types/template-apply';
import { createHubWebJournal, createUnavailableJournal } from './journal.adapter';
import type { SaveSphereJournalPort } from './journal.port';

/** The journal port of the current host: only Hub web is real (a desktop renderer holds no Hub credential). */
export const SAVESPHERE_JOURNAL_PORT = new InjectionToken<SaveSphereJournalPort>('DUDE-DevTools SaveSphere journal', {
  providedIn: 'root',
  factory: () => {
    const platform = inject(PlatformService);
    return platform.hostKind === 'hub-web' ? createHubWebJournal({ loadApiClient: loadHubClient }) : createUnavailableJournal();
  },
});

/** The clock, the time zone and the connectivity the journal reads (replaced in specs): "today" is the date in the browser's zone, where the owner's clock is. */
export interface JournalEnvironment {
  now(): Date;
  readonly timeZone: string;
  online(): boolean;
}

export const JOURNAL_ENVIRONMENT = new InjectionToken<JournalEnvironment>('DUDE-DevTools SaveSphere journal clock', {
  providedIn: 'root',
  factory: () => ({ now: () => new Date(), timeZone: browserTimeZone(), online: () => typeof navigator === 'undefined' || navigator.onLine !== false }),
});

/**
 * Writes the filled template into the body of a journal entry through the document session, only when the synced body is still empty (the lazy `template-apply` module of Milestone 1009 with `onlyIfEmpty`: the
 * emptiness is checked right before the write). The default loads Yjs and the Markdown reader on first use; specs replace it.
 */
export interface JournalTemplateApplier {
  apply(itemId: string, markdown: string): Promise<TemplateApplyResult>;
}

export const JOURNAL_TEMPLATE_APPLIER = new InjectionToken<JournalTemplateApplier>('DUDE-DevTools SaveSphere journal template writer', {
  providedIn: 'root',
  factory: () => {
    const transport = inject(SAVESPHERE_DOC_TRANSPORT);
    return { apply: async (itemId, markdown) => (await import('../types/template-apply')).applyBodyTemplate(itemId, markdown, transport, { onlyIfEmpty: true }) };
  },
});
