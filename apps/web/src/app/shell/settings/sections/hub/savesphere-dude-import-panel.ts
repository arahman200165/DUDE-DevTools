import { Component, DestroyRef, computed, inject, signal, viewChild, type ElementRef } from '@angular/core';
import { SAVESPHERE_IMPORT_ACTION, SAVESPHERE_IMPORT_CONSEQUENCE_CLASS, SAVESPHERE_IMPORT_VAULT_CONSEQUENCE_CLASS, type SaveSphereImportJob, type SaveSphereImportMode } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import { DESKTOP_OWNER_ERROR } from '../../../../core/hub/desktop-savesphere-transfer';
import { UPLOAD_MAX_SIZE } from '../../../../core/savesphere/savesphere-upload';
import { VaultOperationUnlock } from '../../../../core/savesphere/vault-operation-unlock';
import { SaveSphereVaultUnlock } from '../../../savesphere/vault/savesphere-vault-unlock/savesphere-vault-unlock';
import {
  DUDE_PREVIEW_TTL_MS, checkDudeImportChoice, dudeImportFailureWords, sortByNewest, toDudeImportPreviewView, toImportJobView, type DudeImportPreviewView,
} from '../../../../core/savesphere/savesphere-dude-format';
import { uploadPercent } from '../../../../core/savesphere/savesphere-import';
import { SaveSphereConnectionState } from './savesphere-connection-state';
import { SAVESPHERE_POLL_MS } from './savesphere-poll';
import { PasswordField } from '../../../../shared/components/password-field/password-field';

/**
 * Settings > SaveSphere > Import and export > Import a DUDE-DevTools package (32-SS3, Milestone 913; PD-203: the screen 32-SS2 did not build, over the Milestone 886 routes). The owner uploads a package made by the export
 * above (or by another DUDE-DevTools Hub); the Hub VERIFIES it (checksums, paths, structure) and answers a preview with counts, what this library already holds, which modes are allowed and whether it carries a vault.
 * Two steps (the Destructive-Action Contract, classes `database-write` and `filesystem-write`, plus `secret-management` with a vault): choosing the file and "Upload and review" only verify and send nothing
 * into the library; only "Start the import" in the review starts it, once, with that review's single-use token and the SAME upload. The Hub always asks for the password. A vault in the package is imported
 * only with its passphrase (never stored: read from the input at the confirm click and cleared at once) or left out.
 * Importing it needs an open vault: a locked one is unlocked here and locked again when the import ends or the review is dropped. A package that fails verification is refused with a closed reason, never shown raw.
 */
@Component({
  selector: 'app-savesphere-dude-import-panel',
  imports: [PasswordField, SaveSphereConnectionState, SaveSphereVaultUnlock],
  template: `
    @if (supported) {
      <section data-setting class="flex flex-col gap-3" data-testid="dude-import" aria-labelledby="dude-import-h">
        <h3 id="dude-import-h" class="text-ui-sm font-semibold text-text">Import a DUDE-DevTools package</h3>
        <p class="text-ui text-text-muted">Restore or merge a package made by "Export to the DUDE-DevTools format". The package is checked first and you review what it holds before anything is imported.</p>
        <div role="status" aria-live="polite" class="text-ui text-text" data-testid="dude-import-live">{{ announce() }}</div>
        @if (error()) { <p class="text-ui text-error" role="alert" data-testid="dude-import-error">{{ error() }}</p> }
        @if (needsUnlock()) { <app-savesphere-vault-unlock [claim]="claim" (unlocked)="needsUnlock.set(false)" (cancelled)="setVault('skip')" /> }
        @if (vaultJob()) { <p class="text-ui-sm text-text-muted" data-testid="dude-import-stay">Stay on this page until the import is finished: leaving it locks the vault.</p> }

        @if (!preview()) {
          <div class="flex flex-col gap-1">
            @if (picksNatively) {
              <div class="flex flex-wrap items-center gap-2 text-ui text-text">
                <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="dude-import-pick" [disabled]="busy()" (click)="pick()">Choose package file...</button>
                @if (picked(); as p) { <span class="break-all text-text-muted" data-testid="dude-import-picked">{{ p.name }}</span> }
              </div>
            } @else {
              <label class="flex flex-col gap-1 text-ui text-text" for="dude-import-file">Package file
                <input id="dude-import-file" type="file" class="text-ui text-text" data-testid="dude-import-file" accept=".gz,.tgz" [disabled]="busy()" (change)="onFile($any($event.target).files?.[0] ?? null)" />
              </label>
            }
            <div class="flex flex-wrap items-center gap-2">
              <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="dude-import-review" [disabled]="busy() || (file() === null && picked() === null && !uploadId())" (click)="review()">
                {{ uploadId() && file() === null && picked() === null ? 'Review again' : 'Upload and review' }}
              </button>
              @if (busy() && uploading()) { <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="dude-import-stop" (click)="stopUpload()">Stop uploading</button> }
            </div>
            @if (uploading()) {
              <label class="flex flex-col gap-1 text-ui-sm text-text-muted">Uploading
                <progress class="h-2 w-64 max-w-full accent-accent" max="100" [attr.value]="uploadPct()" data-testid="dude-import-progress"></progress>
              </label>
            }
          </div>
        } @else {
          @if (preview(); as pv) {
            <div class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" data-testid="dude-import-preview">
              <h4 class="text-ui font-semibold text-text">What the package holds</h4>
              <p class="text-ui text-text-muted" data-testid="dude-import-nothing">The package passed its checks. Nothing has been imported yet.</p>
              <p class="text-ui text-text-muted">{{ pv.made }} {{ pv.size }}</p>
              <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-ui">
                @for (row of pv.counts; track row.key) { <dt class="text-text-muted">{{ row.label }}</dt><dd class="text-text" [attr.data-testid]="'dude-import-count-' + row.key">{{ row.value }}</dd> }
              </dl>
              <p class="text-ui text-text-muted" data-testid="dude-import-library">{{ pv.library }}</p>
              @if (pv.conflicts) { <p class="text-ui text-warning" role="status" data-testid="dude-import-conflicts"><span aria-hidden="true">! </span>{{ pv.conflicts }}</p> }
              @if (pv.running) { <p class="text-ui text-warning" role="status"><span aria-hidden="true">! </span>An import is already running. Wait for it to finish.</p> }
              <fieldset class="flex flex-col gap-1" [disabled]="starting()">
                <legend class="text-ui text-text">How should it be imported?</legend>
                @for (m of pv.modes; track m.mode) {
                  <label class="flex items-start gap-2 text-ui" [class.opacity-60]="!m.allowed">
                    <input type="radio" name="dude-import-mode" class="mt-1" [value]="m.mode" [checked]="mode() === m.mode" [disabled]="!m.allowed" (change)="mode.set(m.mode)" [attr.data-testid]="'dude-import-mode-' + m.mode" />
                    <span class="flex flex-col"><span class="text-text">{{ m.label }}{{ m.allowed ? '' : ' (not possible now)' }}</span><span class="text-ui-sm text-text-muted">{{ m.description }}</span></span>
                  </label>
                }
              </fieldset>
              @if (pv.vault === 'present') {
                <fieldset class="flex flex-col gap-1" [disabled]="starting()" data-testid="dude-import-vault">
                  <legend class="text-ui text-text">The package holds a vault with {{ pv.vaultItems }} item{{ pv.vaultItems === 1 ? '' : 's' }}</legend>
                  <label class="flex items-center gap-2 text-ui text-text"><input type="radio" name="dude-import-vault" [checked]="vault() === 'skip'" (change)="setVault('skip')" data-testid="dude-import-vault-skip" /> Leave the vault out</label>
                  <label class="flex items-center gap-2 text-ui text-text"><input type="radio" name="dude-import-vault" [checked]="vault() === 'include'" (change)="setVault('include')" data-testid="dude-import-vault-include" /> Import it with its passphrase</label>
                  @if (vault() === 'include') {
                    <div class="flex flex-col gap-1 text-ui text-text">
                      <label for="dude-import-pass">Passphrase it was exported with</label>
                      <app-password-field label="passphrase">
                        <input #pass id="dude-import-pass" type="password" class="min-w-0 flex-1 rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="dude-import-pass" autocomplete="off" maxlength="1024" (input)="passEntered.set(pass.value.length > 0)" />
                      </app-password-field>
                    </div>
                  }
                </fieldset>
              }
              @if (problem(); as why) { <p class="text-ui-sm text-text-muted" data-testid="dude-import-problem">{{ why }}</p> }
              <div class="flex flex-wrap items-center gap-2">
                <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="dude-import-start" [disabled]="!canStart()" (click)="start()">Start the import</button>
                <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="dude-import-discard" [disabled]="starting()" (click)="discard()">Choose another package</button>
                <span class="text-ui-sm text-text-muted">This review is good for one minute. Importing asks for your password.</span>
              </div>
            </div>
          }
        }

        <div class="flex flex-col gap-1">
          <h4 class="text-ui font-semibold text-text">Past package imports</h4>
          @if (loaded() && jobs().length === 0) { <p class="text-ui text-text-muted" data-testid="dude-import-empty">No package imports yet.</p> }
          <ul class="flex flex-col gap-1" aria-label="Package imports">
            @for (job of jobs(); track job.id) {
              <li class="flex flex-col gap-1 rounded-sm border border-border bg-panel px-2 py-1 text-ui" data-testid="dude-import-row">
                <div class="flex flex-wrap items-center gap-2"><app-savesphere-connection-state [state]="job.state" /><span class="text-ui-sm text-text-muted">{{ job.mode }}, {{ job.size }}</span></div>
                <span class="text-ui-sm text-text-muted">{{ job.summary }}</span>
                @if (job.error) { <span class="text-ui-sm text-error" role="alert"><span aria-hidden="true">x </span>{{ job.error }}</span> }
              </li>
            }
          </ul>
        </div>
      </section>
    }
  `,
})
export class SaveSphereDudeImportPanel {
  private readonly admin = inject(HUB_ADMIN);
  private readonly pollMs = inject(SAVESPHERE_POLL_MS);

  protected readonly picksNatively = this.admin.pickImportPackage !== undefined && this.admin.uploadPickedImportPackage !== undefined;
  protected readonly supported = this.admin.previewDudeImport !== undefined && this.admin.startDudeImport !== undefined && (this.picksNatively || this.admin.uploadImportArchive !== undefined) && this.admin.listDudeImports !== undefined;
  /** Desktop: the file main holds for us. */
  protected readonly picked = signal<{ readonly handle: string; readonly name: string; readonly size: number } | null>(null);
  protected readonly action = SAVESPHERE_IMPORT_ACTION;
  protected readonly classes = SAVESPHERE_IMPORT_CONSEQUENCE_CLASS;
  protected readonly vaultClasses = SAVESPHERE_IMPORT_VAULT_CONSEQUENCE_CLASS;
  private readonly passInput = viewChild<ElementRef<HTMLInputElement>>('pass');
  protected readonly loaded = signal(false);
  protected readonly file = signal<File | null>(null);
  protected readonly uploadId = signal<string | null>(null);
  protected readonly uploading = signal(false);
  protected readonly uploadProgress = signal<{ receivedBytes: number; totalBytes: number } | null>(null);
  protected readonly busy = signal(false);
  protected readonly starting = signal(false);
  protected readonly preview = signal<DudeImportPreviewView | null>(null);
  protected readonly mode = signal<SaveSphereImportMode | null>(null);
  protected readonly vault = signal<'include' | 'skip'>('skip');
  protected readonly passEntered = signal(false);
  protected readonly announce = signal('');
  protected readonly error = signal('');
  protected readonly jobList = signal<readonly SaveSphereImportJob[]>([]);
  protected readonly expired = signal(false);
  protected readonly uploadPct = computed(() => uploadPercent(this.uploadProgress()));
  protected readonly jobs = computed(() => sortByNewest(this.jobList()).map(toImportJobView));
  private readonly check = computed(() => checkDudeImportChoice(this.preview(), { mode: this.mode(), vault: this.vault(), passphrase: this.passEntered() ? 'x' : '' }));
  protected readonly problem = computed(() => (this.expired() ? 'This review expired. Choose "Choose another package" and review again.' : this.check().ok || this.preview() === null ? '' : this.check().message));
  protected readonly claim = inject(VaultOperationUnlock).claim();
  protected readonly needsUnlock = signal(false);
  /** The running import that writes the vault; the vault stays open until it ends. */
  protected readonly vaultJob = signal<string | null>(null);
  protected readonly canStart = computed(() => this.check().ok && !this.expired() && !this.starting() && (this.vault() !== 'include' || this.claim.ready()));

  private token: string | null = null;
  private abort: AbortController | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      void this.claim.release();
      this.abort?.abort();
      if (this.pollTimer !== null) clearTimeout(this.pollTimer);
      if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
    });
    if (this.supported) void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.setJobs((await this.admin.listDudeImports?.())?.jobs ?? []);
    } catch (e) {
      this.error.set(this.words(e));
    } finally {
      this.loaded.set(true);
    }
  }

  private setJobs(jobs: readonly SaveSphereImportJob[]): void {
    this.jobList.set(jobs);
    const running = jobs.find((job) => job.status === 'running');
    if (running !== undefined && this.pollTimer === null && !this.destroyed) this.pollTimer = setTimeout(() => void this.poll(running.id), this.pollMs);
  }

  private async poll(id: string): Promise<void> {
    this.pollTimer = null;
    if (this.destroyed) return;
    try {
      const job = await this.admin.getDudeImport?.(id);
      if (job === undefined) return;
      if (job.id === this.vaultJob() && job.status !== 'running') {
        this.vaultJob.set(null);
        this.dropVault();
      }
      this.jobList.update((list) => (list.some((entry) => entry.id === job.id) ? list.map((entry) => (entry.id === job.id ? job : entry)) : [job, ...list]));
      if (job.status === 'running') this.pollTimer = setTimeout(() => void this.poll(id), this.pollMs);
      else this.announce.set(job.status === 'complete' ? 'The import is finished.' : 'The import failed.');
    } catch (e) {
      this.error.set(this.words(e));
      if (!this.destroyed) this.pollTimer = setTimeout(() => void this.poll(id), this.pollMs * 2);
    }
  }

  protected onFile(file: File | null): void {
    this.file.set(file);
    this.uploadId.set(null);
    this.error.set(file !== null && file.size > UPLOAD_MAX_SIZE ? 'That file is too large to upload.' : '');
    if (file !== null && file.size > UPLOAD_MAX_SIZE) this.file.set(null);
  }

  protected stopUpload(): void { this.abort?.abort(); }

  protected setVault(choice: 'include' | 'skip'): void {
    this.vault.set(choice);
    if (choice === 'include') void this.ensureVault();
    else this.dropVault();
  }

  private async ensureVault(): Promise<void> {
    const open = await this.claim.check();
    if (this.vault() === 'include' && !this.destroyed) this.needsUnlock.set(!open);
  }

  /** Lets the vault go, unless a running import still has to write it. */
  private dropVault(): void {
    this.needsUnlock.set(false);
    if (this.vaultJob() === null) void this.claim.release();
  }

  protected async pick(): Promise<void> {
    if (this.busy() || this.admin.pickImportPackage === undefined) return;
    this.error.set('');
    try {
      const chosen = await this.admin.pickImportPackage();
      if (chosen === null) return;
      this.picked.set(chosen);
      this.uploadId.set(null);
    } catch (e) {
      this.error.set(this.words(e));
    }
  }

  /** Step one: upload (resumable), then verify. Sends nothing into the library. */
  protected async review(): Promise<void> {
    if (this.busy() || this.admin.previewDudeImport === undefined) return;
    const file = this.file();
    const picked = this.picked();
    if (file === null && picked === null && this.uploadId() === null) return;
    this.busy.set(true);
    this.error.set('');
    try {
      let id = this.uploadId();
      if (file !== null || picked !== null) {
        this.uploading.set(true);
        this.uploadProgress.set({ receivedBytes: 0, totalBytes: file?.size ?? picked!.size });
        this.abort = new AbortController();
        this.announce.set('Uploading the package.');
        const options = { signal: this.abort.signal, onProgress: (progress: { receivedBytes: number; totalBytes: number }) => this.uploadProgress.set({ ...progress }) };
        const uploaded = picked !== null ? await this.admin.uploadPickedImportPackage!(picked.handle, options) : await this.admin.uploadImportArchive!(file!, options);
        id = uploaded.uploadId;
        this.uploadId.set(id);
        this.file.set(null);
        this.picked.set(null);
        this.uploading.set(false);
      }
      if (id === null) return;
      this.announce.set('Checking the package.');
      const response = await this.admin.previewDudeImport(id);
      const view = toDudeImportPreviewView(response);
      this.token = response.confirmToken;
      this.mode.set(view.defaultMode);
      this.vault.set('skip');
      this.dropVault();
      this.passEntered.set(false);
      this.expired.set(false);
      this.preview.set(view);
      if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
      this.expiryTimer = setTimeout(() => { this.expired.set(true); this.announce.set('The review expired. Review the package again.'); }, DUDE_PREVIEW_TTL_MS);
      this.announce.set('The package passed its checks. Review it below. Nothing has been imported yet.');
    } catch (e) {
      this.uploading.set(false);
      if (this.abort?.signal.aborted) this.announce.set(this.picksNatively ? 'Stopped. Upload and review again to continue.' : 'Stopped. Choosing the package again resumes the upload.');
      else this.error.set(this.words(e));
    } finally {
      this.uploadProgress.set(null);
      this.abort = null;
      this.busy.set(false);
    }
  }

  protected discard(): void {
    this.preview.set(null);
    this.token = null;
    this.file.set(null);
    this.picked.set(null);
    this.uploadId.set(null);
    this.expired.set(false);
    this.passEntered.set(false);
    this.vault.set('skip');
    this.dropVault();
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
  }

  /** Step two: the one call that imports. The passphrase is read from the input here and cleared in the same tick; a double click is one call. */
  protected async start(): Promise<void> {
    const token = this.token;
    const pv = this.preview();
    const uploadId = this.uploadId();
    const mode = this.mode();
    if (token === null || pv === null || uploadId === null || mode === null || !this.canStart() || this.admin.startDudeImport === undefined) return;
    const include = pv.vault === 'present' && this.vault() === 'include';
    const pass = this.passInput()?.nativeElement;
    const passphrase = include ? pass?.value ?? '' : '';
    if (pass) pass.value = '';
    this.passEntered.set(false);
    this.starting.set(true);
    this.error.set('');
    this.token = null;
    try {
      const job = await this.admin.startDudeImport({ uploadId, mode, confirmToken: token, ...(include ? { exportPassphrase: passphrase } : pv.vault === 'present' ? { skipVault: true } : {}) });
      if (include && job.status === 'running') this.vaultJob.set(job.id);
      this.discard();
      this.jobList.update((list) => [job, ...list.filter((entry) => entry.id !== job.id)]);
      if (this.pollTimer === null && job.status === 'running') this.pollTimer = setTimeout(() => void this.poll(job.id), this.pollMs);
      this.announce.set('The import started on the Hub. This list updates when it is finished.');
    } catch (e) {
      this.preview.set(null);
      this.dropVault();
      this.error.set(this.words(e));
    } finally {
      this.starting.set(false);
    }
  }

  private words(e: unknown): string {
    if (!(e instanceof HubAdminError)) return 'Something went wrong. Nothing was imported.';
    if (e.code === DESKTOP_OWNER_ERROR) return e.message;
    return dudeImportFailureWords(e.code, e.message);
  }
}
