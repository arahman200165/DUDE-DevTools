import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import type { GraphConnection, SaveSphereImportRun } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import {
  GRAPH_RESUME_DIGEST, GRAPH_THROTTLE_NOTE, IMPORT_COMMIT_CONSEQUENCE_CLASS, NO_SOURCES_MESSAGE, TEAMS_GRAPH_NOTE, buildSourceOptions, canCommitPreview, checkImportFile, graphActions, graphConnectionChoices,
  graphEstimateLine, graphListingLine, isGraphBusy, isGraphRun, isRunBusy, notFetchedLine, nextPollDelay, refusalWords, runPercent, runProgressLine, runStateView, runStateViewOf, sortRuns,
  toImportPreviewView, toImportReportView, toRunRow, uploadPercent, type ImportPreviewView, type ImportReportView, type ImportSourceOption,
} from '../../../../core/savesphere/savesphere-import';
import { SaveSphereConnectionState } from './savesphere-connection-state';
import { SAVESPHERE_POLL_MS } from './savesphere-poll';

type Phase = 'idle' | 'uploading' | 'staging';

/**
 * Settings > SaveSphere > Import and export > Import from another app (32-SS3, Milestone 913; PD-197). Hub-served web only. The ten source kinds are a closed client list; only those the Hub reports as
 * registered can be started. The steps are the framework's: upload the file (the SS1 resumable upload, which a dropped connection resumes), stage a run, the Hub reads it in a memory-limited job, REVIEW
 * (counts, a sample of titles as data, warnings: nothing has been imported), then the owner's one explicit "Import" with the preview's digest (the Hub asks for the password) and a report of counts. A run can
 * be cancelled until it is finished; a stopped commit is queued again by the Hub itself. Nothing the archive says is ever part of a sentence: titles and ids sit in their own lists. State is always glyph,
 * colour and word, and progress goes to a persistent polite live region. The class of the commit is `database-write` (`IMPORT_COMMIT_CONSEQUENCE_CLASS`).
 */
@Component({
  selector: 'app-savesphere-import-panel',
  imports: [SaveSphereConnectionState],
  template: `
    @if (supported) {
      <section data-setting class="flex flex-col gap-3" data-testid="import" aria-labelledby="import-h">
        <h3 id="import-h" class="text-ui-sm font-semibold text-text">Import from another app</h3>
        <p class="text-ui text-text-muted">Bring notes, chats, bookmarks and mail from another app into SaveSphere. You review what was found before anything is imported. Imported items go into an "Import: source date" collection and skip the inbox.</p>
        <div role="status" aria-live="polite" class="text-ui text-text" data-testid="import-live">{{ announce() }}</div>
        @if (error()) { <p class="text-ui text-error" role="alert" data-testid="import-error">{{ error() }}</p> }

        @if (loaded() && !anyAvailable()) { <p class="rounded-sm border border-border bg-panel p-2 text-ui text-text-muted" data-testid="import-none">{{ noSources }}</p> }

        <fieldset class="flex flex-col gap-1" [disabled]="phase() !== 'idle'">
          <legend class="text-ui text-text">Where is it from?</legend>
          @for (option of options(); track option.kind) {
            <label class="flex items-start gap-2 rounded-sm border border-border bg-panel px-2 py-1 text-ui" [class.opacity-60]="!option.available">
              <input type="radio" name="import-source" class="mt-1" [value]="option.kind" [checked]="kind() === option.kind" [disabled]="!option.available" (change)="chooseKind(option.kind)" [attr.data-testid]="'import-kind-' + option.kind" />
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="text-text">{{ option.label }} <span class="text-ui-sm text-text-muted" [attr.data-testid]="'import-kind-status-' + option.kind">({{ option.status }})</span></span>
                <span class="text-ui-sm text-text-muted">{{ option.hint }}</span>
              </span>
            </label>
          }
        </fieldset>

        @if (selected(); as source) {
          @if (source.startable) {
            <div class="flex flex-col gap-1">
              <label class="flex flex-col gap-1 text-ui text-text" for="import-file">File to import
                <input id="import-file" type="file" class="text-ui text-text" data-testid="import-file" [attr.accept]="source.accept" [disabled]="phase() !== 'idle'" (change)="onFile($any($event.target).files?.[0] ?? null)" />
              </label>
              @if (fileProblem()) { <p class="text-ui-sm text-error" role="alert" data-testid="import-file-problem">{{ fileProblem() }}</p> }
              <div class="flex flex-wrap items-center gap-2">
                <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="import-start" [disabled]="phase() !== 'idle' || file() === null" (click)="start()">
                  {{ resumeId() ? 'Resume the upload' : 'Upload and read' }}
                </button>
                @if (phase() === 'uploading') {
                  <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="import-upload-cancel" (click)="stopUpload()">Stop uploading</button>
                }
              </div>
              @if (phase() === 'uploading') {
                <label class="flex flex-col gap-1 text-ui-sm text-text-muted">Uploading
                  <progress class="h-2 w-64 max-w-full accent-accent" max="100" [attr.value]="uploadPct()" data-testid="import-upload-progress"></progress>
                </label>
              }
              @if (resumeId() && phase() === 'idle') { <p class="text-ui-sm text-text-muted" data-testid="import-resume-note">The upload stopped part way. Resuming sends only what is missing.</p> }
            </div>
          } @else if (source.available && !source.viaConnection) {
            <p class="text-ui text-text-muted" data-testid="import-no-file">This source is not read from a file, so it cannot be started from this screen yet.</p>
          }
          @if (source.viaConnection) {
            <div class="flex flex-col gap-1 rounded-sm border border-border bg-panel p-2" data-testid="import-graph">
              <h4 class="text-ui font-semibold text-text">{{ source.startable ? 'Or read it through Microsoft' : 'Read it through Microsoft' }}</h4>
              <p class="text-ui-sm text-text-muted" data-testid="import-graph-note">{{ graphNote() }}</p>
              @if (choices().length === 0) {
                <p class="text-ui text-text-muted" data-testid="import-graph-none">No Microsoft account is linked yet. Link one under Mailbox connections, then come back.</p>
              } @else {
                <label class="flex flex-col gap-1 text-ui text-text" for="import-connection">Microsoft account
                  <select id="import-connection" class="rounded-sm border border-border bg-panel px-2 py-1 text-ui text-text" data-testid="import-connection" [disabled]="phase() !== 'idle'" (change)="connectionId.set($any($event.target).value)">
                    <option value="" [selected]="connectionId() === ''">Choose an account</option>
                    @for (choice of choices(); track choice.id) {
                      <option [value]="choice.id" [disabled]="!choice.usable" [selected]="connectionId() === choice.id">{{ choice.account }} ({{ choice.kindLabel }}){{ choice.reason ? ': ' + choice.reason : '' }}</option>
                    }
                  </select>
                </label>
                @if (source.kind === 'onenote') {
                  <label class="flex items-center gap-2 text-ui text-text"><input type="checkbox" data-testid="import-ink" [checked]="includeInk()" (change)="includeInk.set($any($event.target).checked)" />Also try to keep handwriting (ink). Microsoft does not document this, so it may return nothing.</label>
                }
                <div>
                  <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="import-graph-start" [disabled]="phase() !== 'idle' || !graphReady()" (click)="startGraph()">List what is there</button>
                </div>
              }
            </div>
          }
        }

        @if (tracked(); as run) {
          <div class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" data-testid="import-run" [attr.aria-label]="'Current import'">
            <div class="flex flex-wrap items-center gap-2 text-ui">
              <app-savesphere-connection-state [state]="stateOf(run)" />
              <span class="text-text-muted" data-testid="import-run-line">{{ lineOf(run) }}</span>
            </div>
            @if (percentOf(run) !== null) { <progress class="h-2 w-64 max-w-full accent-accent" max="100" [attr.value]="percentOf(run)" aria-label="Import progress" data-testid="import-run-progress"></progress> }
            @if (busyRun()) { <p class="text-ui-sm text-text-muted">A stopped import is picked up again by the Hub by itself.</p> }
            @if (graphOf(run); as g) {
              <div class="flex flex-col gap-1" data-testid="import-graph-run">
                <p class="text-ui-sm text-text-muted" data-testid="import-graph-throttle">{{ throttleNote }}</p>
                @if (g.phase === 'listed') {
                  <p class="text-ui text-text" data-testid="import-graph-listing">{{ listingOf(run) }}</p>
                  <p class="text-ui text-text-muted" data-testid="import-graph-estimate">{{ estimateOf(run) }}</p>
                  <p class="text-ui-sm text-text-muted">Nothing has been fetched yet. Fetching reads the content only; nothing in Microsoft is changed.</p>
                }
                @if (notFetchedOf(run); as pending) { <p class="text-ui text-warning" data-testid="import-graph-notfetched"><span aria-hidden="true">! </span>{{ pending }}</p> }
                <div class="flex flex-wrap items-center gap-2">
                  @if (graphActs(run).canStartFetch) { <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="import-graph-fetch" [disabled]="fetching()" (click)="fetchGraph(run, false)">Fetch the pages</button> }
                  @if (graphActs(run).canResume) { <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="import-graph-resume" [disabled]="fetching()" (click)="fetchGraph(run, false)">Resume fetching</button> }
                  @if (graphActs(run).canFinishNow) { <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="import-graph-finish" [disabled]="fetching()" (click)="fetchGraph(run, true)">Stop fetching and use what was fetched</button> }
                </div>
              </div>
            }

            @if (reviewable(); as pv) {
              <div class="flex flex-col gap-2" data-testid="import-preview">
                <h4 class="text-ui font-semibold text-text">Review before importing</h4>
                <p class="text-ui text-text-muted" data-testid="import-preview-nothing">{{ pv.nothingYet }}</p>
                @if (pv.anki; as ak) {
                  <div class="flex flex-col gap-1" data-testid="import-anki">
                    <p class="text-ui text-text">{{ ak.summary }}</p>
                    <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-ui" aria-label="What the package holds">
                      @for (row of ak.counts; track row.key) { <dt class="text-text-muted">{{ row.label }}</dt><dd class="text-text" [attr.data-testid]="'import-anki-' + row.key">{{ row.value }}</dd> }
                    </dl>
                    <p class="text-ui-sm text-text-muted">{{ ak.decksNote }}</p>
                    <ul class="flex flex-col gap-0.5" aria-label="Decks" data-testid="import-anki-decks">
                      @for (d of ak.decks; track d.name) { <li class="text-ui"><q class="break-words font-mono text-ui-sm text-text">{{ d.name }}</q> <span class="text-ui-sm text-text-muted">{{ d.cards }} cards</span></li> }
                    </ul>
                    <p class="text-ui text-text" data-testid="import-anki-history">{{ ak.history }}</p>
                    <p class="text-ui-sm text-text-muted" data-testid="import-anki-legacy">{{ ak.legacy }}</p>
                  </div>
                }
                <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-ui" aria-label="What was found">
                  @for (row of pv.staged; track row.key) { <dt class="text-text-muted">{{ row.label }}</dt><dd class="text-text" [attr.data-testid]="'import-count-' + row.key">{{ row.value }}</dd> }
                </dl>
                <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-ui" aria-label="What importing would do">
                  @for (row of pv.plan; track row.key) { <dt class="text-text-muted">{{ row.label }}</dt><dd class="text-text" [attr.data-testid]="'import-plan-' + row.key">{{ row.value }}</dd> }
                </dl>
                @if (pv.warnings.length > 0) {
                  <ul class="flex flex-col gap-0.5" aria-label="Warnings" data-testid="import-warnings">
                    @for (w of pv.warnings; track w.code) {
                      <li class="text-ui text-warning" [attr.data-testid]="'import-warning-' + w.code"><span aria-hidden="true">! </span>Warning: {{ w.text }} ({{ w.count }})</li>
                    }
                  </ul>
                }
                @if (pv.sample.length > 0) {
                  <div class="flex flex-col gap-1">
                    <p class="text-ui-sm text-text-muted">{{ pv.sampleNote }} Titles below come from the archive and are shown as they are.</p>
                    <ul class="flex flex-col gap-1" aria-label="Sample of what was found" data-testid="import-sample">
                      @for (item of pv.sample; track item.key) {
                        <li class="rounded-sm border border-border px-2 py-1 text-ui" data-testid="import-sample-row">
                          <span class="text-ui-sm text-text-muted">{{ item.typeLabel }}</span>
                          <q class="break-words font-mono text-ui-sm text-text">{{ item.title }}</q>
                          @if (item.path) { <span class="block text-ui-sm text-text-muted">In <code class="font-mono">{{ item.path }}</code></span> }
                          @if (item.tags.length > 0) { <span class="block text-ui-sm text-text-muted">Tags: <code class="font-mono">{{ item.tags.join(', ') }}</code></span> }
                          <span class="block text-ui-sm text-text-muted">{{ item.flags.join('; ') }}</span>
                        </li>
                      }
                    </ul>
                  </div>
                }
                <div class="flex flex-wrap items-center gap-2">
                  <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="import-commit" [disabled]="!canCommit()" (click)="commit()">
                    {{ committing() ? 'Importing...' : 'Import ' + (pv.plan[0].value + pv.plan[1].value) + (pv.anki === null ? ' items' : ' notes') }}
                  </button>
                  <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="import-cancel" [disabled]="committing()" (click)="cancel(run.id)">Cancel this import</button>
                  @if (pv.empty) { <span class="text-ui-sm text-text-muted">Nothing was found to import.</span> }
                  @else if (!canCommit() && !committing()) { <span class="text-ui-sm text-text-muted">Everything found is already imported and unchanged.</span> }
                  <span class="text-ui-sm text-text-muted">Importing asks for your password.</span>
                </div>
              </div>
            } @else if (previewLoading()) {
              <p class="text-ui text-text-muted">Loading the review...</p>
            }

            @if (!reviewable() && cancellable(run.state)) {
              <div><button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="import-run-cancel" (click)="cancel(run.id)">Cancel this import</button></div>
            }
          </div>
        }

        @if (report(); as rep) {
          <div class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" data-testid="import-report">
            <h4 class="text-ui font-semibold text-text">Report</h4>
            <p class="text-ui text-text">{{ rep.headline }} <span class="text-text-muted">Finished: {{ rep.finished }}.</span></p>
            <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-ui">
              @for (row of rep.counts; track row.key) { <dt class="text-text-muted">{{ row.label }}</dt><dd class="text-text" [attr.data-testid]="'import-report-' + row.key">{{ row.value }}</dd> }
            </dl>
            @if (rep.warnings.length > 0) {
              <ul class="flex flex-col gap-0.5" aria-label="Warnings">
                @for (w of rep.warnings; track w.code) { <li class="text-ui text-warning"><span aria-hidden="true">! </span>Warning: {{ w.text }} ({{ w.count }})</li> }
              </ul>
            }
            @if (rep.tooLarge.length > 0) {
              <ul class="flex flex-col gap-0.5" aria-label="Stored as files" data-testid="import-report-toolarge">
                @for (row of rep.tooLarge; track row.sourceId) { <li class="text-ui-sm text-text-muted"><q class="font-mono text-text">{{ row.title }}</q> ({{ row.size }}): {{ row.reason }}</li> }
              </ul>
            }
            @if (rep.failed.length > 0) {
              <ul class="flex flex-col gap-0.5" aria-label="Items that failed" data-testid="import-report-failed">
                @for (row of rep.failed; track row.sourceId) { <li class="text-ui-sm text-error"><span aria-hidden="true">x </span><code class="font-mono">{{ row.sourceId }}</code>: {{ row.reason }}</li> }
              </ul>
            }
            <div><button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="import-report-close" (click)="report.set(null)">Close the report</button></div>
          </div>
        }

        <div class="flex flex-col gap-1">
          <div class="flex items-center gap-2">
            <h4 class="text-ui font-semibold text-text">Past imports</h4>
            <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="import-refresh" [disabled]="refreshing()" (click)="refresh()">Refresh</button>
          </div>
          @if (loaded() && rows().length === 0) { <p class="text-ui text-text-muted" data-testid="import-runs-empty">No imports yet.</p> }
          <ul class="flex flex-col gap-1" aria-label="Past imports">
            @for (row of rows(); track row.id) {
              <li class="flex flex-col gap-1 rounded-sm border border-border bg-panel px-2 py-1 text-ui" data-testid="import-row">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-semibold text-text">{{ row.source }}</span>
                  <app-savesphere-connection-state [state]="row.state" />
                  <span class="text-ui-sm text-text-muted">{{ row.when }}</span>
                </div>
                @if (row.fileName) { <span class="text-ui-sm text-text-muted">File: <code class="font-mono">{{ row.fileName }}</code></span> }
                <span class="text-ui-sm text-text-muted">{{ row.summary }}</span>
                <div class="flex flex-wrap gap-2">
                  @if (row.canReview) { <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="import-row-review" (click)="open(row.id)">Review</button> }
                  @if (row.busy) { <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="import-row-watch" (click)="open(row.id)">Follow progress</button> }
                  @if (row.canCancel) { <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="import-row-cancel" (click)="cancel(row.id)">Cancel</button> }
                  @if (row.hasReport) { <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated" data-testid="import-row-report" (click)="showReport(row.id)">Report</button> }
                </div>
              </li>
            }
          </ul>
        </div>
      </section>
    }
  `,
})
export class SaveSphereImportPanel {
  private readonly admin = inject(HUB_ADMIN);
  private readonly pollBase = inject(SAVESPHERE_POLL_MS);

  protected readonly supported = this.admin.listImportSources !== undefined && this.admin.stageImportRun !== undefined && this.admin.uploadImportArchive !== undefined;
  protected readonly commitClasses = IMPORT_COMMIT_CONSEQUENCE_CLASS;
  protected readonly noSources = NO_SOURCES_MESSAGE;
  protected readonly loaded = signal(false);
  protected readonly options = signal<readonly ImportSourceOption[]>(buildSourceOptions([]));
  protected readonly kind = signal('');
  protected readonly file = signal<File | null>(null);
  protected readonly fileProblem = signal('');
  protected readonly phase = signal<Phase>('idle');
  protected readonly uploadProgress = signal<{ receivedBytes: number; totalBytes: number } | null>(null);
  protected readonly resumeId = signal<string | null>(null);
  protected readonly runs = signal<readonly SaveSphereImportRun[]>([]);
  protected readonly tracked = signal<SaveSphereImportRun | null>(null);
  protected readonly preview = signal<ImportPreviewView | null>(null);
  protected readonly previewLoading = signal(false);
  protected readonly committing = signal(false);
  protected readonly report = signal<ImportReportView | null>(null);
  protected readonly announce = signal('');
  protected readonly error = signal('');
  protected readonly refreshing = signal(false);
  protected readonly connections = signal<readonly GraphConnection[]>([]);
  protected readonly connectionId = signal('');
  protected readonly includeInk = signal(false);
  protected readonly fetching = signal(false);
  protected readonly throttleNote = GRAPH_THROTTLE_NOTE;

  protected readonly anyAvailable = computed(() => this.options().some((option) => option.available));
  protected readonly selected = computed(() => this.options().find((option) => option.kind === this.kind()) ?? null);
  protected readonly choices = computed(() => graphConnectionChoices(this.connections(), this.kind()));
  protected readonly graphReady = computed(() => this.choices().some((choice) => choice.id === this.connectionId() && choice.usable));
  protected readonly graphNote = computed(() => (this.kind() === 'teams' ? TEAMS_GRAPH_NOTE : 'Your notebooks are read with the Microsoft account you linked. Only reading is requested; nothing in OneNote is changed.'));
  /** The review is for a run with content; a Microsoft run that has only been listed shows its listing instead. */
  protected readonly reviewable = computed(() => { const run = this.tracked(); return run !== null && isGraphRun(run) && run.graph.phase === 'listed' ? null : this.preview(); });
  protected readonly rows = computed(() => sortRuns(this.runs()).map(toRunRow));
  protected readonly uploadPct = computed(() => uploadPercent(this.uploadProgress()));
  protected readonly busyRun = computed(() => { const run = this.tracked(); return run !== null && isRunBusy(run.state); });
  protected readonly canCommit = computed(() => this.tracked()?.state === 'previewed' && canCommitPreview(this.preview(), this.committing()));

  private abort: AbortController | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pollDelay = this.pollBase;
  private destroyed = false;
  private starting = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.abort?.abort();
      this.clearPoll();
    });
    if (this.supported) void this.load();
  }

  protected graphOf = (run: SaveSphereImportRun) => (isGraphRun(run) ? run.graph : null);
  protected graphActs = graphActions;
  protected listingOf = (run: SaveSphereImportRun): string => (isGraphRun(run) ? graphListingLine(run.graph, run.sourceKind) : '');
  protected estimateOf = (run: SaveSphereImportRun): string => (isGraphRun(run) ? graphEstimateLine(run.graph) : '');
  protected notFetchedOf = (run: SaveSphereImportRun): string => (isGraphRun(run) && run.graph.phase === 'fetched' && (run.state === 'committing' || run.state === 'committed') ? notFetchedLine(run.graph, run.sourceKind) : '');
  protected stateOf = runStateViewOf;
  protected lineOf = runProgressLine;
  protected percentOf = runPercent;
  protected cancellable = (state: string): boolean => state === 'staged' || state === 'parsing' || state === 'previewed' || state === 'committing';

  private async load(): Promise<void> {
    try {
      const sources = await this.admin.listImportSources?.();
      this.options.set(buildSourceOptions(sources?.sources ?? []));
      this.runs.set((await this.admin.listImportRuns?.())?.runs ?? []);
      // The linked Microsoft accounts (for OneNote and Teams); not having the call or the list is not an error.
      try { this.connections.set((await this.admin.listGraphConnections?.())?.connections ?? []); } catch { this.connections.set([]); }
    } catch (e) {
      this.error.set(this.words(e, 'The import list could not be read.'));
    } finally {
      this.loaded.set(true);
    }
    const busy = this.runs().find((run) => isRunBusy(run.state));
    if (busy !== undefined && this.tracked() === null) this.track(busy);
  }

  protected async refresh(): Promise<void> {
    if (this.refreshing()) return;
    this.refreshing.set(true);
    try {
      this.runs.set((await this.admin.listImportRuns?.())?.runs ?? []);
      this.error.set('');
    } catch (e) {
      this.error.set(this.words(e, 'The import list could not be read.'));
    } finally {
      this.refreshing.set(false);
    }
  }

  protected chooseKind(kind: string): void {
    this.kind.set(kind);
    this.connectionId.set('');
    this.includeInk.set(false);
    this.file.set(null);
    this.fileProblem.set('');
    this.resumeId.set(null);
  }

  protected onFile(file: File | null): void {
    this.file.set(file);
    this.resumeId.set(null);
    const check = file === null ? { ok: true as const, fileName: '' } : checkImportFile(this.kind(), file);
    this.fileProblem.set(check.ok ? '' : check.message);
    if (!check.ok) this.file.set(null);
  }

  /** Upload, then stage. One run at a time from this panel; a double click is one call. */
  protected async start(): Promise<void> {
    const file = this.file();
    const check = checkImportFile(this.kind(), file);
    if (!check.ok || file === null) { this.fileProblem.set(check.ok ? '' : check.message); return; }
    if (this.phase() !== 'idle' || this.starting || this.admin.uploadImportArchive === undefined || this.admin.stageImportRun === undefined) return;
    this.starting = true;
    this.error.set('');
    this.report.set(null);
    this.phase.set('uploading');
    this.uploadProgress.set({ receivedBytes: 0, totalBytes: file.size });
    this.announce.set('Uploading the file.');
    this.abort = new AbortController();
    try {
      const uploaded = await this.admin.uploadImportArchive(file, {
        ...(this.resumeId() === null ? {} : { uploadId: this.resumeId() as string }),
        signal: this.abort.signal,
        onSession: (id) => this.resumeId.set(id),
        onProgress: (progress) => this.uploadProgress.set({ ...progress }),
      });
      this.phase.set('staging');
      this.announce.set('Upload finished. The Hub is reading the file.');
      const run = await this.admin.stageImportRun({ uploadId: uploaded.uploadId, sourceKind: this.kind(), fileName: check.fileName });
      this.resumeId.set(null);
      this.file.set(null);
      this.track(run);
      this.upsert(run);
    } catch (e) {
      const code = e instanceof HubAdminError ? e.code : '';
      if (this.abort?.signal.aborted) this.announce.set('Stopped. Starting again resumes the upload.');
      else {
        // The upload id survives a network failure (resume); a refusal of the staging itself ends it.
        if (code !== 'network') this.resumeId.set(null);
        this.error.set(this.words(e, 'The import could not be started. Nothing was imported.'));
      }
    } finally {
      this.phase.set('idle');
      this.uploadProgress.set(null);
      this.abort = null;
      this.starting = false;
    }
  }

  protected stopUpload(): void { this.abort?.abort(); }

  /** Starts the listing of a OneNote or Teams run from a linked connection. The listing fetches no content; the owner sees the counts and the estimate first. */
  protected async startGraph(): Promise<void> {
    if (this.phase() !== 'idle' || this.starting || !this.graphReady() || this.admin.startGraphImportRun === undefined) return;
    const sourceKind = this.kind();
    if (sourceKind !== 'onenote' && sourceKind !== 'teams') return;
    this.starting = true;
    this.error.set('');
    this.report.set(null);
    this.phase.set('staging');
    this.announce.set('Listing what Microsoft has.');
    try {
      const run = await this.admin.startGraphImportRun({ connectionId: this.connectionId(), sourceKind, ...(sourceKind === 'onenote' && this.includeInk() ? { includeInk: true } : {}) });
      this.track(run);
      this.upsert(run);
    } catch (e) {
      this.error.set(this.words(e, 'The import could not be started. Nothing was imported.'));
    } finally {
      this.phase.set('idle');
      this.starting = false;
    }
  }

  /** Start, resume or finish the fetch. The listing's own digest is sent for the first start; a resume sends the fixed placeholder the Hub accepts while fetching. */
  protected async fetchGraph(run: SaveSphereImportRun, finishNow: boolean): Promise<void> {
    if (this.fetching() || this.admin.fetchImportRun === undefined) return;
    const digest = isGraphRun(run) && run.graph.phase === 'listed' ? this.preview()?.digest : GRAPH_RESUME_DIGEST;
    if (digest === undefined) return;
    this.fetching.set(true);
    this.error.set('');
    try {
      const next = await this.admin.fetchImportRun(run.id, { digest, ...(finishNow ? { finishNow: true } : {}) });
      this.preview.set(null);
      this.track(next);
      this.upsert(next);
    } catch (e) {
      const code = e instanceof HubAdminError ? e.code : '';
      if (code === 'stale-plan') { this.preview.set(null); void this.loadPreview(run.id); }
      this.error.set(this.words(e, 'Fetching did not start. Nothing was imported.'));
    } finally {
      this.fetching.set(false);
    }
  }

  /** Follow a run: poll while the Hub works on it, load the review when it is ready. */
  protected async open(id: string): Promise<void> {
    try {
      const run = await this.admin.getImportRun?.(id);
      if (run !== undefined) { this.report.set(null); this.track(run); this.upsert(run); }
    } catch (e) {
      this.error.set(this.words(e, 'That import could not be read.'));
    }
  }

  private track(run: SaveSphereImportRun): void {
    const previous = this.tracked();
    const changed = previous === null || previous.id !== run.id || previous.state !== run.state || previous.commit.done !== run.commit.done || previous.staged.items !== run.staged.items;
    if (previous?.id !== run.id) { this.preview.set(null); this.pollDelay = this.pollBase; }
    this.tracked.set(run);
    this.clearPoll();
    if (run.state === 'previewed' && this.preview() === null && !this.previewLoading()) void this.loadPreview(run.id);
    if (changed) this.announce.set(`${runStateView(run.state).label}. ${runProgressLine(run)}`);
    if (isRunBusy(run.state) || isGraphBusy(run)) {
      this.pollDelay = nextPollDelay(this.pollDelay, changed, this.pollBase, this.pollBase * 5);
      this.pollTimer = setTimeout(() => void this.poll(run.id), this.pollDelay);
    } else if (run.state !== 'previewed') {
      this.preview.set(null);
    }
  }

  private async poll(id: string): Promise<void> {
    this.pollTimer = null;
    if (this.destroyed || this.tracked()?.id !== id) return;
    try {
      const run = await this.admin.getImportRun?.(id);
      if (run !== undefined && !this.destroyed && this.tracked()?.id === id) { this.track(run); this.upsert(run); }
    } catch (e) {
      // A failed poll is not a failed import: say so once and keep asking, more slowly.
      this.error.set(this.words(e, 'The progress could not be read. Trying again.'));
      this.pollDelay = nextPollDelay(this.pollDelay, false, this.pollBase, this.pollBase * 5);
      if (!this.destroyed) this.pollTimer = setTimeout(() => void this.poll(id), this.pollDelay);
    }
  }

  private clearPoll(): void {
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private async loadPreview(id: string): Promise<void> {
    if (this.admin.previewImportRun === undefined) return;
    this.previewLoading.set(true);
    try {
      const preview = await this.admin.previewImportRun(id);
      if (this.tracked()?.id === id) this.preview.set(toImportPreviewView(preview));
    } catch (e) {
      this.error.set(this.words(e, 'The review could not be loaded.'));
    } finally {
      this.previewLoading.set(false);
    }
  }

  /** Step two. Only from a review that is on screen, with that review's digest; the guard is set before the first await, so a double click is one call. */
  protected async commit(): Promise<void> {
    const run = this.tracked();
    const preview = this.preview();
    if (run === null || preview === null || run.state !== 'previewed' || run.id !== preview.runId || !canCommitPreview(preview, this.committing()) || this.admin.commitImportRun === undefined) return;
    this.committing.set(true);
    this.error.set('');
    try {
      const next = await this.admin.commitImportRun(run.id, preview.digest);
      this.preview.set(null);
      this.track(next);
      this.upsert(next);
    } catch (e) {
      const code = e instanceof HubAdminError ? e.code : '';
      if (code === 'stale-plan' || code === 'import-run-state' || code === 'conflict') { this.preview.set(null); void this.loadPreview(run.id); }
      this.error.set(this.words(e, 'The import did not start. Nothing was imported.'));
    } finally {
      this.committing.set(false);
    }
  }

  protected async cancel(id: string): Promise<void> {
    if (this.admin.cancelImportRun === undefined) return;
    try {
      const run = await this.admin.cancelImportRun(id);
      this.upsert(run);
      if (this.tracked()?.id === id) { this.preview.set(null); this.track(run); }
      this.announce.set('Cancelled. Nothing more will be imported.');
    } catch (e) {
      this.error.set(this.words(e, 'The import could not be cancelled.'));
    }
  }

  protected async showReport(id: string): Promise<void> {
    try {
      const report = await this.admin.getImportReport?.(id);
      if (report !== undefined) this.report.set(toImportReportView(report));
    } catch (e) {
      this.error.set(this.words(e, 'The report could not be read.'));
    }
  }

  private upsert(run: SaveSphereImportRun): void {
    this.runs.update((list) => (list.some((entry) => entry.id === run.id) ? list.map((entry) => (entry.id === run.id ? run : entry)) : [run, ...list]));
  }

  private words(e: unknown, fallback: string): string {
    return e instanceof HubAdminError ? refusalWords(e.code, fallback) : fallback;
  }
}
