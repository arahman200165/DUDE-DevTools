import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereResurfaceResponse, SaveSphereResurfaceSettings } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { TASKS_ENVIRONMENT } from '../tasks/tasks.token';
import { mapTasksError } from '../tasks/tasks-errors';
import {
  RESURFACE_ACTION_NOTICE, RESURFACE_ERROR, RESURFACE_PANEL_ROWS, RESURFACE_REVIEW_ROWS, SNOOZE_CUSTOM_REFUSAL, resurfaceListView, settingsPatch, settingsProblem, snoozeUntil,
  type ResurfaceListView, type SnoozeChoice,
} from './resurface-view';
import { SAVESPHERE_RESURFACE_PORT } from './resurface.token';

export type ResurfaceMode = 'home' | 'review';
type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error' | 'unavailable';
export interface ResurfaceNotice { readonly kind: 'info' | 'error'; readonly text: string; readonly undoItemId: string | null }

/**
 * Resurfacing (32-SS5, Milestone 1038; PD-259): the Home panel's list, the Review list and the settings, through the resurfacing port only. A choice (dismiss, snooze, never) takes the row out at once, is
 * written through the port and offers Undo until the next choice; a refusal leaves the list as it was and says so in a fixed sentence. Holds nothing durable. Provided in root but only injected from lazy
 * components, so nothing is read at start-up.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereResurfaceStore {
  private readonly port = inject(SAVESPHERE_RESURFACE_PORT);
  private readonly env = inject(TASKS_ENVIRONMENT);

  readonly available = this.port.available;
  readonly hostKind = this.port.kind;
  private readonly responses = { home: signal<SaveSphereResurfaceResponse | null>(null), review: signal<SaveSphereResurfaceResponse | null>(null) };
  private readonly statuses = { home: signal<LoadStatus>('idle'), review: signal<LoadStatus>('idle') };
  private readonly errors = { home: signal<string | null>(null), review: signal<string | null>(null) };
  private readonly requests = { home: 0, review: 0 };
  private readonly noticeState = signal<ResurfaceNotice | null>(null);
  private readonly busyState = signal<ReadonlySet<string>>(new Set());
  private readonly settingsState = signal<SaveSphereResurfaceSettings | null>(null);
  private readonly settingsStatusState = signal<LoadStatus>('idle');
  private readonly settingsMessageState = signal<string | null>(null);
  private readonly reviewLimitState = signal(RESURFACE_REVIEW_ROWS);

  readonly notice = this.noticeState.asReadonly();
  readonly settings = this.settingsState.asReadonly();
  readonly settingsStatus = this.settingsStatusState.asReadonly();
  readonly settingsMessage = this.settingsMessageState.asReadonly();
  readonly reviewLimit = this.reviewLimitState.asReadonly();

  readonly homeView = computed<ResurfaceListView>(() => this.viewOf('home', RESURFACE_PANEL_ROWS));
  /** Items the Home list offers under the rules that are neither reminders nor cards (those are counted as themselves): the bell's "items to review" (Milestone 1039). */
  readonly reviewCount = computed(() => (this.responses.home()?.candidates ?? []).filter((c) => c.rule === 'linked' || c.rule === 'on-this-day' || c.rule === 'stale').length);
  readonly reviewView = computed<ResurfaceListView>(() => this.viewOf('review', this.reviewLimitState()));

  private viewOf(mode: ResurfaceMode, limit: number): ResurfaceListView {
    const status = this.available ? this.statuses[mode]() : 'unavailable';
    return resurfaceListView({ status, response: this.responses[mode](), errorMessage: this.errors[mode]() }, limit);
  }

  isBusy(itemId: string): boolean {
    return this.busyState().has(itemId);
  }

  dismissNotice(): void {
    this.noticeState.set(null);
  }

  showAllReview(): void {
    this.reviewLimitState.set(Number.MAX_SAFE_INTEGER);
  }

  async load(mode: ResurfaceMode): Promise<void> {
    if (!this.available) return;
    const request = ++this.requests[mode];
    if (this.responses[mode]() === null) this.statuses[mode].set('loading');
    try {
      const response = await this.port.list(mode);
      if (request !== this.requests[mode]) return;
      this.responses[mode].set(response);
      this.errors[mode].set(null);
      this.statuses[mode].set('loaded');
    } catch (error) {
      if (request !== this.requests[mode]) return;
      this.errors[mode].set(error instanceof SaveSphereError ? error.message : RESURFACE_ERROR);
      this.statuses[mode].set('error');
    }
  }

  /** Dismiss, snooze or never-resurface an item: the row leaves both lists at once, and Undo puts the choice back until the next one. */
  async act(itemId: string, action: 'dismiss' | 'snooze' | 'never', choice?: { snooze: SnoozeChoice; customDate?: string }): Promise<boolean> {
    let until: string | undefined;
    if (action === 'snooze') {
      const at = snoozeUntil(choice?.snooze ?? 'day', this.env.now(), choice?.customDate);
      if (at === null) {
        this.noticeState.set({ kind: 'error', text: SNOOZE_CUSTOM_REFUSAL, undoItemId: null });
        return false;
      }
      until = at;
    }
    this.markBusy(itemId, true);
    try {
      await this.port.act(itemId, action, until);
      this.removeLocally(itemId);
      this.noticeState.set({ kind: 'info', text: RESURFACE_ACTION_NOTICE[action], undoItemId: itemId });
      void Promise.all([this.load('home'), this.load('review')]);
      return true;
    } catch (error) {
      this.noticeState.set({ kind: 'error', text: mapTasksError(error).message, undoItemId: null });
      return false;
    } finally {
      this.markBusy(itemId, false);
    }
  }

  async undo(): Promise<void> {
    const itemId = this.noticeState()?.undoItemId ?? null;
    if (itemId === null) return;
    this.markBusy(itemId, true);
    try {
      await this.port.undo(itemId);
      this.noticeState.set({ kind: 'info', text: 'Brought back.', undoItemId: null });
      await Promise.all([this.load('home'), this.load('review')]);
    } catch (error) {
      this.noticeState.set({ kind: 'error', text: mapTasksError(error).message, undoItemId: null });
    } finally {
      this.markBusy(itemId, false);
    }
  }

  async loadSettings(): Promise<void> {
    if (!this.available) return;
    this.settingsStatusState.set('loading');
    try {
      this.settingsState.set(await this.port.settings());
      this.settingsStatusState.set('loaded');
    } catch (error) {
      this.settingsMessageState.set(mapTasksError(error).message);
      this.settingsStatusState.set('error');
    }
  }

  /** Saves only what changed from `current`; a draft the Hub would refuse never leaves. Re-reads both lists after a save. */
  async saveSettings(draft: SaveSphereResurfaceSettings): Promise<boolean> {
    const current = this.settingsState();
    if (current === null) return false;
    const problem = settingsProblem(draft);
    if (problem !== '') {
      this.settingsMessageState.set(problem);
      return false;
    }
    const patch = settingsPatch(current, draft);
    if (patch === null) {
      this.settingsMessageState.set('Nothing changed.');
      return false;
    }
    try {
      this.settingsState.set(await this.port.updateSettings(patch));
      this.settingsMessageState.set('Saved.');
      await Promise.all([this.load('home'), this.load('review')]);
      return true;
    } catch (error) {
      this.settingsMessageState.set(mapTasksError(error).message);
      return false;
    }
  }

  private removeLocally(itemId: string): void {
    for (const mode of ['home', 'review'] as const) {
      const response = this.responses[mode]();
      if (response !== null) this.responses[mode].set({ ...response, candidates: response.candidates.filter((c) => c.itemId !== itemId) });
    }
  }

  private markBusy(itemId: string, on: boolean): void {
    this.busyState.update((set) => {
      const next = new Set(set);
      if (on) next.add(itemId);
      else next.delete(itemId);
      return next;
    });
  }
}
