import { Component, DestroyRef, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DESKTOP_VAULT_LOCK_NOTES, DESKTOP_VAULT_UNAVAILABLE_SENTENCES, DESKTOP_VAULT_UNAVAILABLE_TEXT, DesktopVaultStore } from '../../../core/savesphere/desktop-vault/desktop-vault.store';
import { VAULT_FIELD_SPECS, VAULT_TYPE_LABELS, idleNote, itemRowText } from '../../../core/savesphere/savesphere-vault';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { Disclosure } from '../../../shared/components/disclosure/disclosure';
import { PasswordField } from '../../../shared/components/password-field/password-field';
import { DesktopVaultItemFiles } from './desktop-vault-item-files';
import { DesktopVaultRevisions } from './desktop-vault-revisions';
import { DesktopVaultSearch } from './desktop-vault-search';

/**
 * `/savesphere/vault` on the desktop app (32-SS5, Milestone 1043, PD-261, PD-264): a small lazy page over `window.dude.savesphereVault`. Unlock with the owner password (never persisted: the field is cleared at submit),
 * a list of titles (and the vault's trash, with Restore) that exists only after unlock and only in this page's memory, the open item with masked secrets (Reveal for 30 seconds), a plain secure note to create or edit, the item's encrypted files (add, download, delete; Milestone 1088), search and earlier revisions (Milestone 1105), Copy through the timed-clear clipboard
 * guard, Lock now and the idle countdown. Online only: offline, not connected or without the agent it says the vault is unavailable and offers nothing. There is no palette command, shortcut or Home panel for any of
 * it, and nothing here reaches search, Ask or the Copilot. Hub web has the full vault page (create, recovery key, rotate, destroy); a vault token cannot do those, so this page does not offer them.
 */
@Component({
  selector: 'app-desktop-vault-page',
  imports: [DesktopVaultItemFiles, Disclosure, DesktopVaultRevisions, DesktopVaultSearch, PasswordField, RouterLink, StatusGlyph],
  template: `
    <section class="flex h-full flex-col" aria-labelledby="dvault-title" data-testid="desktop-vault"
      (keydown)="store.userActivity()" (input)="store.userActivity()" (pointerdown)="store.userActivity()">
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
        <app-disclosure class="mt-0.5 block" label="About the vault" summary="encrypted on your Hub, nothing saved on this device">
          <p class="text-ui-xs text-text-muted">Encrypted on your Hub. This device holds what you open in memory only, for as long as the vault stays unlocked; nothing is saved to disk, synced or indexed.</p>
        </app-disclosure>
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
          @if (store.error(); as error) {
            <div class="m-3 flex flex-col items-start gap-2">
              <p class="flex items-start gap-1.5 text-ui text-error" role="alert" data-testid="dvault-error"><app-status-glyph class="mt-0.5" kind="error" /><span>{{ error.message }}</span></p>
              <button type="button" class="dude-chip dude-chip-off" (click)="store.refreshStatus()">Try again</button>
            </div>
          } @else {
            <p class="m-3 text-ui text-text-muted" role="status">Checking the vault…</p>
          }
        } @else if (store.state() === 'unavailable') {
          <div class="m-3 flex flex-col items-start gap-2">
            <p class="flex items-start gap-1.5 text-ui text-text" data-testid="dvault-unavailable"><app-status-glyph class="mt-0.5" kind="info" /><span>{{ unavailableText() }}</span></p>
            <button type="button" class="dude-chip dude-chip-off" data-testid="dvault-retry" (click)="store.refreshStatus()">Try again</button>
          </div>
        } @else if (store.state() !== 'unlocked') {
          <section class="m-3 max-w-xl" aria-labelledby="dvault-state-title">
            <h2 id="dvault-state-title" class="text-sm font-semibold text-text">The vault is locked</h2>
            @if (lockNote(); as note) {
              <p class="mt-1 flex items-start gap-1.5 text-ui text-text" data-testid="dvault-lock-note"><app-status-glyph class="mt-0.5" kind="info" /><span>{{ note }}</span></p>
            }
            <form class="mt-2 flex flex-col items-start gap-1" (submit)="submitPassword($event, passwordInput)" data-testid="dvault-unlock-form">
              <label class="text-ui text-text" for="dvault-password">Owner password</label>
              <app-password-field class="w-full max-w-md">
                <input #passwordInput id="dvault-password" type="password" autocomplete="off" spellcheck="false" data-testid="dvault-password" class="dude-input block w-full" />
              </app-password-field>
              @if (store.error(); as error) {
                <p class="flex items-start gap-1.5 text-ui text-error" role="alert" data-testid="dvault-error"><app-status-glyph class="mt-0.5" kind="error" /><span>{{ error.message }}</span></p>
              }
              @if (store.retryRemainingMs(); as wait) {
                <p class="text-ui-xs text-text-muted">Try again in about {{ waitText(wait) }}.</p>
              }
              <button type="submit" class="mt-1 rounded-sm bg-accent px-2 py-1 text-ui font-semibold text-on-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" data-testid="dvault-unlock" [disabled]="store.busy() === 'unlock'">
                {{ store.busy() === 'unlock' ? 'Unlocking…' : 'Unlock the vault' }}
              </button>
            </form>
          </section>
        } @else {
          <div class="flex h-full min-h-0 flex-col md:flex-row">
            <nav class="flex max-h-72 shrink-0 flex-col border-b border-border md:max-h-none md:w-80 md:border-b-0 md:border-r" aria-label="Vault items">
              <div class="flex flex-col gap-1.5 border-b border-border p-2">
                <div class="flex flex-wrap items-center justify-between gap-1.5">
                  <div class="flex items-center gap-1.5">
                    <button type="button" class="dude-chip" [class]="store.view() === 'items' ? 'dude-chip-on' : 'dude-chip-off'" [attr.aria-pressed]="store.view() === 'items'" (click)="store.setView('items')">Items</button>
                    <button type="button" class="dude-chip" [class]="store.view() === 'trash' ? 'dude-chip-on' : 'dude-chip-off'" [attr.aria-pressed]="store.view() === 'trash'" data-testid="dvault-view-trash" (click)="store.setView('trash')">Trash</button>
                  </div>
                  @if (store.view() === 'items') {
                    <button type="button" class="dude-chip dude-chip-on" data-testid="dvault-new" (click)="newNote()">New secure note</button>
                  }
                </div>
                @if (store.view() === 'items') {
                  @defer (on immediate) {
                    <app-desktop-vault-search />
                  }
                }
                <span class="text-ui-xs text-text-muted">{{ rows().length }} {{ rows().length === 1 ? 'item' : 'items' }}</span>
              </div>
              <ul class="min-h-0 flex-1 overflow-y-auto" data-testid="dvault-list" aria-label="Vault items">
                @for (item of rows(); track item.id) {
                  <li>
                    <button type="button" class="flex w-full flex-col items-start gap-0.5 border-b border-border px-3 py-1.5 text-left text-ui hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      [class.bg-panel-elevated]="store.selected()?.id === item.id" [attr.aria-current]="store.selected()?.id === item.id ? 'true' : null" (click)="store.open(item.id)">
                      <span class="w-full truncate font-semibold text-text">{{ rowText(item) }}</span>
                      <span class="text-ui-xs text-text-muted">{{ typeLabels[item.type] }}</span>
                    </button>
                  </li>
                } @empty {
                  <li class="px-3 py-2 text-ui text-text-muted">{{ emptyText() }}</li>
                }
              </ul>
            </nav>
            <div class="min-w-0 flex-1 overflow-y-auto p-3">
              @if (store.error(); as error) {
                <p class="mb-2 flex items-start gap-1.5 text-ui text-error" role="alert" data-testid="dvault-error"><app-status-glyph class="mt-0.5" kind="error" /><span>{{ error.message }}</span></p>
              }
              @if (store.editor().mode !== 'closed') {
                <form class="flex flex-col gap-2" (submit)="submitNote($event, titleInput, bodyInput)" data-testid="dvault-note-form" autocomplete="off">
                  <h2 class="text-sm font-semibold text-text">{{ store.editor().mode === 'create' ? 'New secure note' : 'Edit secure note' }}</h2>
                  <div>
                    <label class="text-ui text-text" for="dvault-title-input">Title</label>
                    <input #titleInput id="dvault-title-input" type="text" maxlength="200" autocomplete="off" [value]="store.editor().mode === 'edit' ? (store.selected()?.title ?? '') : ''"
                      class="dude-input mt-0.5 block w-full" data-testid="dvault-title-input" />
                  </div>
                  <div>
                    <label class="text-ui text-text" for="dvault-body-input">Note</label>
                    <textarea #bodyInput id="dvault-body-input" rows="10" autocomplete="off" spellcheck="false" [value]="store.editor().mode === 'edit' ? (store.selected()?.fields['body'] ?? '') : ''"
                      class="dude-input mt-0.5 block min-h-40 w-full font-mono" data-testid="dvault-body-input"></textarea>
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    <button type="submit" class="rounded-sm bg-accent px-2 py-1 text-ui font-semibold text-on-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" data-testid="dvault-save" [disabled]="store.busy() === 'save'">Save</button>
                    <button type="button" class="dude-chip dude-chip-off" (click)="store.cancelEdit()">Cancel</button>
                  </div>
                </form>
              } @else if (store.selected(); as item) {
                <article class="flex flex-col gap-2" aria-labelledby="dvault-item-title" data-testid="dvault-item">
                  <header class="flex flex-wrap items-center gap-2">
                    <h2 id="dvault-item-title" class="min-w-0 flex-1 truncate text-sm font-semibold text-text">{{ rowText(item) }}</h2>
                    <span class="text-ui-xs text-text-muted">{{ typeLabels[item.type] }}, revision {{ item.revision }}</span>
                  </header>
                  <div class="flex flex-wrap items-center gap-2">
                    @if (item.trashedAt === null) {
                      @if (item.type === 'secure-note') {
                        <button type="button" class="dude-chip dude-chip-on" data-testid="dvault-edit" (click)="store.startEdit()">Edit</button>
                      }
                      <button type="button" class="dude-chip dude-chip-off" data-testid="dvault-trash" (click)="store.trash(item.id)">Move to vault trash</button>
                    } @else {
                      <button type="button" class="dude-chip dude-chip-on" data-testid="dvault-restore" [disabled]="store.busy() !== null" (click)="store.restore(item.id)">Restore</button>
                    }
                    <button type="button" class="dude-chip dude-chip-off" (click)="store.closeItem()">Close</button>
                  </div>
                  @if (item.type !== 'secure-note') {
                    <p class="text-ui-xs text-text-muted">Credentials and ID records are edited on the Hub in a browser. Here they can be viewed and copied.</p>
                  }
                  <dl class="grid grid-cols-[auto_1fr] items-start gap-x-3 gap-y-1.5 text-ui">
                    @for (spec of specs(item.type); track spec.name) {
                      <dt class="pt-0.5 text-text-muted">{{ spec.label }}</dt>
                      <dd class="flex min-w-0 flex-wrap items-start gap-2 text-text">
                        @if (spec.secret && store.revealed() !== spec.name) {
                          <span class="font-mono" aria-label="Hidden">{{ item.fields[spec.name] ? '••••••••' : '' }}</span>
                          @if (item.fields[spec.name]) {
                            <button type="button" class="dude-chip dude-chip-off" [attr.data-testid]="'dvault-reveal-' + spec.name" (click)="store.reveal(spec.name)">Reveal<span class="sr-only"> {{ spec.label.toLowerCase() }}</span></button>
                          }
                        } @else {
                          <span class="min-w-0 whitespace-pre-wrap break-words" [class.font-mono]="spec.secret" [attr.data-testid]="'dvault-field-' + spec.name">{{ item.fields[spec.name] ?? '' }}</span>
                          @if (spec.secret) {
                            <button type="button" class="dude-chip dude-chip-off" (click)="store.hide()">Hide<span class="sr-only"> {{ spec.label.toLowerCase() }}</span></button>
                          }
                        }
                        @if (spec.copy && item.fields[spec.name]) {
                          <button type="button" class="dude-chip dude-chip-on" [attr.data-testid]="'dvault-copy-' + spec.name" (click)="store.copy(item.id, spec.name, spec.label)">Copy<span class="sr-only"> {{ spec.label.toLowerCase() }}</span></button>
                        }
                      </dd>
                    }
                  </dl>
                  @defer (on immediate) {
                    <app-desktop-vault-item-files [itemId]="item.id" [readOnly]="item.trashedAt !== null" (activity)="store.noteActivity()" (failed)="store.refreshStatus()" />
                    <app-desktop-vault-revisions class="block border-t border-border pt-2" [itemId]="item.id" [revision]="item.revision" [readOnly]="item.trashedAt !== null" />
                  }
                </article>
              } @else {
                <p class="text-ui text-text-muted">{{ store.view() === 'trash' ? 'Select a trashed item to restore it.' : 'Select an item to open it, or add a secure note.' }}</p>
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
  protected readonly typeLabels = VAULT_TYPE_LABELS;
  protected readonly noBridge = DESKTOP_VAULT_UNAVAILABLE_TEXT;
  protected readonly rowText = itemRowText;
  protected readonly specs = (type: keyof typeof VAULT_FIELD_SPECS) => VAULT_FIELD_SPECS[type];
  protected readonly rows = computed(() => this.store.searchHits() ?? this.store.items());
  /** Why it locked, in words on screen (never content). */
  protected readonly lockNote = computed(() => {
    const reason = this.store.status()?.lastLock;
    return reason ? (DESKTOP_VAULT_LOCK_NOTES[reason] ?? null) : null;
  });
  protected readonly emptyText = computed(() =>
    this.store.searchHits() !== null ? 'Nothing matches that search.' : this.store.view() === 'trash' ? 'The vault trash is empty.' : 'The vault is empty.',
  );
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
