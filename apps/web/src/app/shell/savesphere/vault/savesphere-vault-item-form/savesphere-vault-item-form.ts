import { Component, ElementRef, Injector, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import {
  VAULT_FIELD_SPECS, VAULT_REVEAL_MS, VAULT_TITLE_MAX_CHARS, VAULT_TYPE_LABELS, draftsEqual, emptyDraft, validateDraft, type VaultDraft, type VaultFieldSpec,
} from '../../../../core/savesphere/savesphere-vault';
import { SaveSphereVaultStore } from '../../../../core/savesphere/savesphere-vault.store';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { PasswordField } from '../../../../shared/components/password-field/password-field';

/**
 * Create and edit form for one vault item (Secure note: a Markdown or plain-text box; Credential: site, username, password, address, notes; ID record: label,
 * number, dates, notes). The draft is local to this component and goes away with it (the store drops the editor at lock). A password or ID number is a password
 * input, hidden until the eye button is pressed and hidden again after 30 seconds, when the field is left, or on save. Saving is last writer wins: the store sends the revision
 * the item was opened at and says when another version was replaced. Nothing is stored in the browser or logged.
 */
@Component({
  selector: 'app-savesphere-vault-item-form',
  imports: [PasswordField, StatusGlyph],
  templateUrl: './savesphere-vault-item-form.html',
})
export class SaveSphereVaultItemForm {
  protected readonly store = inject(SaveSphereVaultStore);
  private readonly injector = inject(Injector);
  private readonly titleInput = viewChild<ElementRef<HTMLInputElement>>('titleInput');

  protected readonly type = (() => {
    const editor = this.store.editor();
    if (editor.mode === 'create') return editor.type;
    return this.store.selected()?.type ?? 'secure-note';
  })();
  protected readonly creating = this.store.editor().mode === 'create';
  private readonly initial: VaultDraft = this.creating ? emptyDraft(this.type) : (this.store.editDraft() ?? emptyDraft(this.type));
  protected readonly draft = signal<VaultDraft>(this.initial);
  protected readonly revealMs = VAULT_REVEAL_MS;
  protected readonly typeLabel = VAULT_TYPE_LABELS[this.type];
  protected readonly specs: readonly VaultFieldSpec[] = VAULT_FIELD_SPECS[this.type];
  protected readonly titleMax = VAULT_TITLE_MAX_CHARS;
  protected readonly problem = computed(() => validateDraft(this.type, this.draft()));
  protected readonly dirty = computed(() => !draftsEqual(this.type, this.draft(), this.initial));

  constructor() {
    afterNextRender(() => this.titleInput()?.nativeElement.focus(), { injector: this.injector });
  }

  protected setTitle(event: Event): void {
    const title = (event.target as HTMLInputElement).value;
    this.draft.update((draft) => ({ ...draft, title }));
  }

  protected setField(name: string, event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value;
    this.draft.update((draft) => ({ ...draft, fields: { ...draft.fields, [name]: value } }));
  }

  protected value(name: string): string {
    return this.draft().fields[name] ?? '';
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.problem() !== null || this.store.busy() !== null) return;
    await this.store.saveDraft(this.draft());
  }
}
