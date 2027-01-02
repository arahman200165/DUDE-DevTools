import { Component, OnDestroy, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import type { DesktopHubBackupDestination, DesktopHubMaintenanceStatus, DesktopHubServiceState, DesktopProvisionRequest, DesktopProvisionResultMap } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { BackupFolderChoice } from './backup-folder-choice';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import { HUB_ADMIN_UNAVAILABLE, HubAdminError, type ProvisionProgress } from '../../../../core/hub/hub-admin.port';
import { PasswordField } from '../../../../shared/components/password-field/password-field';
import { relativeTime } from './hub-format';
import {
  BUSY_TEXT, EXPIRED_NOTICE, MAINTENANCE_CONFIRMATION_MS, SERVICE_TEXT, bytesText, isExpired, isSessionGone, maintenanceErrorText, outcomeText, type PreviewStep,
} from './hub-maintenance-state';
import { BACKUP_INTERVALS, DEFAULT_BACKUP_INTERVAL_HOURS, MIN_BACKUP_PASSPHRASE_LENGTH, passphraseProblem, sessionClosedText } from './hub-provisioning-wizard-state';

type Phase = 'closed' | 'opening' | 'open';
type Results = DesktopProvisionResultMap;

/** The one outstanding confirmation. The app holds its token; the owner never sees or copies it. */
type Pending = { readonly at: number; readonly destination: string | null } & (
  | { readonly step: 'maint-remove-preview'; readonly data: Results['maint-remove-preview'] }
  | { readonly step: 'maint-prune-preview'; readonly data: Results['maint-prune-preview'] }
  | { readonly step: 'maint-passphrase-preview'; readonly data: Results['maint-passphrase-preview'] }
  | { readonly step: 'maint-cleanup-preview'; readonly data: Results['maint-cleanup-preview'] }
  | { readonly step: 'maint-stop-preview'; readonly data: Results['maint-stop-preview'] }
);

const BUTTON = 'rounded-sm border border-accent px-2 py-0.5 text-ui text-accent hover:bg-accent/10 disabled:opacity-50';
const QUIET = 'rounded-sm border border-border px-2 py-0.5 text-ui text-text-muted hover:bg-panel-elevated disabled:opacity-50';
const DANGER = 'rounded-sm border border-error px-2 py-0.5 text-ui text-error hover:bg-panel-elevated disabled:opacity-50';
const INPUT = 'w-full max-w-sm rounded-sm border border-border bg-panel px-2 py-0.5 text-text';

/**
 * Desktop only (Milestone 1118): day-to-day maintenance of the Hub installed on this computer, without a command line. It uses the same elevated session as the
 * setup wizard (one Windows prompt); starting a stopped service is its own elevated command. Nothing runs from rendering. Every destructive step (remove a
 * backup folder, remove old backups, change the passphrase, delete unused files, stop the Hub) is a preview followed by an explicit confirm button, never a
 * form submit or a key. A passphrase lives only in a signal here and is cleared as it is sent.
 */
@Component({
  selector: 'app-hub-maintenance',
  imports: [PasswordField],
  template: `
    @if (visible()) {
      <section data-setting class="flex flex-col gap-3" data-testid="hub-maintenance" aria-labelledby="maintenance-heading" (keydown.escape)="dismiss()">
        <div class="flex flex-wrap items-center gap-3">
          <h3 id="maintenance-heading" class="text-ui-sm font-semibold text-text">Hub maintenance</h3>
          <span class="text-ui text-text-muted" data-testid="service-state">Hub on this computer: <span [class]="service() === 'running' ? 'font-semibold text-success' : 'font-semibold text-warning'">{{ serviceText() }}</span></span>
        </div>

        @if (service() === 'stopped') {
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" [class]="button" data-testid="service-start" [disabled]="busy() !== null" (click)="startService()">Start the Hub</button>
            <span class="text-ui text-text-muted">Windows asks for administrator permission.</span>
          </div>
        }

        @switch (phase()) {
          @case ('closed') {
            <p class="text-ui text-text-muted">Backups, the Hub service, unused files and blocked addresses. Windows asks for administrator permission once.</p>
            @if (service() !== 'stopped') { <div><button type="button" [class]="button" data-testid="maintenance-open" [disabled]="busy() !== null" (click)="open()">Manage this Hub</button></div> }
          }
          @case ('opening') { <p class="text-ui text-text-muted" role="status">Waiting for the Windows administrator prompt…</p> }
          @case ('open') {
            @if (service() !== 'stopped') {
              <div class="flex flex-wrap gap-2">
                <button type="button" [class]="quiet" data-testid="maintenance-refresh" [disabled]="busy() !== null" (click)="refresh()">Refresh</button>
                <button type="button" [class]="quiet" data-testid="service-restart" [disabled]="busy() !== null" (click)="restart()">Restart the Hub</button>
                <button type="button" [class]="quiet" data-testid="service-stop" [disabled]="busy() !== null" (click)="preview('maint-stop-preview')">Stop the Hub…</button>
              </div>
              @if (pending(); as p) {
                @if (p.step === 'maint-stop-preview') {
                  <div class="flex flex-col gap-2 rounded-sm border border-warning/40 p-2" role="group" aria-label="Stop the Hub" data-testid="stop-confirm-panel">
                    <p class="text-ui text-text">Stopping the Hub stops sync, the Hub web pages, scheduled backups and reminders until you start it again.</p>
                    <div class="flex gap-2">
                      <button type="button" [class]="danger" data-testid="stop-confirm" [disabled]="busy() !== null" (click)="applyStop()">Stop the Hub</button>
                      <button type="button" [class]="quiet" [disabled]="busy() !== null" (click)="dismiss()">Cancel</button>
                    </div>
                  </div>
                }
              }

              <div class="flex flex-col gap-2" data-testid="maintenance-backups">
                <h4 class="text-ui-xs font-semibold uppercase tracking-wide text-text-muted">Backups</h4>
                @if (status()?.destinations === null) { <p class="text-ui text-warning">The backup list could not be read. Refresh to try again.</p> }
                @else if (destinations().length === 0) { <p class="text-ui text-text-muted" data-testid="no-destinations">No backup folder yet.</p> }
                <ul class="flex flex-col gap-2">
                  @for (d of destinations(); track d.id) {
                    <li class="flex flex-col gap-1 rounded-sm border border-border p-2" [attr.data-testid]="'destination-' + d.id">
                      <div class="flex flex-wrap items-baseline gap-x-3">
                        <span class="text-ui font-semibold text-text">{{ d.label }}</span>
                        @if (d.location) { <span class="break-all font-mono text-ui-xs text-text-muted">{{ d.location }}</span> }
                      </div>
                      <p class="text-ui text-text-muted">Last backup: {{ when(d.lastSuccessAt) }} · Checked: {{ when(d.lastVerifiedAt) }} · Restore drill: {{ when(d.lastDrillAt) }}{{ d.lastDrillOutcome === 'failure' ? ' (failed)' : '' }}</p>
                      @if (d.lastError) { <p class="text-ui text-error">The last backup here failed ({{ d.lastError }}).</p> }
                      <div class="flex flex-wrap gap-2">
                        <button type="button" [class]="quiet" data-testid="destination-verify" [disabled]="busy() !== null" (click)="verify(d)">Check the newest backup</button>
                        <button type="button" [class]="quiet" data-testid="destination-prune" [disabled]="busy() !== null" (click)="preview('maint-prune-preview', d.id)">Remove old backups…</button>
                        <button type="button" [class]="quiet" data-testid="destination-remove" [disabled]="busy() !== null" (click)="preview('maint-remove-preview', d.id)">Remove from the Hub…</button>
                      </div>
                      @if (pending(); as p) {
                        @if (p.destination === d.id && p.step === 'maint-remove-preview') {
                          <div class="flex flex-col gap-2 rounded-sm border border-warning/40 p-2" role="group" aria-label="Remove backup folder" data-testid="remove-confirm-panel">
                            <p class="text-ui text-text">{{ p.data.summary.label }} will no longer receive backups.{{ p.data.summary.last ? ' It is your only backup place: the stored backup key is removed too.' : '' }}{{ p.data.summary.turnsOffSchedule ? ' Scheduled backups are turned off.' : '' }}</p>
                            <p class="text-ui text-text-muted">{{ p.data.summary.note }}</p>
                            <div class="flex gap-2">
                              <button type="button" [class]="danger" data-testid="remove-confirm" [disabled]="busy() !== null" (click)="applyRemove()">Remove</button>
                              <button type="button" [class]="quiet" [disabled]="busy() !== null" (click)="dismiss()">Cancel</button>
                            </div>
                          </div>
                        }
                        @if (p.destination === d.id && p.step === 'maint-prune-preview') {
                          <div class="flex flex-col gap-2 rounded-sm border border-warning/40 p-2" role="group" aria-label="Remove old backups" data-testid="prune-confirm-panel">
                            @if (p.data.summary.remove === 0) {
                              <p class="text-ui text-text">Nothing to remove: all {{ p.data.summary.keep }} backups here are still kept.</p>
                              <div><button type="button" [class]="quiet" (click)="dismiss()">Close</button></div>
                            } @else {
                              <p class="text-ui text-text">{{ p.data.summary.remove }} old backups will be permanently deleted ({{ bytes(p.data.summary.bytes) }}). {{ p.data.summary.keep }} are kept: the last 7 days, 4 weeks and 6 months.</p>
                              <div class="flex gap-2">
                                <button type="button" [class]="danger" data-testid="prune-confirm" [disabled]="busy() !== null" (click)="applyPrune()">Delete old backups</button>
                                <button type="button" [class]="quiet" [disabled]="busy() !== null" (click)="dismiss()">Cancel</button>
                              </div>
                            }
                          </div>
                        }
                      }
                    </li>
                  }
                </ul>

                @if (destinations().length > 0) {
                  <div class="flex flex-wrap items-center gap-2">
                    <button type="button" [class]="button" data-testid="backup-now" [disabled]="busy() !== null" (click)="backupNow()">Back up now</button>
                    <button type="button" [class]="button" data-testid="restore-drill" [disabled]="busy() !== null" (click)="drill()">Run a restore drill</button>
                    <label class="text-ui text-text-muted" for="maintenance-interval">Automatic backups</label>
                    <select id="maintenance-interval" class="rounded-sm border border-border bg-panel px-2 py-0.5 text-text" [disabled]="busy() !== null" (change)="interval.set(+$any($event.target).value)">
                      <option value="0" [selected]="interval() === 0">Off</option>
                      @for (o of intervals(); track o.hours) { <option [value]="o.hours" [selected]="o.hours === interval()">{{ o.label }}</option> }
                    </select>
                    <button type="button" [class]="quiet" data-testid="schedule-save" [disabled]="busy() !== null" (click)="saveSchedule()">Save schedule</button>
                  </div>
                }

                <details data-testid="add-folder-details">
                  <summary class="cursor-pointer text-ui text-text-muted">Add a backup folder</summary>
                  <div class="mt-2 flex flex-col gap-2">
                    <div class="flex flex-wrap items-center gap-2">
                      <button type="button" [class]="quiet" data-testid="folder-choose" [disabled]="busy() !== null" (click)="chooseFolder()">Choose folder…</button>
                      <span class="break-all text-ui text-text" data-testid="chosen-folder">{{ folder() ?? 'No folder chosen yet.' }}</span>
                    </div>
                    <label class="text-ui text-text-muted" for="add-passphrase">Backup passphrase{{ destinations().length > 0 ? ' (the same one your other backups use)' : ' (at least ' + minLength + ' characters; it cannot be recovered)' }}</label>
                    <app-password-field label="backup passphrase"><input id="add-passphrase" type="password" autocomplete="new-password" [class]="inputClass" [value]="addPassphrase()" (input)="addPassphrase.set($any($event.target).value)" /></app-password-field>
                    <label class="text-ui text-text-muted" for="add-confirm">Type it again</label>
                    <app-password-field label="passphrase confirmation"><input id="add-confirm" type="password" autocomplete="new-password" [class]="inputClass" [value]="addConfirm()" (input)="addConfirm.set($any($event.target).value)" /></app-password-field>
                    <div><button type="button" [class]="button" data-testid="folder-add" [disabled]="busy() !== null || folder() === null || addProblem() !== null" (click)="addFolder()">Add folder</button></div>
                  </div>
                </details>

                @if (destinations().length > 0) {
                  <details data-testid="passphrase-details">
                    <summary class="cursor-pointer text-ui text-text-muted">Change the backup passphrase</summary>
                    <div class="mt-2 flex flex-col gap-2">
                      <label class="text-ui text-text-muted" for="new-passphrase">New passphrase (at least {{ minLength }} characters)</label>
                      <app-password-field label="new passphrase"><input id="new-passphrase" type="password" autocomplete="new-password" [class]="inputClass" [value]="newPassphrase()" (input)="newPassphrase.set($any($event.target).value)" /></app-password-field>
                      <label class="text-ui text-text-muted" for="new-confirm">Type it again</label>
                      <app-password-field label="new passphrase confirmation"><input id="new-confirm" type="password" autocomplete="new-password" [class]="inputClass" [value]="newConfirm()" (input)="newConfirm.set($any($event.target).value)" /></app-password-field>
                      <div><button type="button" [class]="quiet" data-testid="passphrase-review" [disabled]="busy() !== null || newProblem() !== null" (click)="preview('maint-passphrase-preview')">Review the change…</button></div>
                      @if (pending(); as p) {
                        @if (p.step === 'maint-passphrase-preview') {
                          <div class="flex flex-col gap-2 rounded-sm border border-warning/40 p-2" role="group" aria-label="Change passphrase" data-testid="passphrase-confirm-panel">
                            <p class="text-ui text-text">Changes the passphrase for: {{ p.data.summary.destinations.join(', ') }}.</p>
                            <p class="text-ui text-text-muted">{{ p.data.summary.note }}</p>
                            <p class="text-ui text-warning">{{ p.data.summary.passphraseWarning }}</p>
                            <div class="flex gap-2">
                              <button type="button" [class]="danger" data-testid="passphrase-confirm" [disabled]="busy() !== null || newProblem() !== null" (click)="applyPassphrase()">Change passphrase</button>
                              <button type="button" [class]="quiet" [disabled]="busy() !== null" (click)="dismiss()">Cancel</button>
                            </div>
                          </div>
                        }
                      }
                    </div>
                  </details>
                }
              </div>

              <div class="flex flex-col gap-2" data-testid="maintenance-files">
                <h4 class="text-ui-xs font-semibold uppercase tracking-wide text-text-muted">Unused files</h4>
                <div><button type="button" [class]="quiet" data-testid="cleanup-preview" [disabled]="busy() !== null" (click)="preview('maint-cleanup-preview')">Look for unused files…</button></div>
                @if (pending(); as p) {
                  @if (p.step === 'maint-cleanup-preview') {
                    <div class="flex flex-col gap-2 rounded-sm border border-warning/40 p-2" role="group" aria-label="Delete unused files" data-testid="cleanup-confirm-panel">
                      @if (p.data.summary.files === 0) {
                        <p class="text-ui text-text">There is nothing to delete.</p>
                        <div><button type="button" [class]="quiet" (click)="dismiss()">Close</button></div>
                      } @else {
                        <p class="text-ui text-text">{{ p.data.summary.files }} stored files that nothing has used for {{ p.data.summary.unreferencedForDays }} days will be permanently deleted ({{ bytes(p.data.summary.bytes) }}). Vault files are never touched.{{ p.data.summary.moreRemain ? ' More remain; run this again afterwards.' : '' }}</p>
                        <div class="flex gap-2">
                          <button type="button" [class]="danger" data-testid="cleanup-confirm" [disabled]="busy() !== null" (click)="applyCleanup()">Delete unused files</button>
                          <button type="button" [class]="quiet" [disabled]="busy() !== null" (click)="dismiss()">Cancel</button>
                        </div>
                      }
                    </div>
                  }
                }
              </div>

              <div class="flex flex-col gap-1" data-testid="maintenance-blocks">
                <h4 class="text-ui-xs font-semibold uppercase tracking-wide text-text-muted">Blocked addresses</h4>
                @if (status()?.blocks === null) { <p class="text-ui text-warning">The blocked addresses could not be read.</p> }
                @else if (blocks().length === 0) { <p class="text-ui text-text-muted">No address is blocked.</p> }
                @for (b of blocks(); track b.ip) {
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-mono text-ui text-text">{{ b.ip }}</span>
                    <span class="text-ui text-text-muted">blocked after too many failed attempts</span>
                    <button type="button" [class]="quiet" data-testid="unblock" [disabled]="busy() !== null" (click)="unblock(b.ip)">Unblock</button>
                  </div>
                }
              </div>
            }
            <div><button type="button" [class]="quiet" data-testid="maintenance-close" [disabled]="busy() !== null" (click)="close()">Done</button></div>
          }
        }

        <div aria-live="polite">
          @if (busyText(); as text) { <p class="text-ui text-text-muted" role="status" data-testid="maintenance-busy">{{ text }}</p> }
          @if (notice(); as n) { <p class="text-ui" [class]="n.ok ? 'text-success' : 'text-warning'" role="status" data-testid="maintenance-notice">{{ n.text }}</p> }
          @if (error(); as message) { <p class="text-ui text-error" role="alert" data-testid="maintenance-error">{{ message }}</p> }
        </div>
      </section>
    }
  `,
})
export class HubMaintenance implements OnDestroy {
  private readonly hub = inject(HUB_ADMIN);

  /** Any value that changes when the section reloads the Hub. */
  readonly refreshOn = input<unknown>(null);
  /** The Hub was started, stopped or restarted. */
  readonly changed = output<void>();

  protected readonly button = BUTTON;
  protected readonly quiet = QUIET;
  protected readonly danger = DANGER;
  protected readonly inputClass = INPUT;
  protected readonly minLength = MIN_BACKUP_PASSPHRASE_LENGTH;
  protected readonly bytes = bytesText;
  protected readonly when = (iso: string | null): string => relativeTime(iso);

  protected readonly service = signal<DesktopHubServiceState | null>(null);
  protected readonly phase = signal<Phase>('closed');
  protected readonly status = signal<DesktopHubMaintenanceStatus | null>(null);
  protected readonly pending = signal<Pending | null>(null);
  protected readonly busy = signal<string | null>(null);
  protected readonly notice = signal<{ readonly ok: boolean; readonly text: string } | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly folder = inject(BackupFolderChoice).folder;
  protected readonly addPassphrase = signal('');
  protected readonly addConfirm = signal('');
  protected readonly newPassphrase = signal('');
  protected readonly newConfirm = signal('');
  protected readonly interval = signal(DEFAULT_BACKUP_INTERVAL_HOURS);

  protected readonly visible = computed(() => this.phase() !== 'closed' || (this.service() !== null && this.service() !== 'not-installed'));
  protected readonly serviceText = computed(() => SERVICE_TEXT[this.service() ?? 'unknown']);
  protected readonly destinations = computed(() => this.status()?.destinations ?? []);
  protected readonly blocks = computed(() => this.status()?.blocks ?? []);
  protected readonly intervals = computed(() => {
    const hours = this.status()?.schedule?.intervalHours ?? null;
    return hours === null || BACKUP_INTERVALS.some((o) => o.hours === hours) ? BACKUP_INTERVALS : [...BACKUP_INTERVALS, { hours, label: `Every ${hours} hours` }];
  });
  protected readonly addProblem = computed(() => passphraseProblem(this.addPassphrase(), this.addConfirm()));
  protected readonly newProblem = computed(() => passphraseProblem(this.newPassphrase(), this.newConfirm()));
  protected readonly busyText = computed(() => {
    const step = this.busy();
    return step === null ? null : (BUSY_TEXT[step] ?? 'Working…');
  });

  private readonly unsubscribe: (() => void) | undefined;

  constructor() {
    effect(() => {
      this.refreshOn();
      untracked(() => void this.loadService());
    });
    this.unsubscribe = this.hub.onProvisionProgress?.((progress) => this.onProgress(progress));
  }

  ngOnDestroy(): void {
    this.unsubscribe?.();
    this.clearSecrets();
    // A running operation keeps its session; the Hub closes an idle one itself.
    if (this.phase() === 'open' && this.busy() === null) void this.hub.provisionClose?.().catch(() => undefined);
  }

  private async loadService(): Promise<void> {
    if (!this.hub.hubServiceState || !this.hub.provisionStep || !this.hub.provisionOpen) return;
    try {
      this.service.set((await this.hub.hubServiceState()).state);
    } catch {
      this.service.set(null);
    }
  }

  private onProgress(progress: ProvisionProgress): void {
    if (progress.kind !== 'session' || progress.state !== 'closed' || this.phase() !== 'open') return;
    this.reset();
    this.notice.set({ ok: false, text: sessionClosedText(progress.reason) });
  }

  private clearSecrets(): void {
    this.addPassphrase.set('');
    this.addConfirm.set('');
    this.newPassphrase.set('');
    this.newConfirm.set('');
  }

  private reset(): void {
    this.clearSecrets();
    this.pending.set(null);
    this.status.set(null);
    this.folder.set(null);
    this.busy.set(null);
    this.phase.set('closed');
  }

  private step<S extends DesktopProvisionRequest['step']>(request: Extract<DesktopProvisionRequest, { readonly step: S }>): Promise<Results[S]> {
    if (!this.hub.provisionStep) return Promise.reject(new HubAdminError(HUB_ADMIN_UNAVAILABLE, 'Hub maintenance is not available here.'));
    return this.hub.provisionStep(request);
  }

  /** Runs one action with the busy line and the error line; a lost session returns to the start. */
  private async act(name: string, action: () => Promise<void>): Promise<void> {
    if (this.busy() !== null) return;
    this.busy.set(name);
    this.error.set(null);
    try {
      await action();
    } catch (error) {
      if (isSessionGone(error)) this.reset();
      this.error.set(maintenanceErrorText(error));
    } finally {
      this.busy.set(null);
    }
  }

  private async readStatus(): Promise<void> {
    const status = await this.step({ step: 'maint-status' });
    this.status.set(status);
    this.service.set(status.service);
    this.interval.set(status.schedule === null ? DEFAULT_BACKUP_INTERVAL_HOURS : (status.schedule.intervalHours ?? 0));
  }

  protected async open(): Promise<void> {
    if (this.phase() !== 'closed' || !this.hub.provisionOpen) return;
    this.error.set(null);
    this.notice.set(null);
    this.phase.set('opening');
    try {
      await this.hub.provisionOpen();
      this.phase.set('open');
      await this.act('maint-status', () => this.readStatus());
    } catch (error) {
      this.reset();
      this.error.set(maintenanceErrorText(error));
      await this.loadService();
    }
  }

  protected async close(): Promise<void> {
    this.reset();
    this.notice.set(null);
    this.error.set(null);
    try { await this.hub.provisionClose?.(); } catch { /* already gone */ }
  }

  protected dismiss(): void {
    if (this.busy() !== null) return;
    this.pending.set(null);
    this.clearSecrets();
  }

  protected refresh(): Promise<void> {
    this.notice.set(null);
    return this.act('maint-status', () => this.readStatus());
  }

  // ---- Service ----
  protected startService(): Promise<void> {
    return this.act('start', async () => {
      if (!this.hub.startHubService) throw new HubAdminError(HUB_ADMIN_UNAVAILABLE, 'Starting the Hub is not available here.');
      this.notice.set(null);
      this.service.set((await this.hub.startHubService()).state);
      this.notice.set({ ok: true, text: 'The Hub was started.' });
      if (this.phase() === 'open') await this.readStatus();
      this.changed.emit();
    });
  }

  protected restart(): Promise<void> {
    return this.act('maint-restart', async () => {
      this.pending.set(null);
      this.notice.set(null);
      const result = await this.step({ step: 'maint-restart' });
      await this.readStatus();
      this.notice.set(result.restarted ? { ok: true, text: 'The Hub was restarted.' } : { ok: false, text: 'The Hub did not restart cleanly. Check its state above.' });
      this.changed.emit();
    });
  }

  protected applyStop(): Promise<void> {
    return this.apply('maint-stop-preview', 'maint-stop', async (p) => {
      await this.step({ step: 'maint-stop', confirmToken: p.data.confirmToken });
      this.service.set('stopped');
      this.notice.set({ ok: true, text: 'The Hub is stopped.' });
      await this.readStatus();
      this.changed.emit();
    });
  }

  // ---- Previews ----
  private async requestPreview(step: PreviewStep, destination: string | null): Promise<void> {
    this.pending.set(null);
    const request = (destination === null ? { step } : { step, destination }) as Extract<DesktopProvisionRequest, { readonly step: PreviewStep }>;
    const data = await this.step(request);
    this.pending.set({ step, destination, data, at: Date.now() } as Pending);
  }

  protected preview(step: PreviewStep, destination: string | null = null): Promise<void> {
    this.notice.set(null);
    return this.act(step, () => this.requestPreview(step, destination));
  }

  /**
   * The confirm half. An expired confirmation is replaced by a fresh preview, which waits for another click: nothing is applied from an old one, and nothing
   * is applied without a click on the panel that is showing.
   */
  private apply<K extends PreviewStep>(previewStep: K, busyName: string, run: (p: Extract<Pending, { readonly step: K }>) => Promise<void>): Promise<void> {
    const p = this.pending();
    if (p === null || p.step !== previewStep || this.busy() !== null) return Promise.resolve();
    this.notice.set(null);
    return this.act(busyName, async () => {
      if (Date.now() - p.at >= MAINTENANCE_CONFIRMATION_MS) {
        await this.requestPreview(previewStep, p.destination);
        this.notice.set({ ok: false, text: EXPIRED_NOTICE });
        return;
      }
      this.pending.set(null);
      try {
        await run(p as Extract<Pending, { readonly step: K }>);
      } catch (error) {
        if (!isExpired(error)) throw error;
        await this.requestPreview(previewStep, p.destination);
        this.notice.set({ ok: false, text: EXPIRED_NOTICE });
      }
    });
  }

  protected applyRemove(): Promise<void> {
    return this.apply('maint-remove-preview', 'maint-remove', async (p) => {
      await this.step({ step: 'maint-remove', destination: p.destination!, confirmToken: p.data.confirmToken });
      await this.readStatus();
      this.notice.set({ ok: true, text: 'Removed. Backups already written there were not deleted.' });
    });
  }

  protected applyPrune(): Promise<void> {
    return this.apply('maint-prune-preview', 'maint-prune', async (p) => {
      const result = await this.step({ step: 'maint-prune', destination: p.destination!, confirmToken: p.data.confirmToken });
      await this.readStatus();
      this.notice.set({ ok: true, text: `Old backups removed (${bytesText(result.bytes)} freed).` });
    });
  }

  protected applyPassphrase(): Promise<void> {
    if (this.newProblem() !== null) return Promise.resolve();
    return this.apply('maint-passphrase-preview', 'maint-passphrase', async (p) => {
      const passphrase = this.newPassphrase();
      this.clearSecrets();
      const result = await this.step({ step: 'maint-passphrase', confirmToken: p.data.confirmToken, passphrase });
      this.notice.set(outcomeText(result.results, (id) => this.label(id), 'The passphrase was changed. Keep it safe: it is not stored anywhere'));
    });
  }

  protected applyCleanup(): Promise<void> {
    return this.apply('maint-cleanup-preview', 'maint-cleanup', async (p) => {
      const result = await this.step({ step: 'maint-cleanup', confirmToken: p.data.confirmToken });
      this.notice.set({ ok: true, text: `Deleted ${result.deleted} unused files (${bytesText(result.bytes)}).${result.moreRemain ? ' More remain; look again.' : ''}` });
    });
  }

  // ---- Backups ----
  private label(id: string): string {
    return this.destinations().find((d) => d.id === id)?.label ?? id;
  }

  protected backupNow(): Promise<void> {
    this.notice.set(null);
    return this.act('maint-backup-now', async () => {
      const result = await this.step({ step: 'maint-backup-now' });
      await this.readStatus();
      this.notice.set(outcomeText(result.results, (id) => this.label(id), 'Backup finished'));
    });
  }

  protected drill(): Promise<void> {
    this.notice.set(null);
    return this.act('maint-drill', async () => {
      const result = await this.step({ step: 'maint-drill' });
      await this.readStatus();
      this.notice.set(outcomeText(result.results, (id) => this.label(id), 'The restore drill passed'));
    });
  }

  protected verify(destination: DesktopHubBackupDestination): Promise<void> {
    this.notice.set(null);
    return this.act('maint-verify', async () => {
      await this.step({ step: 'maint-verify', destination: destination.id });
      await this.readStatus();
      this.notice.set({ ok: true, text: `The newest backup in ${destination.label} is complete and readable.` });
    });
  }

  protected saveSchedule(): Promise<void> {
    this.notice.set(null);
    const hours = this.interval();
    return this.act('maint-schedule', async () => {
      if (hours === 0) await this.step({ step: 'maint-schedule-off' });
      else await this.step({ step: 'maint-schedule', intervalHours: hours });
      await this.readStatus();
      this.notice.set({ ok: true, text: hours === 0 ? 'Automatic backups are off.' : `Automatic backups run every ${hours} hours.` });
    });
  }

  protected chooseFolder(): Promise<void> {
    return this.act('folder', async () => {
      if (!this.hub.provisionChooseBackupFolder) throw new HubAdminError(HUB_ADMIN_UNAVAILABLE, 'Choosing a folder is not available here.');
      const result = await this.hub.provisionChooseBackupFolder();
      if (!result.canceled && result.folder !== null) this.folder.set(result.folder);
    });
  }

  protected addFolder(): Promise<void> {
    const passphrase = this.addPassphrase();
    if (this.busy() !== null || this.folder() === null || this.addProblem() !== null) return Promise.resolve();
    this.addPassphrase.set('');
    this.addConfirm.set('');
    this.notice.set(null);
    return this.act('maint-add-folder', async () => {
      await this.step({ step: 'maint-add-folder', passphrase });
      this.folder.set(null);
      await this.readStatus();
      this.notice.set({ ok: true, text: 'Backup folder added.' });
    });
  }

  protected unblock(ip: string): Promise<void> {
    this.notice.set(null);
    return this.act('maint-unblock', async () => {
      await this.step({ step: 'maint-unblock', ip });
      await this.readStatus();
      this.notice.set({ ok: true, text: `${ip} is unblocked.` });
    });
  }
}
