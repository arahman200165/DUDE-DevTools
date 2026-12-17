import { Component, inject, signal } from '@angular/core';
import type { SaveSphereAiSettings, SaveSphereAiSettingsUpdate } from '@dude-devtools/contracts/hub';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { describeHubError } from '../../hub/hub-utils';
import { AUTO_APPLY_WARNING, AUTO_FIELD_CHOICES, THRESHOLD_MAX, THRESHOLD_MIN, clampThreshold, formatConfidence, toggleAutoField } from '../inbox-suggestions/organize-view';

/**
 * Quick settings for automatic organization (32-SS5, Milestone 1032, PD-257): which field kinds the AI may apply WITHOUT review (none by default; a link never is) and the confidence threshold they must reach
 * (0.5 to 0.99, 0.85 by default). It reads and writes only through `getAiSettings` and `updateAiSettings` (the Hub's `PUT /ai/settings`), so it is self-contained: Milestone 1033's full AI settings page can show it
 * as it is. It renders nothing where the host cannot reach the Hub's AI settings. A change is saved when it is made (a checkbox) or released (the slider) and the saved value is what is shown afterwards.
 */
@Component({
  selector: 'app-savesphere-organization-settings',
  template: `
    @if (available) {
      <section id="organization" class="flex flex-col gap-1 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" aria-labelledby="ai-organization-h" data-testid="ai-organization-settings">
        <h2 id="ai-organization-h" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Organization</h2>
        @if (error()) { <p class="text-error" role="alert" data-testid="ai-organization-error">{{ error() }}</p> }
        @if (settings(); as s) {
          <fieldset class="flex flex-col gap-1">
            <legend class="text-ui-xs font-semibold text-text-muted">Apply without asking</legend>
            <div class="flex flex-wrap gap-x-3 gap-y-1">
              @for (choice of choices; track choice.kind) {
                <label class="flex items-center gap-1 text-text">
                  <input type="checkbox" [checked]="isOn(s, choice.kind)" [disabled]="saving()" [attr.data-testid]="'ai-organization-auto-' + choice.kind" (change)="setField(choice.kind, $event)" />
                  {{ choice.label }}
                </label>
              }
            </div>
            <p class="text-ui-xs text-text-muted" data-testid="ai-organization-warning">{{ warning }}</p>
            <p class="text-ui-xs text-text-muted">Links are never applied automatically. Nothing is applied automatically unless you tick a field here.</p>
          </fieldset>
          <div class="flex flex-wrap items-center gap-2">
            <label for="ai-organization-threshold" class="text-text">Threshold</label>
            <input id="ai-organization-threshold" type="range" [min]="min" [max]="max" step="0.01" [value]="draft() ?? s.autoApplyThreshold" [disabled]="saving()"
              data-testid="ai-organization-threshold" aria-describedby="ai-organization-threshold-value" (input)="onDrag($event)" (change)="saveThreshold($event)" />
            <output id="ai-organization-threshold-value" class="font-mono text-text" data-testid="ai-organization-threshold-value">{{ percent(draft() ?? s.autoApplyThreshold) }}</output>
          </div>
        } @else if (!error()) {
          <p class="text-text-muted" role="status">Loading…</p>
        }
      </section>
    }
  `,
})
export class SaveSphereOrganizationSettings {
  private readonly admin = inject(HUB_ADMIN);

  protected readonly available = this.admin.getAiSettings !== undefined && this.admin.updateAiSettings !== undefined;
  protected readonly choices = AUTO_FIELD_CHOICES;
  protected readonly warning = AUTO_APPLY_WARNING;
  protected readonly min = THRESHOLD_MIN;
  protected readonly max = THRESHOLD_MAX;
  protected readonly percent = formatConfidence;
  protected readonly settings = signal<SaveSphereAiSettings | null>(null);
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  /** The slider's value while it is being dragged (saved on release). */
  protected readonly draft = signal<number | null>(null);

  constructor() {
    if (this.available) void this.load();
  }

  protected isOn(settings: SaveSphereAiSettings, kind: string): boolean {
    return (settings.organizeAutoFields ?? []).some((k) => k === kind);
  }

  private async load(): Promise<void> {
    try {
      this.settings.set(await this.admin.getAiSettings!());
    } catch (e) {
      this.error.set(describeHubError(e).message);
    }
  }

  private async save(update: SaveSphereAiSettingsUpdate): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.error.set('');
    try {
      this.settings.set(await this.admin.updateAiSettings!(update));
    } catch (e) {
      this.error.set(describeHubError(e).message);
    } finally {
      this.draft.set(null);
      this.saving.set(false);
    }
  }

  protected setField(kind: (typeof AUTO_FIELD_CHOICES)[number]['kind'], event: Event): void {
    const s = this.settings();
    const box = event.target as HTMLInputElement;
    if (s === null) return;
    void this.save({ organizeAutoFields: toggleAutoField(s.organizeAutoFields ?? [], kind, box.checked) }).then(() => {
      box.checked = this.isOn(this.settings() ?? s, kind);
    });
  }

  protected onDrag(event: Event): void {
    this.draft.set(clampThreshold(Number((event.target as HTMLInputElement).value)));
  }

  protected saveThreshold(event: Event): void {
    void this.save({ autoApplyThreshold: clampThreshold(Number((event.target as HTMLInputElement).value)) });
  }
}
