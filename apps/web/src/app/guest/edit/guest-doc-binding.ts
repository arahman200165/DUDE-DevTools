import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import type * as Y from 'yjs';
import { HubApiError } from '@dude-devtools/api-client/errors';
import { SaveSphereDocSession, type SaveSphereRemoteHold } from '../../core/savesphere/doc-session';
import { GuestApi } from '../guest-api';
import { GuestSession } from '../guest-session.service';
import { GUEST_DOC_SOCKET, createGuestDocTransport, type GuestDocEnd } from './guest-doc-link';

export interface GuestDocProblem {
  readonly message: string;
  readonly action?: 'retry' | 'reload';
}

const refusal = (noun: string, reason: string | null): string => {
  switch (reason) {
    case 'too-large':
      return `It would make the ${noun} larger than the Hub accepts.`;
    case 'quota':
      return 'You have written as much as this Hub allows a guest for now.';
    case 'reference':
      return 'It refers to something that is not shared with you.';
    case 'link-title':
      return 'A link in it carried the title of another item.';
    case 'read-only':
      return `You may only view this ${noun}.`;
    default:
      return 'The Hub did not accept it.';
  }
};

export interface GuestDocOptions {
  /** What the guest is editing, as its sentences call it. */
  readonly noun: string;
  /** Takes the editor and its copy of the document off the screen (the link stopped for good). Must call `close()`. */
  torndown(): void;
  /** What the guest may do here ended or changed. */
  accessChanged(): void;
}

/**
 * One guest document's session, connection state and unsent edits (32-SS6, Milestone 1071, PD-274), shared by the note, canvas and PDF annotation editors. Build it in a component's field initializer.
 * Changes the Hub has not confirmed are held in this tab's memory alone; a refusal or ended access drops them with the editor.
 */
export class GuestDocBinding {
  private readonly openSocket = inject(GUEST_DOC_SOCKET);
  private readonly api = inject(GuestApi);
  private readonly guests = inject(GuestSession);

  readonly docSession = signal<SaveSphereDocSession | null>(null);
  readonly end = signal<GuestDocEnd | null>(null);
  readonly writable = computed(() => this.docSession()?.writable() ?? false);

  readonly state = computed(() => {
    const session = this.docSession();
    if (session === null) return '';
    const unsaved = session.outstanding() > 0;
    switch (session.connection()) {
      case 'connecting':
        return 'Connecting…';
      case 'syncing':
        return 'Opening…';
      case 'reconnecting':
        return unsaved
          ? 'Offline. Read only. Unsaved changes are held in this tab and sent when the connection returns.'
          : 'Reconnecting. Read only until the connection is back.';
      case 'live':
        return session.saveStatus().state === 'failed' ? 'Not saved' : unsaved ? 'Saving…' : 'Saved';
      default:
        return '';
    }
  });

  readonly problem = computed<GuestDocProblem | null>(() => {
    const noun = this.options.noun;
    const end = this.end();
    if (end !== null) {
      if (end.kind === 'refused') return { message: `Your last change was not saved. ${refusal(noun, end.reason)} Reload to carry on from what the Hub has.`, action: 'reload' };
      if (end.kind === 'read-only') return { message: `You can view this ${noun} but not change it.`, action: 'reload' };
      if (end.kind === 'unavailable') return { message: 'Editing is not available right now.', action: 'reload' };
      return null;
    }
    const session = this.docSession();
    const issue = session?.issue();
    if (session === null || !issue || session.connection() === 'reconnecting' || session.connection() === 'connecting') return null;
    if (session.blocked()) return { message: `Your last change was not saved. It is larger than the Hub accepts. Reload to carry on.`, action: 'reload' };
    if (issue.error.reason === 'not-found' || issue.error.reason === 'unsupported-type') return { message: `This ${noun} is not shared with you, or is no longer shared.` };
    return { message: `The Hub cannot open this ${noun} right now.`, action: 'retry' };
  });

  constructor(private readonly options: GuestDocOptions) {}

  open(input: { readonly itemId: string; readonly docId?: string; readonly doc: Y.Doc; readonly remoteHold?: SaveSphereRemoteHold }): SaveSphereDocSession {
    const transport = createGuestDocTransport(this.openSocket, { ended: (end) => this.ended(end), dropped: () => this.checkSession() });
    const session = new SaveSphereDocSession({ ...input, transport });
    this.docSession.set(session);
    return session;
  }

  close(): void {
    this.docSession()?.destroy();
    this.docSession.set(null);
  }

  /** Changes the Hub has not confirmed: the browser warns before they are lost. */
  warnUnload(event: Event): void {
    if ((this.docSession()?.outstanding() ?? 0) > 0) event.preventDefault();
  }

  private ended(end: GuestDocEnd): void {
    // Nothing of the document stays editable: what was refused or no longer shared goes with it.
    this.options.torndown();
    this.end.set(end);
    if (end.kind !== 'ended') return;
    if (end.ending === 'access-ended' || end.ending === 'access-changed') this.options.accessChanged();
    else this.checkSession();
  }

  /** Only an ended session or switched-off sharing changes the page: being offline must not drop what is held here. */
  private checkSession(): void {
    this.api.session().catch((error: unknown) => {
      if (error instanceof HubApiError && (error.status === 401 || error.status === 403)) this.guests.failed(error);
    });
  }
}

/** The save state and, when something stopped the editor, what happened and the way on. */
@Component({
  selector: 'guest-doc-status',
  template: `
    <p role="status" class="text-xs text-text-muted" [attr.data-testid]="testId()">{{ binding().state() }}</p>
    @if (binding().problem(); as current) {
      <div role="alert" class="mt-2 rounded-sm border border-border bg-panel p-3 text-sm">
        <p class="text-error">{{ current.message }}</p>
        @if (current.action; as action) {
          <button type="button" class="mt-2 dude-chip dude-chip-off" (click)="action === 'retry' ? binding().docSession()?.retry() : reload.emit()">{{ action === 'retry' ? 'Try again' : reloadLabel() }}</button>
        }
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestDocStatus {
  readonly binding = input.required<GuestDocBinding>();
  readonly reloadLabel = input.required<string>();
  readonly testId = input('guest-doc-state');
  readonly reload = output<void>();
}
