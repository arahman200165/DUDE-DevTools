import { Component, DestroyRef, computed, inject, signal, effect, untracked } from '@angular/core';
import { SAVESPHERE_EXPORT_ACTION, SAVESPHERE_EXPORT_CONSEQUENCE_CLASS, SAVESPHERE_EXPORT_PASSPHRASE_MAX, SAVESPHERE_EXPORT_VAULT_CONSEQUENCE_CLASS, type SaveSphereExportJob } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import { DESKTOP_OWNER_ERROR } from '../../../../core/hub/desktop-savesphere-transfer';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { VaultOperationUnlock } from '../../../../core/savesphere/vault-operation-unlock';
import { SaveSphereVaultUnlock } from '../../../savesphere/vault/savesphere-vault-unlock/savesphere-vault-unlock';
import {
  DUDE_PREVIEW_TTL_MS, EXPORT_HISTORY_NOTE, EXPORT_NOTHING_YET, EXPORT_PASSPHRASE_WARNING, EXPORT_REFUSAL_WORDS, checkExportPassphrase, sortByNewest, toExportJobView, toExportPreviewView, type ExportPreviewView,
} from '../../../../core/savesphere/savesphere-dude-format';
import { SaveSphereConnectionState } from './savesphere-connection-state';
import { SAVESPHERE_POLL_MS } from './savesphere-poll';
import { PasswordField } from '../../../../shared/components/password-field/password-field';

/**
 * Settings > SaveSphere > Import and export > Export to the DUDE-DevTools format (32-SS3, Milestone 913; PD-203: the screen 32-SS2 did not build, over the Milestone 885 routes). The Hub exports the whole library
 * or one notebook (Milestone 1087; never with the vault). On a desktop the same screen runs over the owner bridge and saves the package through a native dialog. Two steps (the Destructive-Action
 * Contract, classes `database-write` and `filesystem-write`, plus `secret-management` with the vault): "Review the export" only asks the Hub for counts and a single-use 60-second token; only "Build the
 * package" in that review starts it, once, with that token and the SAME choice. Including the vault needs an unlocked vault (unlocked here if need
 * be, and locked again when the package is built or the choice is dropped), a passphrase typed twice and the owner's password (the adapter prompts). The
 * passphrase is never in a signal: only a valid/invalid flag is, the value is read from the inputs at the confirm click and the inputs are cleared at once. The package is downloaded by the browser itself.
 */
@Component({
  selector: 'app-savesphere-dude-export-panel',
  imports: [PasswordField, SaveSphereConnectionState, SaveSphereVaultUnlock],
  template: `
    @if (supported) {
      <section data-setting class="flex flex-col gap-3" data-testid="dude-export" aria-labelledby="dude-export-h">
        <h3 id="dude-export-h" class="text-ui-sm font-semibold text-text">Export to the DUDE-DevTools format</h3>
        <p class="text-ui text-text-muted">Download your whole library, or one notebook, as a package: a Markdown file per item, every note's exact state, every original file and a checksummed manifest. {{ historyNote }}</p>
        <div role="status" aria-live="polite" class="text-ui text-text" data-testid="dude-export-live">{{ announce() }}</div>
        @if (error()) { <p class="text-ui text-error" role="alert" data-testid="dude-export-error">{{ error() }}</p> }
        @if (needsUnlock()) { <app-savesphere-vault-unlock [claim]="claim" (unlocked)="onUnlocked()" (cancelled)="setIncludeVault(false)" /> }
        @if (vaultJob()) { <p class="text-ui-sm text-text-muted" data-testid="dude-export-stay">Stay on this page until the package is built: leaving it locks the vault.</p> }

        @if (!preview()) {
          <div class="flex flex-col gap-1">
            @if (notebooks().length > 0) {
              <label class="flex flex-wrap items-center gap-2 text-ui text-text">
                What to export
                <select class="rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="dude-export-notebook" [disabled]="busy()" (change)="setNotebook($any($event.target).value)">
                  <option value="" [selected]="notebookId() === ''">Whole library</option>
                  @for (n of notebooks(); track n.id) { <option [value]="n.id" [selected]="notebookId() === n.id">Notebook: {{ n.name }}</option> }
                </select>
              </label>
            }
            @if (notebookId()) { <p class="text-ui-sm text-text-muted" data-testid="dude-export-notebook-note">A notebook export holds that notebook only: no views or saved searches, and never the vault.</p> }
            <label class="flex items-center gap-2 text-ui text-text">
              <input type="checkbox" data-testid="dude-export-vault" [checked]="includeVault()" [disabled]="busy() || notebookId() !== ''" (change)="setIncludeVault($any($event.target).checked)" />
              Include the vault (sealed with a passphrase you choose)
            </label>
            <div><button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="dude-export-review" [disabled]="busy()" (click)="review()">Review the export</button></div>
          </div>
        } @else {
          @if (preview(); as pv) {
            <div class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" data-testid="dude-export-preview">
              <h4 class="text-ui font-semibold text-text">What will be exported</h4>
              @if (notebookName()) { <p class="text-ui text-text" data-testid="dude-export-scope">Only the notebook "{{ notebookName() }}".</p> }
              <p class="text-ui text-text-muted" data-testid="dude-export-nothing">{{ nothingYet }}</p>
              <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-ui">
                @for (row of pv.counts; track row.key) { <dt class="text-text-muted">{{ row.label }}</dt><dd class="text-text" [attr.data-testid]="'dude-export-count-' + row.key">{{ row.value }}</dd> }
              </dl>
              <p class="text-ui text-text-muted">{{ pv.size }} {{ pv.originals }}</p>
              <p class="text-ui text-text-muted" data-testid="dude-export-vault-line">{{ pv.vaultLine }}</p>
              @if (pv.blocked) { <p class="text-ui text-warning" role="status" data-testid="dude-export-blocked"><span aria-hidden="true">! </span>{{ pv.blocked }}</p> }
              @if (includeVault() && pv.vaultChoice !== 'available') { <p class="text-ui text-warning" role="status" data-testid="dude-export-vault-unavailable"><span aria-hidden="true">! </span>The vault cannot be included now. Change your choice, or unlock it and review again.</p> }
              @if (includeVault() && pv.vaultChoice === 'available') {
                <div class="flex flex-col gap-1" data-testid="dude-export-passphrase-box">
                  <div class="flex flex-col gap-1 text-ui text-text">
                    <label for="dude-export-pass">Passphrase for the vault</label>
                    <app-password-field label="passphrase">
                      <input #pass id="dude-export-pass" type="password" class="min-w-0 flex-1 rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="dude-export-pass" autocomplete="off" [attr.maxlength]="passMax" (input)="onPassphrase(pass.value, again.value)" />
                    </app-password-field>
                  </div>
                  <div class="flex flex-col gap-1 text-ui text-text">
                    <label for="dude-export-pass2">Type it again</label>
                    <app-password-field label="confirmation passphrase">
                      <input #again id="dude-export-pass2" type="password" class="min-w-0 flex-1 rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="dude-export-pass2" autocomplete="off" [attr.maxlength]="passMax" (input)="onPassphrase(pass.value, again.value)" />
                    </app-password-field>
                  </div>
                  <p class="text-ui-sm text-text-muted">{{ passphraseWarning }}</p>
                  @if (passphraseProblem()) { <p class="text-ui-sm text-text-muted" data-testid="dude-export-pass-problem">{{ passphraseProblem() }}</p> }
                  <div class="flex flex-wrap gap-2">
                    <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="dude-export-start" [disabled]="!canStart()" (click)="start(pass, again)">Build the package</button>
                    <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="dude-export-change" (click)="discard(pass, again)">Change the choice</button>
                  </div>
                </div>
              } @else {
                <div class="flex flex-wrap gap-2">
                  <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="dude-export-start" [disabled]="!canStart()" (click)="start()">Build the package</button>
                  <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="dude-export-change" (click)="discard()">Change the choice</button>
                </div>
              }
              <p class="text-ui-sm text-text-muted">This review is good for one minute. {{ includeVault() ? 'Including the vault asks for your password.' : '' }}</p>
            </div>
          }
        }

        <div class="flex flex-col gap-1">
          <h4 class="text-ui font-semibold text-text">Packages on the Hub</h4>
          @if (loaded() && jobs().length === 0) { <p class="text-ui text-text-muted" data-testid="dude-export-empty">No packages yet.</p> }
          <ul class="flex flex-col gap-1" aria-label="Export packages">
            @for (job of jobs(); track job.id) {
              <li class="flex flex-col gap-1 rounded-sm border border-border bg-panel px-2 py-1 text-ui" data-testid="dude-export-row">
                <div class="flex flex-wrap items-center gap-2">
                  <app-savesphere-connection-state [state]="job.state" />
                  <span class="text-ui-sm text-text-muted">{{ job.when }}</span>
                  @if (job.size) { <span class="text-ui-sm text-text-muted">{{ job.size }}</span> }
                  @if (job.includesVault) { <span class="text-ui-sm text-text-muted">Includes the vault</span> }
                </div>
                <span class="text-ui-sm text-text-muted">{{ job.summary }} {{ job.expires }}</span>
                @if (job.error) { <span class="text-ui-sm text-error" role="alert"><span aria-hidden="true">x </span>{{ job.error }}</span> }
                @if (job.sha256) { <span class="break-all text-ui-sm text-text-muted">SHA-256 <code class="font-mono">{{ job.sha256 }}</code></span> }
                <div class="flex flex-wrap gap-2">
                  @if (job.downloadHref) {
                    @if (savesToDisk) {
                      <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="dude-export-save" [disabled]="saving() !== null" (click)="savePackage(job.id)">Save to this PC...</button>
                    } @else {
                      <a class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="dude-export-download" [href]="job.downloadHref" [attr.download]="job.fileName || null">Download</a>
                    }
                  }
                  @if (saving() === job.id) {
                    <progress class="h-2 w-48 max-w-full self-center accent-accent" max="100" [attr.value]="savePct()" aria-label="Saving the package" data-testid="dude-export-progress"></progress>
                    <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="dude-export-save-stop" (click)="stopSaving()">Stop saving</button>
                  }
                  @if (job.canDelete && deleting() !== job.id) { <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="dude-export-delete" (click)="deleting.set(job.id)">Delete...</button> }
                </div>
                @if (deleting() === job.id) {
                  <div class="flex flex-col gap-1 rounded-sm border border-warning p-2" data-testid="dude-export-delete-preview">
                    <p class="text-ui text-text">Delete this package from the Hub? The file is removed and cannot be downloaded again. Your library is not changed. Nothing has been deleted yet.</p>
                    <div class="flex gap-2">
                      <button type="button" class="rounded-sm border border-error px-3 py-1 text-ui text-error hover:bg-panel-elevated disabled:opacity-50" data-testid="dude-export-delete-apply" [disabled]="deletingBusy()" (click)="deletePackage(job.id)">Delete package</button>
                      <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="dude-export-delete-cancel" (click)="deleting.set(null)">Keep it</button>
                    </div>
                  </div>
                }
              </li>
            }
          </ul>
        </div>
      </section>
    }
  `,
})
export class SaveSphereDudeExportPanel {
  private readonly admin = inject(HUB_ADMIN);
  private readonly saveSphere = inject(SAVESPHERE);
  protected readonly savesToDisk = this.admin.saveDudeExport !== undefined;
  protected readonly notebooks = signal<readonly { readonly id: string; readonly name: string }[]>([]);
  protected readonly notebookId = signal('');
  protected readonly notebookName = computed(() => this.notebooks().find((n) => n.id === this.notebookId())?.name ?? '');
  protected readonly saving = signal<string | null>(null);
  protected readonly savePct = signal(0);
  private saveAbort: AbortController | null = null;
  private readonly pollMs = inject(SAVESPHERE_POLL_MS);

  protected readonly supported = this.admin.previewDudeExport !== undefined && this.admin.startDudeExport !== undefined && this.admin.listDudeExports !== undefined;
  protected readonly action = SAVESPHERE_EXPORT_ACTION;
  protected readonly classes = SAVESPHERE_EXPORT_CONSEQUENCE_CLASS;
  protected readonly vaultClasses = SAVESPHERE_EXPORT_VAULT_CONSEQUENCE_CLASS;
  protected readonly passMax = SAVESPHERE_EXPORT_PASSPHRASE_MAX;
  protected readonly nothingYet = EXPORT_NOTHING_YET;
  protected readonly historyNote = EXPORT_HISTORY_NOTE;
  protected readonly passphraseWarning = EXPORT_PASSPHRASE_WARNING;
  protected readonly loaded = signal(false);
  protected readonly includeVault = signal(false);
  protected readonly preview = signal<ExportPreviewView | null>(null);
  protected readonly busy = signal(false);
  protected readonly starting = signal(false);
  protected readonly announce = signal('');
  protected readonly error = signal('');
  protected readonly jobList = signal<readonly SaveSphereExportJob[]>([]);
  protected readonly deleting = signal<string | null>(null);
  protected readonly deletingBusy = signal(false);
  protected readonly passphraseOk = signal(false);
  protected readonly passphraseProblem = signal('');
  protected readonly jobs = computed(() => sortByNewest(this.jobList()).map(toExportJobView));
  protected readonly canStart = computed(() => {
    const pv = this.preview();
    if (pv === null || pv.blocked !== null || this.starting() || this.expired()) return false;
    if (!this.includeVault()) return true;
    return pv.vaultChoice === 'available' && this.passphraseOk();
  });

  protected readonly claim = inject(VaultOperationUnlock).claim();
  protected readonly needsUnlock = signal(false);
  /** The running export that reads the vault; the vault stays open until it ends. */
  protected readonly vaultJob = signal<string | null>(null);

  private token: string | null = null;
  private readonly expired = signal(false);
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      void this.claim.release();
      this.saveAbort?.abort();
      if (this.pollTimer !== null) clearTimeout(this.pollTimer);
      if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
    });
    if (this.supported) {
      void this.load();
      // Not once: on a desktop the replica becomes available after start-up, and its contents change with each sync.
      effect(() => {
        const available = this.saveSphere.available;
        this.saveSphere.replica?.status();
        if (available) untracked(() => void this.loadNotebooks());
      });
    }
  }

  /** Without the list (no replica on this desktop, Hub unreachable) only the whole library is offered. */
  private async loadNotebooks(): Promise<void> {
    try {
      const { collections } = await this.saveSphere.listCollections();
      this.notebooks.set(collections.filter((c) => c.kind === 'notebook' && c.trashedAt === null).map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)));
    } catch {
      this.notebooks.set([]);
    }
  }

  protected setNotebook(id: string): void {
    this.notebookId.set(id);
    if (id !== '') {
      this.includeVault.set(false);
      this.dropVault();
    }
    this.preview.set(null);
    this.token = null;
  }

  /** Lets the vault go, unless a running export still has to read it. */
  private dropVault(): void {
    this.needsUnlock.set(false);
    if (this.vaultJob() === null) void this.claim.release();
  }

  private async ensureVault(): Promise<void> {
    const open = await this.claim.check();
    if (this.includeVault() && !this.destroyed) this.needsUnlock.set(!open);
  }

  protected async onUnlocked(): Promise<void> {
    this.needsUnlock.set(false);
    if (this.preview() !== null) await this.review();
  }

  protected stopSaving(): void { this.saveAbort?.abort(); }

  protected async savePackage(id: string): Promise<void> {
    if (this.saving() !== null || this.admin.saveDudeExport === undefined) return;
    const abort = new AbortController();
    this.saveAbort = abort;
    this.saving.set(id);
    this.savePct.set(0);
    this.error.set('');
    try {
      const saved = await this.admin.saveDudeExport(id, { signal: abort.signal, onProgress: (p) => this.savePct.set(p.totalBytes > 0 ? Math.floor((p.receivedBytes / p.totalBytes) * 100) : 0) });
      if (saved !== null) this.announce.set('The package was saved.');
    } catch (e) {
      if (abort.signal.aborted) this.announce.set('Stopped. Nothing was saved.');
      else this.error.set(this.words(e));
    } finally {
      this.saveAbort = null;
      this.saving.set(null);
    }
  }

  private async load(): Promise<void> {
    try {
      this.setJobs((await this.admin.listDudeExports?.())?.jobs ?? []);
    } catch (e) {
      this.error.set(this.words(e));
    } finally {
      this.loaded.set(true);
    }
  }

  private setJobs(jobs: readonly SaveSphereExportJob[]): void {
    this.jobList.set(jobs);
    const running = jobs.find((job) => job.status === 'running');
    if (running !== undefined && this.pollTimer === null && !this.destroyed) this.pollTimer = setTimeout(() => void this.poll(running.id), this.pollMs);
  }

  private async poll(id: string): Promise<void> {
    this.pollTimer = null;
    if (this.destroyed) return;
    try {
      const job = await this.admin.getDudeExport?.(id);
      if (job === undefined) return;
      if (job.id === this.vaultJob() && job.status !== 'running') {
        this.vaultJob.set(null);
        this.dropVault();
      }
      this.jobList.update((list) => (list.some((entry) => entry.id === job.id) ? list.map((entry) => (entry.id === job.id ? job : entry)) : [job, ...list]));
      if (job.status === 'running') this.pollTimer = setTimeout(() => void this.poll(id), this.pollMs);
      else this.announce.set(job.status === 'complete' ? 'The package is ready to download.' : 'The export failed.');
    } catch (e) {
      this.error.set(this.words(e));
      if (!this.destroyed) this.pollTimer = setTimeout(() => void this.poll(id), this.pollMs * 2);
    }
  }

  protected setIncludeVault(on: boolean): void {
    this.includeVault.set(on);
    this.preview.set(null);
    this.token = null;
    if (on) void this.ensureVault();
    else this.dropVault();
  }

  /** Step one: counts and a token; nothing is written. */
  protected async review(): Promise<void> {
    if (this.busy() || this.admin.previewDudeExport === undefined) return;
    this.busy.set(true);
    this.error.set('');
    try {
      if (this.includeVault()) await this.ensureVault();
      const choice = this.choice();
      const response = await this.admin.previewDudeExport(Object.keys(choice).length > 0 ? choice : undefined);
      this.token = response.confirmToken;
      this.expired.set(false);
      this.preview.set(toExportPreviewView(response));
      this.passphraseOk.set(false);
      this.passphraseProblem.set('');
      if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
      this.expiryTimer = setTimeout(() => { this.expired.set(true); this.announce.set('The review expired. Review the export again.'); }, DUDE_PREVIEW_TTL_MS);
      this.announce.set('Review the export below. Nothing has been written yet.');
    } catch (e) {
      this.dropVault();
      this.error.set(this.words(e));
    } finally {
      this.busy.set(false);
    }
  }

  /** The one choice the preview and the start both send. */
  private choice(): { includeVault?: boolean; notebookId?: string } {
    return { ...(this.includeVault() ? { includeVault: true } : {}), ...(this.notebookId() !== '' ? { notebookId: this.notebookId() } : {}) };
  }

  protected onPassphrase(passphrase: string, confirmation: string): void {
    if (passphrase === '' && confirmation === '') { this.passphraseOk.set(false); this.passphraseProblem.set(''); return; }
    const check = checkExportPassphrase(passphrase, confirmation);
    this.passphraseOk.set(check.ok);
    this.passphraseProblem.set(check.ok ? '' : check.message);
  }

  protected discard(pass?: HTMLInputElement, again?: HTMLInputElement): void {
    if (pass) pass.value = '';
    if (again) again.value = '';
    this.preview.set(null);
    this.token = null;
    this.passphraseOk.set(false);
    this.passphraseProblem.set('');
    this.dropVault();
  }

  /** Step two: the one call that builds the package. The inputs are cleared in the same tick; the guard is set before the await, so a double click is one call. */
  protected async start(pass?: HTMLInputElement, again?: HTMLInputElement): Promise<void> {
    const token = this.token;
    if (token === null || !this.canStart() || this.admin.startDudeExport === undefined) return;
    const includeVault = this.includeVault();
    const passphrase = includeVault ? pass?.value ?? '' : '';
    if (pass) pass.value = '';
    if (again) again.value = '';
    this.starting.set(true);
    this.error.set('');
    this.token = null;
    this.passphraseOk.set(false);
    try {
      const job = await this.admin.startDudeExport({ confirmToken: token, ...this.choice(), ...(includeVault ? { exportPassphrase: passphrase } : {}) });
      this.preview.set(null);
      if (includeVault && job.status === 'running') this.vaultJob.set(job.id);
      else if (includeVault) this.dropVault();
      this.jobList.update((list) => [job, ...list.filter((entry) => entry.id !== job.id)]);
      if (this.pollTimer === null && job.status === 'running') this.pollTimer = setTimeout(() => void this.poll(job.id), this.pollMs);
      this.announce.set('The export started. It is built on the Hub; this list updates when it is ready.');
    } catch (e) {
      this.preview.set(null);
      this.dropVault();
      this.error.set(this.words(e));
    } finally {
      this.starting.set(false);
    }
  }

  protected async deletePackage(id: string): Promise<void> {
    if (this.deletingBusy() || this.admin.deleteDudeExport === undefined) return;
    this.deletingBusy.set(true);
    try {
      await this.admin.deleteDudeExport(id);
      this.jobList.update((list) => list.filter((job) => job.id !== id));
      this.announce.set('The package was deleted.');
    } catch (e) {
      this.error.set(this.words(e));
    } finally {
      this.deleting.set(null);
      this.deletingBusy.set(false);
    }
  }

  private words(e: unknown): string {
    if (!(e instanceof HubAdminError)) return 'Something went wrong. Nothing was changed.';
    if (e.code === DESKTOP_OWNER_ERROR) return e.message;
    return EXPORT_REFUSAL_WORDS[e.code] ?? (e.code === 'conflict' ? 'An export is already running, or you keep the most packages allowed.' : 'The Hub refused that request. Nothing was changed.');
  }
}
