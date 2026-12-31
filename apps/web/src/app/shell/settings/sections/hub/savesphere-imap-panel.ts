import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import type { ImapConnection, ImapConnectionsResponse, ImapCreateRequest, ImapFolder } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import {
  EMPTY_IMAP_LINK_FORM, IMAP_APP_PASSWORD_NOTE, IMAP_PASSWORD_CLEARED_NOTE, IMAP_PASSWORD_SHAPE_MESSAGE, IMAP_READ_ONLY_NOTE, IMAP_SECURITY_OPTIONS, IMAP_SELF_SIGNED_NOTE, MAIL_CONNECTION_REMOVE_ACTION,
  REMOVE_IMAP_CONSEQUENCES, defaultImapPort, imapErrorWords, imapPasswordShape, isImapSecurity, pollOutcomeWords, toImapConnectionView, toImapDetails, validateImapFolder, validateImapHost, validateImapPort,
  validateImapUsername, type ImapLinkForm, type ImapPasswordShape,
} from '../../../../core/savesphere/savesphere-mail-connections';
import { SaveSphereConnectionState } from './savesphere-connection-state';
import { PasswordField } from '../../../../shared/components/password-field/password-field';

interface FolderEdit {
  readonly id: string;
  readonly current: string;
  readonly folders: readonly ImapFolder[] | null;
  readonly truncated: boolean;
  readonly folder: string;
  readonly includeExisting: boolean;
  readonly failed: boolean;
}

type Details = Omit<ImapCreateRequest, 'password'>;

/**
 * Settings > SaveSphere > IMAP mailbox (32-SS3, Milestone 909; PD-192) over the IMAP connector. Hub web only: nothing renders where the port has no IMAP methods.
 *
 * - **Linking.** Host, port, security (TLS or STARTTLS: there is no plaintext choice), user name, an optional folder (empty is the Inbox) and the app password. The Hub tests the login and the folder BEFORE it
 *   stores anything and answers with a closed reason, which this panel words (the server's own text is never shown). Relinking the same host, port and user name replaces the password.
 * - **The app password is write-only.** It exists only as the value of one `type=password` input with autocomplete off. No signal, form object, storage key, URL, log line or text holds it: its SHAPE is
 *   the only thing kept (to enable the button); the click reads it, clears the input in the same tick and it exists afterwards only inside the request the adapter is sending. A failed link therefore asks
 *   for it again.
 * - **Folder.** "Change folder" lists the mailbox's folders (a picker, with a text fallback if listing fails) and says whether to also save what is already there; the Hub tests the folder first.
 * - **Self-signed.** An opt-in for a server on your own network, shown on the connection as a warning and recorded in the audit as a yes/no.
 * - **Removing (Destructive-Action Contract; `secret-management`).** Two steps, client-side: "Remove..." only shows what will happen, only "Remove connection" in that preview calls the Hub, once.
 * - Each state is a word plus a glyph and colour; each error is a fixed sentence by closed code; results go to a polite live region.
 */
@Component({
  selector: 'app-savesphere-imap-panel',
  imports: [PasswordField, SaveSphereConnectionState],
  template: `
    @if (supported) {
      <section data-setting class="flex flex-col gap-2" data-testid="imap" aria-labelledby="imap-h">
        <h3 id="imap-h" class="text-ui-sm font-semibold text-text">IMAP mailbox</h3>
        <p class="text-ui text-text-muted">Watch one folder of any mailbox that speaks IMAP (Fastmail, iCloud, Gmail or Outlook.com with an app password, your own server). {{ readOnlyNote }}</p>

        @if (loadError()) { <p class="text-ui text-error" role="alert" data-testid="imap-load-error">{{ loadError() }}</p> }
        @if (response(); as r) {
          <p class="text-ui-sm text-text-muted" data-testid="imap-limits">Checked every {{ r.pollIntervalMinutes }} minutes, or when you press Poll now. Up to {{ r.maxConnections }} mailboxes.</p>
        }

        <ul class="flex flex-col gap-2" aria-label="Linked IMAP mailboxes" data-testid="imap-list">
          @for (c of views(); track c.view.id) {
            <li class="flex flex-col gap-1 rounded-sm border border-border bg-panel p-2" data-testid="imap-row" [attr.data-id]="c.view.id">
              <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span class="text-ui font-semibold text-text" data-testid="imap-account">{{ c.view.account }}</span>
                <span class="text-ui text-text-muted" data-testid="imap-server">{{ c.view.server }}</span>
                <app-savesphere-connection-state [state]="c.view.state" />
              </div>
              <p class="text-ui text-text-muted" data-testid="imap-folder">Folder: {{ c.view.folder }}. Last checked {{ c.view.lastChecked }}.</p>
              <p class="text-ui-sm text-text-muted">{{ c.view.counts }}</p>
              @if (c.view.selfSigned) { <p class="text-ui-sm text-text-muted" data-testid="imap-self-signed-note">The server certificate is not verified for this mailbox (you allowed a self-signed one).</p> }
              @if (c.view.error; as problem) {
                <p class="rounded-sm border border-error p-1 text-ui text-error" data-testid="imap-row-error">Problem: {{ problem }}</p>
              }

              @if (folderEdit(); as f) {
                @if (f.id === c.view.id) {
                  <form class="flex flex-col gap-2 rounded-sm border border-border bg-bg p-2" data-testid="imap-folder-form" (submit)="$event.preventDefault(); saveFolder()">
                    @if (f.folders === null) {
                      <p class="text-ui text-text-muted" data-testid="imap-folders-loading">Loading your folders…</p>
                    } @else if (f.failed || f.folders.length === 0) {
                      <label class="flex flex-col gap-1 text-ui text-text" for="imap-folder-text">Folder name
                        <input id="imap-folder-text" type="text" class="rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="imap-folder-text" autocomplete="off" spellcheck="false"
                          [value]="f.folder" [attr.aria-invalid]="folderProblem() ? 'true' : null" (input)="setEditFolder($any($event.target).value)" />
                      </label>
                      @if (f.failed) { <p class="text-ui text-error" data-testid="imap-folders-error">Your folders could not be listed. Type the folder name instead.</p> }
                    } @else {
                      <label class="flex flex-col gap-1 text-ui text-text" for="imap-folder-select">Folder
                        <select id="imap-folder-select" class="rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="imap-folder-select" (change)="setEditFolder($any($event.target).value)">
                          @for (o of folderOptions(); track o.path) { <option [value]="o.path" [selected]="o.path === f.folder">{{ o.label }}</option> }
                        </select>
                      </label>
                      @if (f.truncated) { <p class="text-ui-sm text-text-muted">Only the first folders are listed. A folder not shown here can be typed when linking.</p> }
                    }
                    @if (folderProblem(); as problem) { <p class="text-ui-sm text-text-muted" data-testid="imap-folder-problem">{{ problem }}</p> }
                    <label class="flex items-start gap-2 text-ui text-text">
                      <input type="checkbox" class="mt-0.5 accent-accent" data-testid="imap-folder-existing" [checked]="f.includeExisting" (change)="setEditExisting($any($event.target).checked)" />
                      <span>Also save the mail already in that folder (otherwise only mail that arrives from now on)</span>
                    </label>
                    <div class="flex flex-wrap gap-2">
                      <button type="submit" class="rounded-sm border border-accent px-2 py-0.5 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="imap-folder-save" [disabled]="busy() || folderProblem() !== null || f.folder.trim() === ''">Save folder</button>
                      <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="imap-folder-cancel" (click)="folderEdit.set(null)">Cancel</button>
                    </div>
                  </form>
                }
              }

              <div class="flex flex-wrap gap-2">
                <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="imap-toggle" [disabled]="busy()" (click)="toggle(c.view.id, !c.view.enabled)">{{ c.view.toggleLabel }}</button>
                <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="imap-poll" [disabled]="busy() || !c.view.enabled" (click)="poll(c.view.id)">Poll now</button>
                <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="imap-change-folder" [disabled]="busy()" (click)="openFolder(c.raw)">Change folder</button>
                <button type="button" class="rounded-sm border border-error px-2 py-0.5 text-ui text-error hover:bg-error/10 disabled:opacity-50" data-testid="imap-remove" [attr.aria-label]="'Remove ' + c.view.account" [disabled]="busy()" (click)="previewRemove(c.view.id)">Remove…</button>
              </div>
              @if (removing() === c.view.id) {
                <div role="alertdialog" aria-labelledby="imap-remove-h" class="flex flex-col gap-2 rounded-sm border border-error bg-bg p-2" data-testid="imap-remove-preview">
                  <h4 id="imap-remove-h" class="text-ui font-semibold text-text">Remove {{ c.view.account }}?</h4>
                  <p class="text-ui text-text-muted">Nothing has been changed yet. Removing will do the following:</p>
                  <ul class="flex list-disc flex-col gap-0.5 pl-4 text-ui text-text">
                    @for (line of consequences; track line) { <li data-testid="imap-remove-line">{{ line }}</li> }
                  </ul>
                  <div class="flex flex-wrap gap-2">
                    <button type="button" class="rounded-sm border border-error px-3 py-1 text-ui font-semibold text-error hover:bg-error/10 disabled:opacity-50" data-testid="imap-remove-apply" [disabled]="busy()" (click)="confirmRemove(c.view.id)">Remove connection</button>
                    <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="imap-remove-cancel" [disabled]="busy()" (click)="removing.set(null)">Keep it</button>
                  </div>
                </div>
              }
            </li>
          }
        </ul>
        @if (loaded() && views().length === 0) { <p class="text-ui text-text-muted" data-testid="imap-empty">No IMAP mailbox is linked yet.</p> }

        <form class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" data-testid="imap-link-form" aria-labelledby="imap-link-h" autocomplete="off" (submit)="$event.preventDefault(); link()">
          <h4 id="imap-link-h" class="text-ui font-semibold text-text">Link an IMAP mailbox</h4>
          <label class="flex flex-col gap-1 text-ui text-text" for="imap-host">Server
            <input id="imap-host" type="text" class="rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text" data-testid="imap-host" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="imap.example.com"
              [value]="form().host" [attr.aria-invalid]="hostProblem() ? 'true' : null" (input)="setField('host', $any($event.target).value)" />
          </label>
          @if (hostProblem(); as problem) { <p class="text-ui-sm text-text-muted" data-testid="imap-host-problem">{{ problem }}</p> }
          <div class="flex flex-wrap gap-2">
            <label class="flex flex-col gap-1 text-ui text-text" for="imap-security">Security
              <select id="imap-security" class="rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="imap-security" (change)="setSecurity($any($event.target).value)">
                @for (o of securities; track o.value) { <option [value]="o.value" [selected]="form().security === o.value">{{ o.label }}</option> }
              </select>
            </label>
            <label class="flex flex-col gap-1 text-ui text-text" for="imap-port">Port
              <input id="imap-port" type="text" inputmode="numeric" class="w-24 rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text" data-testid="imap-port" autocomplete="off" spellcheck="false"
                [value]="form().port" [attr.aria-invalid]="portProblem() ? 'true' : null" (input)="setField('port', $any($event.target).value)" />
            </label>
          </div>
          @if (portProblem(); as problem) { <p class="text-ui-sm text-text-muted" data-testid="imap-port-problem">{{ problem }}</p> }
          <label class="flex flex-col gap-1 text-ui text-text" for="imap-username">User name
            <input id="imap-username" type="text" class="rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="imap-username" autocomplete="off" spellcheck="false" autocapitalize="off"
              [value]="form().username" [attr.aria-invalid]="usernameProblem() ? 'true' : null" (input)="setField('username', $any($event.target).value)" />
          </label>
          @if (usernameProblem(); as problem) { <p class="text-ui-sm text-text-muted" data-testid="imap-username-problem">{{ problem }}</p> }
          <div class="flex flex-col gap-1 text-ui text-text">
            <label for="imap-password">App password</label>
            <app-password-field label="app password">
              <input #password id="imap-password" type="password" class="min-w-0 flex-1 rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text" data-testid="imap-password" autocomplete="off" spellcheck="false" autocapitalize="off"
                [attr.aria-invalid]="passwordShape() === 'invalid' ? 'true' : null" aria-describedby="imap-password-help" (input)="onPasswordInput()" />
            </app-password-field>
          </div>
          <p id="imap-password-help" class="text-ui-sm text-text-muted">{{ appPasswordNote }} {{ passwordClearedNote }}</p>
          @if (passwordShape() === 'invalid') { <p class="text-ui-sm text-text-muted" data-testid="imap-password-problem">{{ passwordMessage }}</p> }
          <label class="flex flex-col gap-1 text-ui text-text" for="imap-link-folder">Folder (optional; leave empty to watch your Inbox)
            <input id="imap-link-folder" type="text" class="rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="imap-link-folder" autocomplete="off" spellcheck="false"
              [value]="form().folder" [attr.aria-invalid]="folderLinkProblem() ? 'true' : null" (input)="setField('folder', $any($event.target).value)" />
          </label>
          @if (folderLinkProblem(); as problem) { <p class="text-ui-sm text-text-muted" data-testid="imap-link-folder-problem">{{ problem }}</p> }
          <label class="flex items-start gap-2 text-ui text-text">
            <input type="checkbox" class="mt-0.5 accent-accent" data-testid="imap-link-existing" [checked]="form().includeExisting" (change)="setField('includeExisting', $any($event.target).checked)" />
            <span>Also save the mail already in the folder (otherwise only mail that arrives from now on)</span>
          </label>
          <div class="flex flex-col gap-0.5">
            <label class="flex items-start gap-2 text-ui text-text">
              <input type="checkbox" class="mt-0.5 accent-accent" data-testid="imap-link-self-signed" [checked]="form().allowSelfSigned" (change)="setField('allowSelfSigned', $any($event.target).checked)" />
              <span>Accept a self-signed certificate (a server on my own network)</span>
            </label>
            <p class="pl-6 text-ui-sm text-text-muted">{{ selfSignedNote }}</p>
          </div>
          <div>
            <button type="submit" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="imap-link" [disabled]="!canLink()">Link this mailbox</button>
          </div>
          @if (full()) { <p class="text-ui-sm text-text-muted" data-testid="imap-full">The Hub holds at most {{ response()?.maxConnections }} IMAP mailboxes. Remove one to link another.</p> }
        </form>

        <div aria-live="polite" role="status" class="flex flex-col gap-1" data-testid="imap-status">
          @if (notice()) { <p class="text-ui text-success" data-testid="imap-notice">{{ notice() }}</p> }
          @if (error()) { <p class="text-ui text-error" data-testid="imap-error">{{ error() }}</p> }
        </div>
      </section>
    }
  `,
})
export class SaveSphereImapPanel {
  private readonly admin = inject(HUB_ADMIN);
  private readonly passwordInput = viewChild<ElementRef<HTMLInputElement>>('password');

  protected readonly supported = this.admin.listImapConnections !== undefined && this.admin.createImapConnection !== undefined;
  protected readonly readOnlyNote = IMAP_READ_ONLY_NOTE;
  protected readonly appPasswordNote = IMAP_APP_PASSWORD_NOTE;
  protected readonly passwordClearedNote = IMAP_PASSWORD_CLEARED_NOTE;
  protected readonly passwordMessage = IMAP_PASSWORD_SHAPE_MESSAGE;
  protected readonly selfSignedNote = IMAP_SELF_SIGNED_NOTE;
  protected readonly securities = IMAP_SECURITY_OPTIONS;
  protected readonly consequences = REMOVE_IMAP_CONSEQUENCES;
  /** The Destructive-Action Contract tag of removing a connection, for the boundary spec and the gate. */
  protected readonly removeAction = MAIL_CONNECTION_REMOVE_ACTION;

  protected readonly response = signal<ImapConnectionsResponse | null>(null);
  protected readonly loaded = signal(false);
  protected readonly loadError = signal('');
  protected readonly busy = signal(false);
  protected readonly notice = signal('');
  protected readonly error = signal('');
  protected readonly removing = signal<string | null>(null);
  protected readonly folderEdit = signal<FolderEdit | null>(null);
  protected readonly form = signal<ImapLinkForm>(EMPTY_IMAP_LINK_FORM);
  /** Only the SHAPE of the password is kept (to enable the button); the value never leaves the input until the click. */
  protected readonly passwordShape = signal<ImapPasswordShape>('empty');

  protected readonly views = computed(() => (this.response()?.connections ?? []).map((raw) => ({ raw, view: toImapConnectionView(raw) })));
  protected readonly full = computed(() => { const r = this.response(); return r !== null && r.connections.length >= r.maxConnections; });
  protected readonly hostProblem = computed(() => (this.form().host.trim() === '' ? null : validateImapHost(this.form().host)));
  protected readonly portProblem = computed(() => validateImapPort(this.form().port));
  protected readonly usernameProblem = computed(() => (this.form().username.trim() === '' ? null : validateImapUsername(this.form().username)));
  protected readonly folderLinkProblem = computed(() => validateImapFolder(this.form().folder));
  protected readonly canLink = computed(() => this.response() !== null && !this.full() && !this.busy() && this.passwordShape() === 'ok' && toImapDetails(this.form()).ok);
  protected readonly folderProblem = computed(() => { const f = this.folderEdit(); return f === null ? null : validateImapFolder(f.folder); });
  protected readonly folderOptions = computed(() => {
    const f = this.folderEdit();
    if (f === null) return [];
    const options = (f.folders ?? []).map((o) => ({ path: o.path, label: o.specialUse === null ? o.path : `${o.path} (${o.specialUse.replace(/\\/g, '').toLowerCase()})` }));
    if (!options.some((o) => o.path === f.current)) options.unshift({ path: f.current, label: f.current });
    return options;
  });

  constructor() {
    if (this.supported) void this.load();
  }

  protected async load(): Promise<void> {
    try {
      this.response.set(await this.admin.listImapConnections!());
      this.loadError.set('');
    } catch (e) {
      this.loadError.set(imapErrorWords(e instanceof HubAdminError ? e.code : '', ''));
    } finally {
      this.loaded.set(true);
    }
  }

  private async act(doing: string, run: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.notice.set('');
    this.error.set('');
    try {
      await run();
    } catch (e) {
      this.error.set(imapErrorWords(e instanceof HubAdminError ? e.code : '', doing));
      if (e instanceof HubAdminError && e.code === 'not-found') await this.load();
    } finally {
      this.busy.set(false);
    }
  }

  protected setField(field: keyof ImapLinkForm, value: string | boolean): void {
    this.form.update((f) => ({ ...f, [field]: value }));
  }

  /** Changing the security moves the port to that mode's usual one, unless the owner typed a different port. */
  protected setSecurity(value: string): void {
    if (!isImapSecurity(value)) return;
    this.form.update((f) => ({ ...f, security: value, port: f.port === String(defaultImapPort(f.security)) ? String(defaultImapPort(value)) : f.port }));
  }

  protected onPasswordInput(): void {
    this.passwordShape.set(imapPasswordShape(this.passwordInput()?.nativeElement.value ?? ''));
  }

  /** Links (or relinks) a mailbox. The password is read here, cleared in the same tick and exists afterwards only inside the request the adapter is sending. */
  protected async link(): Promise<void> {
    const input = this.passwordInput()?.nativeElement;
    if (input === undefined || this.busy() || this.full() || this.admin.createImapConnection === undefined) return;
    const built = toImapDetails(this.form());
    if (!built.ok) {
      this.error.set(built.message);
      return;
    }
    const password = input.value;
    if (imapPasswordShape(password) !== 'ok') {
      this.error.set(IMAP_PASSWORD_SHAPE_MESSAGE);
      return;
    }
    const details: Details = built.details;
    const request: ImapCreateRequest = { ...details, password };
    input.value = '';
    this.passwordShape.set('empty');
    await this.act('Type the app password again to retry.', async () => {
      // The Hub asks for the owner's password (step-up) before it answers; the adapter prompts and retries with this same request.
      await this.admin.createImapConnection!(request);
      this.notice.set('Mailbox linked. The folder is checked every few minutes, or press Poll now.');
      this.form.update((f) => ({ ...EMPTY_IMAP_LINK_FORM, security: f.security, port: f.port }));
      await this.load();
    });
  }

  protected toggle(id: string, enabled: boolean): Promise<void> {
    return this.act('Try again.', async () => {
      await this.admin.setImapEnabled!(id, enabled);
      this.notice.set(enabled ? 'Resumed. The mailbox is checked again every few minutes.' : 'Paused. Nothing is checked until you resume.');
      await this.load();
    });
  }

  protected poll(id: string): Promise<void> {
    return this.act('Try again.', async () => {
      const result = await this.admin.pollImapConnection!(id);
      const counts = result.counts;
      this.notice.set(`${pollOutcomeWords(result.outcome)}${counts === null ? '' : ` ${counts.captured} saved, ${counts.duplicates} already saved.`}`);
      await this.load();
    });
  }

  /** Opens the folder editor and lists the mailbox's folders for the picker. A failed listing leaves a text field usable. */
  protected async openFolder(c: ImapConnection): Promise<void> {
    this.removing.set(null);
    this.folderEdit.set({ id: c.id, current: c.folder, folders: null, truncated: false, folder: c.folder, includeExisting: false, failed: false });
    try {
      const listed = await this.admin.listImapFolders!(c.id);
      if (this.folderEdit()?.id === c.id) this.folderEdit.update((f) => (f === null ? f : { ...f, folders: listed.folders, truncated: listed.truncated }));
    } catch {
      if (this.folderEdit()?.id === c.id) this.folderEdit.update((f) => (f === null ? f : { ...f, folders: [], failed: true }));
    }
  }

  protected setEditFolder(value: string): void {
    this.folderEdit.update((f) => (f === null ? f : { ...f, folder: value }));
  }

  protected setEditExisting(value: boolean): void {
    this.folderEdit.update((f) => (f === null ? f : { ...f, includeExisting: value }));
  }

  protected saveFolder(): Promise<void> {
    const f = this.folderEdit();
    if (f === null || this.folderProblem() !== null || f.folder.trim() === '') return Promise.resolve();
    return this.act('Try again.', async () => {
      await this.admin.setImapFolder!(f.id, { folder: f.folder.trim(), includeExisting: f.includeExisting });
      this.folderEdit.set(null);
      this.notice.set('Folder changed. The next check starts from the new folder.');
      await this.load();
    });
  }

  /** Step one of removal: only shows what will happen. */
  protected previewRemove(id: string): void {
    this.folderEdit.set(null);
    this.removing.set(id);
  }

  /** Step two: the one call that removes the connection. */
  protected confirmRemove(id: string): Promise<void> {
    if (this.removing() !== id) return Promise.resolve();
    return this.act('Try again.', async () => {
      await this.admin.removeImapConnection!(id);
      this.removing.set(null);
      this.notice.set('Removed and the stored app password is deleted. Revoke the app password in your provider\'s account page too if you want it gone there.');
      await this.load();
    });
  }
}
