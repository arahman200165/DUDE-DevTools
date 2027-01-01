import { Component, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DesktopVaultStore } from '../../../../core/savesphere/desktop-vault/desktop-vault.store';
import { SaveSphereVaultStore } from '../../../../core/savesphere/savesphere-vault.store';
import { VaultOperationUnlock, type VaultClaim, type VaultUnlockSecret } from '../../../../core/savesphere/vault-operation-unlock';
import { PasswordField } from '../../../../shared/components/password-field/password-field';

/**
 * Unlock the vault inside a dialog that needs it, with the vault page's own rules (see `VaultOperationUnlock`). The password and the recovery key are read
 * from their inputs at submit, the inputs are emptied at once, and neither is held in a signal.
 */
@Component({
  selector: 'app-savesphere-vault-unlock',
  imports: [PasswordField, RouterLink],
  template: `
    <div class="flex flex-col gap-1 rounded-sm border border-border bg-panel-elevated p-2 text-ui text-text" role="group" aria-label="Unlock the vault" data-testid="vault-unlock-inline">
      @switch (claim().state()) {
        @case ('none') {
          <p>There is no vault yet. <a routerLink="/savesphere/vault" class="text-accent hover:underline">Set up the vault</a> first.</p>
        }
        @case ('unknown') {
          <p>The vault could not be reached. Check your connection to the Hub, then try again.</p>
        }
        @default {
          <p>The vault is locked. Unlock it for this; it is locked again when you are done.</p>
        }
      }
      @if (host === 'desktop' && claim().state() === 'locked') {
        <form class="flex flex-col gap-1" (submit)="submitPassword($event, password)">
          <label for="vault-inline-password">Owner password</label>
          <app-password-field>
            <input #password id="vault-inline-password" type="password" autocomplete="off" spellcheck="false" class="w-full rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="vault-unlock-inline-password" />
          </app-password-field>
          <div><button type="submit" class="dude-chip dude-chip-on" data-testid="vault-unlock-inline-button" [disabled]="busy()">Unlock the vault</button></div>
        </form>
      } @else if (claim().state() === 'locked') {
        <div class="flex flex-wrap gap-1">
          <button type="button" class="dude-chip dude-chip-on" data-testid="vault-unlock-inline-button" [disabled]="busy()" (click)="attempt({ kind: 'step-up' })">Unlock the vault</button>
          <button type="button" class="dude-chip dude-chip-off" [attr.aria-expanded]="useRecovery()" (click)="useRecovery.set(!useRecovery())">Use recovery key</button>
        </div>
      }
      @if (host === 'web' && (claim().state() === 'recovery-required' || (claim().state() === 'locked' && useRecovery()))) {
        <form class="flex flex-col gap-1" (submit)="submitRecovery($event, recovery)">
          <label for="vault-inline-recovery">Recovery key</label>
          <app-password-field label="recovery key">
            <input #recovery id="vault-inline-recovery" type="password" autocomplete="off" spellcheck="false" class="dude-input block w-full max-w-md font-mono" />
          </app-password-field>
          <div><button type="submit" class="dude-chip dude-chip-on" [disabled]="busy()">Unlock with recovery key</button></div>
        </form>
      }
      @if (error(); as message) { <p class="text-error" role="alert" data-testid="vault-unlock-inline-error">{{ message }}</p> }
      <div class="flex gap-1">
        @if (claim().state() === 'unknown') { <button type="button" class="dude-chip dude-chip-off" (click)="retry()">Try again</button> }
        <button type="button" class="dude-chip dude-chip-off" data-testid="vault-unlock-inline-cancel" (click)="cancelled.emit()">Cancel</button>
      </div>
    </div>
  `,
})
export class SaveSphereVaultUnlock {
  protected readonly host = inject(VaultOperationUnlock).host;
  private readonly web = inject(SaveSphereVaultStore);
  private readonly desktop = inject(DesktopVaultStore);

  readonly claim = input.required<VaultClaim>();
  readonly unlocked = output<void>();
  readonly cancelled = output<void>();

  protected readonly useRecovery = signal(false);
  protected readonly busy = signal(false);
  /** Errors of this box's own attempts only, never one left over from the vault page. */
  private readonly failed = signal(false);
  protected readonly error = computed(() => (this.failed() ? (this.host === 'desktop' ? this.desktop.error()?.message : this.web.error()?.message) ?? '' : ''));

  protected async submitPassword(event: Event, input: HTMLInputElement): Promise<void> {
    event.preventDefault();
    const password = input.value;
    input.value = '';
    if (password !== '') await this.attempt({ kind: 'password', password });
  }

  protected async submitRecovery(event: Event, input: HTMLInputElement): Promise<void> {
    event.preventDefault();
    const key = input.value.trim();
    input.value = '';
    if (key !== '') await this.attempt({ kind: 'recovery', key });
  }

  protected async retry(): Promise<void> {
    if (await this.claim().check()) this.unlocked.emit();
  }

  protected async attempt(secret: VaultUnlockSecret): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    try {
      if (await this.claim().unlock(secret)) this.unlocked.emit();
      else this.failed.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
