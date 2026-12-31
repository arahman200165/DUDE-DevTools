import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { VAULT_TYPES, VAULT_TYPE_LABELS, idleNote, itemRowText, ROTATE_SENTENCES } from '../../../../core/savesphere/savesphere-vault';
import { VAULT_NEEDS_HUB } from '../../../../core/savesphere/savesphere-vault.port';
import { SaveSphereVaultStore } from '../../../../core/savesphere/savesphere-vault.store';
import { Disclosure } from '../../../../shared/components/disclosure/disclosure';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereNotice } from '../../savesphere-notice/savesphere-notice';
import { SaveSphereVaultDestroyPanel } from '../savesphere-vault-destroy-panel/savesphere-vault-destroy-panel';
import { SaveSphereVaultItemForm } from '../savesphere-vault-item-form/savesphere-vault-item-form';
import { SaveSphereVaultItemView } from '../savesphere-vault-item-view/savesphere-vault-item-view';
import { SaveSphereVaultRecoveryPanel } from '../savesphere-vault-recovery-panel/savesphere-vault-recovery-panel';
import { PasswordField } from '../../../../shared/components/password-field/password-field';

/**
 * `/savesphere/vault` -- the vault section of the SaveSphere destination (Milestone 883, chunk B2; PD-156, PD-175, PD-176; no new shell destination). Hub web
 * only, online-only, memory-only: see `SaveSphereVaultStore`. The page shows where the vault is (none: set it up; locked: unlock with the owner password, or with
 * the recovery key after a restore elsewhere; unlocked: search, list, create, edit, copy, revisions, trash, Lock now, the idle countdown, Rotate and Destroy).
 * Lock and unlock are announced in a polite live region and focus moves to the new state's heading. Leaving the page (or the window) clears everything it held
 * and asks the Hub to lock. There is deliberately no palette command, shortcut or Home panel for any of it.
 */
@Component({
  selector: 'app-savesphere-vault-page',
  imports: [PasswordField, RouterLink, Disclosure, StatusGlyph, SaveSphereNotice, SaveSphereVaultRecoveryPanel, SaveSphereVaultDestroyPanel, SaveSphereVaultItemForm, SaveSphereVaultItemView],
  templateUrl: './savesphere-vault-page.html',
})
export class SaveSphereVaultPage {
  protected readonly store = inject(SaveSphereVaultStore);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('stateHeading');

  protected readonly needsHub = VAULT_NEEDS_HUB;
  protected readonly types = VAULT_TYPES;
  protected readonly typeLabels = VAULT_TYPE_LABELS;
  protected readonly rotateText = ROTATE_SENTENCES;
  protected readonly useRecovery = signal(false);
  protected readonly recoveryInput = signal('');
  protected readonly idle = computed(() => {
    const remaining = this.store.remainingMs();
    return remaining === null ? null : idleNote(remaining);
  });
  protected readonly editorKey = computed(() => {
    const editor = this.store.editor();
    return editor.mode === 'closed' ? null : editor.mode === 'create' ? `create:${editor.type}` : `edit:${this.store.selected()?.id ?? ''}`;
  });
  protected readonly rowText = itemRowText;
  protected readonly busy = this.store.busy;

  constructor() {
    void this.store.refreshStatus();
    // Focus follows the vault's state, so a keyboard or screen-reader user lands on what just changed.
    effect(() => {
      this.store.state();
      untracked(() => afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector }));
    });
    inject(DestroyRef).onDestroy(() => {
      this.recoveryInput.set('');
      this.store.leave();
    });
  }

  protected onRecoveryInput(event: Event): void {
    this.recoveryInput.set((event.target as HTMLInputElement).value);
  }

  protected async submitRecovery(event: Event): Promise<void> {
    event.preventDefault();
    const key = this.recoveryInput();
    this.recoveryInput.set('');
    await this.store.unlockWithRecovery(key);
  }

  protected onSearch(event: Event): void {
    this.store.setSearchText((event.target as HTMLInputElement).value);
  }

  protected setType(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.store.setTypeFilter(value === '' ? null : (value as (typeof VAULT_TYPES)[number]));
  }

  protected formatTime(iso: string): string {
    const at = Date.parse(iso);
    return Number.isNaN(at) ? '' : new Date(at).toLocaleDateString();
  }
}
