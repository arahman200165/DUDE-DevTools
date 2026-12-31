import { Component, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { SaveSpherePinField, SaveSpherePins } from '@dude-devtools/contracts/hub';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { describeHubError } from '../../hub/hub-utils';
import { PIN_EXPLANATION, PIN_FIELDS_ORDER, PIN_LABELS, PIN_NOTE, isPinned, organizeOutcome, pinRequest, type OrganizeOutcome } from './organize-view';
import { SaveSphereInboxSuggestions } from './savesphere-inbox-suggestions';

/**
 * "AI organization" on the item page (32-SS5, Milestone 1032, PD-257; Hub web only, lazy behind `@defer`). "Organize with AI" asks the Hub for a fresh proposal (it only QUEUES the job; the answer says in words when nothing
 * could be queued: the task is off, processing is paused or no provider is set up) and the proposal appears below, in the same suggestions list the inbox uses, where nothing is applied without a click. The pins
 * editor holds the four fields the AI never changes on this item (title, type, tags, notebook); each can be taken off again. `openToken` (Ctrl+K "Organize this item with AI") runs the request once per token and then removes the token from the address.
 */
@Component({
  selector: 'app-savesphere-organize-panel',
  imports: [RouterLink, SaveSphereInboxSuggestions],
  template: `
    @if (available) {
      <section class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" aria-labelledby="savesphere-organize-h" data-testid="savesphere-organize">
        <div class="flex flex-wrap items-center gap-2">
          <h3 id="savesphere-organize-h" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">AI organization</h3>
          <button type="button" class="dude-chip dude-chip-off ml-auto" [disabled]="busy() || !editable()" data-testid="savesphere-organize-button" (click)="organize()">Organize with AI</button>
        </div>
        <div role="status" aria-live="polite" class="text-ui" data-testid="savesphere-organize-notice">
          @if (error()) { <p class="text-error" role="alert">{{ error() }}</p> }
          @else if (outcome(); as o) {
            <p class="text-text">
              {{ o.text }}
              @if (o.link !== null) {
                <a [routerLink]="o.link === 'settings' ? '/savesphere/ai' : '/savesphere/processing'" class="text-accent hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="savesphere-organize-link">{{ o.link === 'settings' ? 'Open the AI settings' : 'Open Processing' }}</a>
              }
            </p>
          }
        </div>

        <fieldset class="flex flex-col gap-1" data-testid="savesphere-pins">
          <legend class="text-ui-xs font-semibold text-text-muted">Pinned fields</legend>
          <p class="text-ui-xs text-text-muted">{{ explanation }} {{ note }}</p>
          <div class="flex flex-wrap gap-x-3 gap-y-1">
            @for (field of fields; track field) {
              <label class="flex items-center gap-1 text-ui text-text">
                <input type="checkbox" [checked]="isOn(field)" [disabled]="busy() || !editable()" [attr.data-testid]="'savesphere-pin-' + field" (change)="toggle(field, $event)" />
                {{ label(field) }}
                @if (isOn(field)) { <span class="text-ui-xs text-text-muted">(pinned: {{ explanation }})</span> }
              </label>
            }
          </div>
        </fieldset>

        <app-savesphere-inbox-suggestions [itemId]="itemId()" [collections]="collections()" (changed)="changed.emit()" />
      </section>
    }
  `,
})
export class SaveSphereOrganizePanel {
  private readonly admin = inject(HUB_ADMIN);
  private readonly router = inject(Router, { optional: true });

  readonly itemId = input.required<string>();
  readonly editable = input(true);
  /** The item's pins as the page knows them. */
  readonly pins = input<SaveSpherePins | undefined>(undefined);
  readonly collections = input<readonly { readonly id: string; readonly path: string }[]>([]);
  /** A token that runs "Organize with AI" when it is set or changes (Ctrl+K puts one in the address). */
  readonly openToken = input<string | null>(null);
  /** The item changed (a suggestion was accepted or undone): the page reloads what it shows. */
  readonly changed = output<void>();

  protected readonly available = this.admin.organizeItem !== undefined;
  protected readonly fields = PIN_FIELDS_ORDER;
  protected readonly explanation = PIN_EXPLANATION;
  protected readonly note = PIN_NOTE;
  protected readonly label = (field: SaveSpherePinField): string => PIN_LABELS[field];
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly outcome = signal<OrganizeOutcome | null>(null);
  protected readonly pinState = signal<SaveSpherePins | undefined>(undefined);
  protected readonly isOn = (field: SaveSpherePinField): boolean => isPinned(this.pinState(), field);

  private handledToken: string | null = null;

  constructor() {
    effect(() => {
      const pins = this.pins();
      untracked(() => this.pinState.set(pins));
    });
    effect(() => {
      const token = this.openToken();
      if (token === null || token === this.handledToken || !this.available) return;
      this.handledToken = token;
      untracked(() => {
        void this.organize();
        void this.router?.navigate([], { queryParams: { organize: null }, queryParamsHandling: 'merge', replaceUrl: true });
      });
    });
  }

  protected async organize(): Promise<void> {
    if (this.busy() || this.admin.organizeItem === undefined) return;
    this.busy.set(true);
    this.error.set('');
    try {
      this.outcome.set(organizeOutcome(await this.admin.organizeItem(this.itemId())));
    } catch (e) {
      this.outcome.set(null);
      this.error.set(describeHubError(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async toggle(field: SaveSpherePinField, event: Event): Promise<void> {
    const box = event.target as HTMLInputElement;
    if (box.checked) return this.pin(field, event);
    if (this.busy() || this.admin.removeItemPin === undefined) {
      box.checked = this.isOn(field);
      return;
    }
    this.busy.set(true);
    this.error.set('');
    try {
      this.pinState.set((await this.admin.removeItemPin(this.itemId(), field)).pins);
      this.outcome.set({ text: `Unpinned the ${PIN_LABELS[field].toLowerCase()}.`, link: null });
    } catch (e) {
      box.checked = true;
      this.error.set(describeHubError(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async pin(field: SaveSpherePinField, event?: Event): Promise<void> {
    const box = event?.target as HTMLInputElement | undefined;
    const request = pinRequest(this.pinState(), field);
    if (request === null || this.busy() || this.admin.setItemPins === undefined) {
      if (box !== undefined) box.checked = this.isOn(field);
      return;
    }
    this.busy.set(true);
    this.error.set('');
    try {
      const response = await this.admin.setItemPins(this.itemId(), request);
      this.pinState.set(response.pins);
      this.outcome.set({ text: `Pinned the ${PIN_LABELS[field].toLowerCase()}. ${PIN_EXPLANATION}`, link: null });
    } catch (e) {
      if (box !== undefined) box.checked = false;
      this.error.set(describeHubError(e).message);
    } finally {
      this.busy.set(false);
    }
  }
}
