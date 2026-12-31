import { Component, ElementRef, computed, inject, input, viewChild } from '@angular/core';
import type { SaveSphereAiProvider } from '@dude-devtools/contracts/hub';
import { AiSettingsStore } from './ai-settings.store';
import { keyLabel } from './ai-settings-view';
import { PasswordField } from '../../../shared/components/password-field/password-field';

/**
 * A provider's API key (32-SS5, Milestone 1033, PD-252): WRITE-ONLY. A password input with autocomplete off; Save reads it and clears it at once and sends it; afterwards only "Key set" or "No key" is shown, with Clear.
 * There is no reveal and no copy. The key is not in a signal or any component field: it is read from the element inside the click handler and handed to the store for one request.
 */
@Component({
  selector: 'app-ai-provider-key',
  imports: [PasswordField],
  template: `
    <div class="flex flex-col gap-1" [attr.data-testid]="'ai-key-' + provider().id">
      <p class="text-text" [attr.data-testid]="'ai-key-state-' + provider().id">{{ label() }}</p>
      <div class="flex flex-wrap items-end gap-2">
        <div class="flex flex-col gap-0.5 text-ui-xs text-text">
          <label [for]="'ai-key-input-' + provider().id">{{ provider().keyPresent ? 'Replace the key' : 'API key' }} (stored on the Hub, never shown again)</label>
          <app-password-field label="API key">
            <input #key [id]="'ai-key-input-' + provider().id" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="512" class="w-72 rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text"
              [attr.data-testid]="'ai-key-input-' + provider().id" [disabled]="store.busy()" (keydown.enter)="save()" />
          </app-password-field>
        </div>
        <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
          [attr.data-testid]="'ai-key-save-' + provider().id" [disabled]="store.busy()" (click)="save()">Save key</button>
        @if (provider().keyPresent) {
          <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
            [attr.data-testid]="'ai-key-clear-' + provider().id" [disabled]="store.busy()" (click)="clear()">Clear key</button>
        }
      </div>
    </div>
  `,
})
export class AiProviderKey {
  protected readonly store = inject(AiSettingsStore);
  readonly provider = input.required<SaveSphereAiProvider>();
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('key');
  protected readonly label = computed(() => keyLabel(this.provider()));

  protected save(): void {
    void this.store.setKey(this.provider(), this.field().nativeElement);
  }

  protected clear(): void {
    this.field().nativeElement.value = '';
    void this.store.clearKey(this.provider());
  }
}
