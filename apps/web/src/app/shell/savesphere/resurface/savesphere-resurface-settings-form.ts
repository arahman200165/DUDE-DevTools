import { Component, effect, inject, signal } from '@angular/core';
import type { SaveSphereResurfaceSettings } from '@dude-devtools/contracts/hub';
import { SaveSphereResurfaceStore } from './resurface.store';
import { RESURFACE_CAP_MAX, RESURFACE_SETTING_ROWS, RESURFACE_STALE_DAYS, RESURFACE_STALE_NOTE } from './resurface-view';

/**
 * The resurfacing settings (32-SS5, Milestone 1038, PD-259, PD-263): each rule on or off with its daily limit, and how many days make a note "not opened for a while". Saves only what changed. Hub web only: a
 * desktop shows the defaults it uses and says changing them needs the Hub.
 */
@Component({
  selector: 'app-savesphere-resurface-settings-form',
  template: `
    <section id="settings" aria-labelledby="savesphere-resurface-settings-title" class="flex flex-col gap-1.5" data-testid="savesphere-resurface-settings">
      <h2 id="savesphere-resurface-settings-title" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Resurfacing settings</h2>
      @if (draft(); as d) {
        <ul class="flex flex-col gap-1">
          @for (row of rows; track row.rule) {
            <li class="flex flex-wrap items-center gap-2 text-ui">
              <label class="flex items-center gap-1.5">
                <input type="checkbox" [checked]="$any(d)[row.enabledKey]" [disabled]="!editable" (change)="set(row.enabledKey, $any($event.target).checked)" />
                <span>{{ row.label }}</span>
              </label>
              <label class="ml-auto flex items-center gap-1 text-ui-xs text-text-muted">Daily limit
                <input type="number" class="dude-input w-16" min="0" [max]="capMax" [value]="$any(d)[row.capKey]" [disabled]="!editable" (input)="set(row.capKey, +$any($event.target).value)" />
              </label>
            </li>
          }
        </ul>
        <label class="flex items-center gap-1.5 text-ui">Not opened for
          <input type="number" class="dude-input w-20" [min]="stale.min" [max]="stale.max" [value]="d.staleDays" [disabled]="!editable" (input)="set('staleDays', +$any($event.target).value)" />
          days
        </label>
        <p class="text-ui-xs text-text-muted">{{ staleNote }}</p>
        <div class="flex items-center gap-2">
          <button type="button" class="dude-chip dude-chip-off" [disabled]="!editable" data-testid="savesphere-resurface-save" (click)="save()">Save</button>
          <span role="status" aria-live="polite" class="text-ui-xs text-text-muted">{{ store.settingsMessage() }}</span>
        </div>
      } @else {
        <p class="text-ui text-text-muted" role="status">{{ store.settingsStatus() === 'error' ? store.settingsMessage() : 'Loading…' }}</p>
      }
    </section>
  `,
})
export class SaveSphereResurfaceSettingsForm {
  protected readonly store = inject(SaveSphereResurfaceStore);
  protected readonly rows = RESURFACE_SETTING_ROWS;
  protected readonly capMax = RESURFACE_CAP_MAX;
  protected readonly stale = RESURFACE_STALE_DAYS;
  protected readonly staleNote = RESURFACE_STALE_NOTE;
  protected readonly editable = this.store.hostKind === 'hub-web';
  protected readonly draft = signal<SaveSphereResurfaceSettings | null>(null);

  constructor() {
    void this.store.loadSettings();
    effect(() => {
      const loaded = this.store.settings();
      if (loaded !== null) this.draft.set({ ...loaded });
    });
  }

  protected set(key: keyof SaveSphereResurfaceSettings, value: boolean | number): void {
    this.draft.update((d) => (d === null ? d : ({ ...d, [key]: value } as SaveSphereResurfaceSettings)));
  }

  protected async save(): Promise<void> {
    const d = this.draft();
    if (d !== null) await this.store.saveSettings(d);
  }
}
