import { Injectable, inject, signal } from '@angular/core';
import { HubApiError } from '@dude-devtools/api-client/errors';
import type { PublicLinkVisit } from '@dude-devtools/contracts/hub/public-link.schema';
import { GUEST_LAUNCH } from '../guest-launch';
import { guestErrorMessage } from '../guest-session.service';
import { PublicApi } from './public-api';

export type PublicState = 'loading' | 'password' | 'open' | 'no-link' | 'unavailable' | 'ended' | 'off' | 'limited' | 'error';

/**
 * The visit of one public link (32-SS6, Milestone 1065, PD-277). The token is held in memory only. A view is counted when a visit starts (`open`), never by a reload: the page's address then names the
 * link by its id (`/s/<linkId>`), and `resume` asks whether this browser's visit cookie still stands.
 */
@Injectable()
export class PublicLink {
  private readonly api = inject(PublicApi);
  private token: string | undefined = inject(GUEST_LAUNCH).linkToken;
  /** The link the held token opened, once known. */
  private tokenLinkId: string | undefined;
  /** Raised by each new question about the visit, so a late answer is dropped. */
  private generation = 0;

  private readonly stateSignal = signal<PublicState>('loading');
  private readonly visitSignal = signal<PublicLinkVisit | null>(null);
  private readonly noticeSignal = signal<string | null>(null);
  private readonly busySignal = signal(false);
  readonly state = this.stateSignal.asReadonly();
  readonly visit = this.visitSignal.asReadonly();
  /** The Hub's sentence about the last refusal, announced by the page. */
  readonly notice = this.noticeSignal.asReadonly();
  readonly busy = this.busySignal.asReadonly();

  /** Whether the held token can start a visit of the link this address names. */
  canOpen(linkId: string | undefined): boolean {
    return this.token !== undefined && (linkId === undefined || this.tokenLinkId === undefined || this.tokenLinkId === linkId);
  }

  /** Another link's token arrived in this tab. */
  offer(token: string): void {
    this.generation++;
    this.token = token;
    this.tokenLinkId = undefined;
    this.visitSignal.set(null);
    this.busySignal.set(false);
    this.enter('loading');
  }

  /** Starts a visit with the held token. The link's id once it is open, else null. */
  async open(password?: string): Promise<string | null> {
    const token = this.token;
    if (token === undefined) {
      this.enter('no-link');
      return null;
    }
    const generation = ++this.generation;
    this.busySignal.set(true);
    this.noticeSignal.set(null);
    if (password === undefined) this.stateSignal.set('loading');
    try {
      const answer = await this.api.open(token, password);
      if (generation !== this.generation) return null;
      if (answer.status === 'password-required') {
        this.stateSignal.set('password');
        return null;
      }
      this.tokenLinkId = answer.visit.linkId;
      this.visitSignal.set(answer.visit);
      this.stateSignal.set('open');
      return answer.visit.linkId;
    } catch (error) {
      if (generation !== this.generation) return null;
      // With a password, a 403 is a wrong one (or sharing turned off meanwhile): the Hub's sentence says which, beside the field.
      if (password !== undefined && error instanceof HubApiError && error.status === 403) {
        this.noticeSignal.set(error.message);
        this.stateSignal.set('password');
      } else this.refused(error);
      return null;
    } finally {
      if (generation === this.generation) this.busySignal.set(false);
    }
  }

  /** The page of a link already opened (a reload, or the step after `open`). Counts nothing. */
  async resume(linkId: string): Promise<void> {
    if (this.stateSignal() === 'open' && this.visitSignal()?.linkId === linkId) return;
    const generation = ++this.generation;
    this.visitSignal.set(null);
    this.enter('loading');
    try {
      const visit = await this.api.visit(linkId);
      if (generation !== this.generation) return;
      this.visitSignal.set(visit);
      this.stateSignal.set('open');
    } catch (error) {
      if (generation === this.generation) this.refused(error);
    }
  }

  /** A page's call failed. The sentence to show in the page, or null when the failure ended the visit. */
  failed(error: unknown): string | null {
    if (error instanceof HubApiError) {
      if (error.status === 401 || error.status === 403) {
        this.generation++;
        this.refused(error);
        return null;
      }
      if (error.status === 404) return 'This is not part of the link, or is no longer shared.';
    }
    return guestErrorMessage(error);
  }

  /** What a refused question about the link or its visit means for the whole page. */
  private refused(error: unknown): void {
    const status = error instanceof HubApiError ? error.status : 0;
    if (status === 401) this.enter('ended');
    else if (status === 404) this.enter('unavailable');
    else if (status === 403) this.enter('off', (error as HubApiError).message);
    else if (status === 423 || status === 429) this.enter('limited');
    else this.enter('error', guestErrorMessage(error));
  }

  private enter(state: PublicState, notice: string | null = null): void {
    this.noticeSignal.set(notice);
    this.stateSignal.set(state);
  }
}
