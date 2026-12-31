import { Component, DestroyRef, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { DesktopVaultBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { DESKTOP_VAULT_UNAVAILABLE_SENTENCES, DESKTOP_VAULT_UNAVAILABLE_TEXT, DesktopVaultStore } from '../../../core/savesphere/desktop-vault/desktop-vault.store';
import { VAULT_FIELD_SPECS, VAULT_TYPE_LABELS, idleNote, itemRowText } from '../../../core/savesphere/savesphere-vault';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { PasswordField } from '../../../shared/components/password-field/password-field';
import { createDesktopVaultFilesPort, desktopVaultSinkOpener } from '../../../core/savesphere/desktop-vault/desktop-vault-files';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { SaveSphereVaultFiles } from '../vault/savesphere-vault-files/savesphere-vault-files';

const filesOf = (bridge: DesktopVaultBridge | undefined) => (bridge === undefined ? null : { port: createDesktopVaultFilesPort(bridge), openSink: desktopVaultSinkOpener(bridge) });

/**
 * `/savesphere/vault` on the desktop app (32-SS5, Milestone 1043, PD-261, PD-264): a small lazy page over `window.dude.savesphereVault`. Unlock with the owner password (never persisted: the field is cleared at submit),
 * a list of titles that exists only after unlock and only in this page's memory, the open item with masked secrets (Reveal for 30 seconds), a plain secure note to create or edit, the item's encrypted files (add, download, delete; Milestone 1088), Copy through the timed-clear clipboard
 * guard, Lock now and the idle countdown. Online only: offline, not connected or without the agent it says the vault is unavailable and offers nothing. There is no palette command, shortcut or Home panel for any of
 * it, and nothing here reaches search, Ask or the Copilot. Hub web has the full vault page (create, recovery key, rotate, destroy); a vault token cannot do those, so this page does not offer them.
 */
@Component({
  selector: 'app-desktop-vault-page',
  imports: [PasswordField, RouterLink, SaveSphereVaultFiles, StatusGlyph],
  template: `
    <section class="flex h-full flex-col" aria-labelledby="dvault-title" data-testid="desktop-vault">
      <header class="border-b-2 border-border px-3 py-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h1 id="dvault-title" class="text-sm font-semibold tracking-wide text-text">SaveSphere vault</h1>
          <div class="flex flex-wrap items-center gap-2">
            <a routerLink="/savesphere" class="dude-chip dude-chip-off">Back to notes</a>
            @if (store.state() === 'unlocked') {
              <button type="button" class="dude-chip dude-chip-on" data-testid="dvault-lock" [disabled]="store.busy() === 'lock'" (click)="store.lock()">Lock now</button>
            }
          </div>
        </div>
        @if (idle(); as note) {
          <p class="mt-0.5 text-ui-xs text-text-muted" data-testid="dvault-idle">{{ note }}</p>
        }
        <p class="mt-0.5 text-ui-xs text-text-muted">Encrypted on your Hub. This device holds what you open in memory only, for as long as the vault stays unlocked; nothing is saved to disk, synced or searched.</p>
      </header>

      <div class="sr-only" role="status" aria-live="polite" data-testid="dvault-notice">{{ store.notice() }}</div>
      <div class="sr-only" role="status" aria-live="polite">{{ store.clipboardMessage() }}</div>
      @if (store.clipboardMessage(); as message) {
        <p class="border-b border-border px-3 py-1 text-ui-xs text-text-muted" data-testid="dvault-clipboard">{{ message }}</p>
      }

      <div class="min-h-0 flex-1 overflow-y-auto">
        @if (!store.available()) {
          <p class="m-3 text-ui text-text" data-testid="dvault-unavailable">{{ noBridge }}</p>
        } @else if (store.status() === null) {
          <p class="m-3 text-ui text-text-muted" role="status">Checking the vault…</p>
        } @else if (store.state() === 'unavailable') {
          <p class="m-3 flex items-start gap-1.5 text-ui text-text" data-testid="dvault-unavailable"><app-status-glyph class="mt-0.5" kind="info" /><span>{{ unavailableText() }}</span></p>
        } @else if (store.state() !== 'unlocked') {
          <form class="m-3 max-w-md" (submit)="submitPassword($event, passwordInput)" data-testid="dvault-unlock-form">
            <h2 class="text-sm font-semibold text-text">Unlock the vault</h2>
            <label class="mt-2 block text-ui-sm text-text-muted" for="dvault-password">Owner password</label>
            <app-password-field class="mt-1">
              <input #passwordInput id="dvault-password" type="password" autocomplete="off" spellcheck="false" data-testid="dvault-password"
                class="w-full rounded-sm border border-border bg-bg px-2 py-1 text-ui text-text" />
            </app-password-field>
            @if (store.error(); as error) {
              <p class="mt-1 flex items-start gap-1.5 text-ui text-error" role="alert" data-testid="dvault-error"><app-status-glyph class="mt-0.5" kind="error" /><span>{{ error.message }}</span></p>
            }
            @if (store.status()?.retryAfterMs; as wait) {
              <p class="mt-1 text-ui-xs text-text-muted">Try again in about {{ waitText(wait) }}.</p>
            }
            <button type="submit" class="mt-3 rounded-sm bg-accent px-3 py-1 text-ui-sm text-on-accent disabled:opacity-50" data-testid="dvault-unlock" [disabled]="store.busy() === 'unlock'">Unlock</button>
          </form>
        } @else {
          <div class="flex h-full min-h-0">
            <nav class="flex w-64 shrink-0 flex-col border-r border-border" aria-label="Vault items">
              <div class="flex items-center justify-between border-b border-border px-2 py-1">
                <span class="text-ui-xs text-text-muted">{{ store.items().length }} {{ store.items().length === 1 ? 'item' : 'items' }}</span>
                <button type="button" class="dude-chip dude-chip-on" data-testid="dvault-new" (click)="newNote()">New secure note</button>
              </div>
              <ul class="min-h-0 flex-1 overflow-y-auto" data-testid="dvault-list">
                @for (item of store.items(); track item.id) {
                  <li>
                    <button type="button" class="block w-full truncate px-2 py-1 text-left text-ui hover:bg-panel-elevated" [class.bg-panel-elevated]="store.selected()?.id === item.id" (click)="store.open(item.id)">
                      <span class="text-ui-xs text-text-muted">{{ typeLabels[item.type] }}</span> {{ rowText(item) }}
                    </button>
                  </li>
                } @empty {
                  <li class="px-2 py-2 text-ui text-text-muted">The vault is empty.</li>
                }
              </ul>
            </nav>
            <div class="min-w-0 flex-1 overflow-y-auto p-3">
              @if (store.error(); as error) {
                <p class="mb-2 flex items-start gap-1.5 text-ui text-error" role="alert" data-testid="dvault-error"><app-status-glyph class="mt-0.5" kind="error" /><span>{{ error.message }}</span></p>
              }
              @if (store.editor().mode !== 'closed') {
                <form (submit)="submitNote($event, titleInput, bodyInput)" data-testid="dvault-note-form">
                  <h2 class="text-sm font-semibold text-text">{{ store.editor().mode === 'create' ? 'New secure note' : 'Edit secure note' }}</h2>
                  <label class="mt-2 block text-ui-sm text-text-muted" for="dvault-title-input">Title</label>
                  <input #titleInput id="dvault-title-input" type="text" maxlength="200" autocomplete="off" [value]="store.editor().mode === 'edit' ? (store.selected()?.title ?? '') : ''"
                    class="mt-1 w-full rounded-sm border border-border bg-bg px-2 py-1 text-ui text-text" data-testid="dvault-title-input" />
                  <label class="mt-2 block text-ui-sm text-text-muted" for="dvault-body-input">Note</label>
                  <textarea #bodyInput id="dvault-body-input" rows="10" autocomplete="off" spellcheck="false" [value]="store.editor().mode === 'edit' ? (store.selected()?.fields['body'] ?? '') : ''"
                    class="mt-1 w-full rounded-sm border border-border bg-bg px-2 py-1 text-ui text-text" data-testid="dvault-body-input"></textarea>
                  <div class="mt-2 flex gap-2">
                    <button type="submit" class="rounded-sm bg-accent px-3 py-1 text-ui-sm text-on-accent disabled:opacity-50" data-testid="dvault-save" [disabled]="store.busy() === 'save'">Save</button>
                    <button type="button" class="dude-chip dude-chip-off" (click)="store.cancelEdit()">Cancel</button>
                  </div>
                </form>
              } @else if (store.selected(); as item) {
                <article aria-labelledby="dvault-item-title" data-testid="dvault-item">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <h2 id="dvault-item-title" class="text-sm font-semibold text-text">{{ rowText(item) }}</h2>
                    <div class="flex gap-2">
                      @if (item.type === 'secure-note' && item.trashedAt === null) {
                        <button type="button" class="dude-chip dude-chip-off" data-testid="dvault-edit" (click)="store.startEdit()">Edit</button>
                      }
                      @if (item.trashedAt === null) {
                        <button type="button" class="dude-chip dude-chip-off" data-testid="dvault-trash" (click)="store.trash(item.id)">Move to trash</button>
                      }
                    </div>
                  </div>
                  <p class="text-ui-xs text-text-muted">{{ typeLabels[item.type] }}, revision {{ item.revision }}</p>
                  @if (item.type !== 'secure-note') {
                    <p class="mt-1 text-ui-xs text-text-muted">Credentials and ID records are edited on the Hub in a browser. Here they can be viewed and copied.</p>
                  }
                  <dl class="mt-2">
                    @for (spec of specs(item.type); track spec.name) {
                      <dt class="mt-2 text-ui-sm text-text-muted">{{ spec.label }}</dt>
                      <dd class="flex flex-wrap items-start gap-2 text-ui text-text">
                        @if (spec.secret && store.revealed() !== spec.name) {
                          <span aria-label="Hidden">{{ item.fields[spec.name] ? '••••••••' : '' }}</span>
                          @if (item.fields[spec.name]) {
                            <button type="button" class="dude-chip dude-chip-off" [attr.data-testid]="'dvault-reveal-' + spec.name" (click)="store.reveal(spec.name)">Reveal</button>
                          }
                        } @else {
                          <span class="whitespace-pre-wrap break-words" [attr.data-testid]="'dvault-field-' + spec.name">{{ item.fields[spec.name] ?? '' }}</span>
                          @if (spec.secret) {
                            <button type="button" class="dude-chip dude-chip-off" (click)="store.hide()">Hide</button>
                          }
                        }
                        @if (spec.copy && item.fields[spec.name]) {
                          <button type="button" class="dude-chip dude-chip-off" [attr.data-testid]="'dvault-copy-' + spec.name" (click)="store.copy(item.id, spec.name, spec.label)">Copy</button>
                        }
                      </dd>
                    }
                  </dl>
                  @if (files; as files) {
                    <app-savesphere-vault-files class="mt-3 block" [port]="files.port" [openSink]="files.openSink" [itemId]="item.id" [readOnly]="item.trashedAt !== null"
                      (activity)="store.noteActivity()" (failed)="store.refreshStatus()" />
                  }
                </article>
              } @else {
                <p class="text-ui text-text-muted">Choose an item, or add a secure note.</p>
              }
            </div>
          </div>
        }
      </div>
    </section>
  `,
})
export class DesktopVaultPage {
  protected readonly store = inject(DesktopVaultStore);
  protected readonly files = filesOf(inject(PLATFORM_BRIDGE).get()?.savesphereVault);
  protected readonly typeLabels = VAULT_TYPE_LABELS;
  protected readonly noBridge = DESKTOP_VAULT_UNAVAILABLE_TEXT;
  protected readonly rowText = itemRowText;
  protected readonly specs = (type: keyof typeof VAULT_FIELD_SPECS) => VAULT_FIELD_SPECS[type];
  protected readonly idle = computed(() => {
    const remaining = this.store.remainingMs();
    return remaining === null ? null : idleNote(remaining);
  });
  protected readonly unavailableText = computed(() => DESKTOP_VAULT_UNAVAILABLE_SENTENCES[this.store.status()?.unavailableReason ?? ''] ?? DESKTOP_VAULT_UNAVAILABLE_TEXT);

  constructor() {
    void this.store.start();
    inject(DestroyRef).onDestroy(() => this.store.leave());
  }

  protected waitText(ms: number): string {
    return ms >= 60_000 ? `${Math.ceil(ms / 60_000)} minute${ms > 60_000 ? 's' : ''}` : `${Math.ceil(ms / 1000)} seconds`;
  }

  protected async submitPassword(event: Event, input: HTMLInputElement): Promise<void> {
    event.preventDefault();
    const password = input.value;
    // Never kept: the field is emptied before the call, and the value goes only as the argument.
    input.value = '';
    if (password.length === 0) return;
    await this.store.unlock(password);
  }

  protected newNote(): void { this.store.startCreate(); }

  protected async submitNote(event: Event, title: HTMLInputElement, body: HTMLTextAreaElement): Promise<void> {
    event.preventDefault();
    await this.store.saveNote({ title: title.value, body: body.value });
  }
}
