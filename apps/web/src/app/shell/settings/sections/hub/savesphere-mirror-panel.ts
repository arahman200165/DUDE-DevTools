import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import type { DesktopMirrorGrantStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { PLATFORM_BRIDGE } from '../../../../core/platform/platform-bridge.adapter';
import {
  MIRROR_ATTENTION_PAGE, MIRROR_CHANGE_NOTE, MIRROR_INCOMING_SENTENCE, MIRROR_NOTEBOOKS_UNAVAILABLE, MIRROR_REVIEW_TTL_MS, MIRROR_STANDING_SENTENCE, MIRROR_STOP_NOTE,
  buildMirrorScope, canConfirmMirror, mirrorErrorWords, scopeToInput, toMirrorAttentionList, toMirrorPreviewView, toMirrorStatusView, toNotebookOptions,
  type MirrorAttentionList, type MirrorNotebookOption, type MirrorPreviewView, type MirrorTone,
} from '../../../../core/savesphere/mirror/savesphere-mirror';
import { WorkDeviceService } from '../../../../core/savesphere/savesphere-work-device.service';
import { employerReminderRequired } from '../../../../core/savesphere/savesphere-work-device';
import { EmployerPolicyReminder } from '../../../../shared/components/employer-policy-reminder/employer-policy-reminder';

const TONE_CLASS: Readonly<Record<MirrorTone, string>> = { ok: 'text-success', busy: 'text-accent', warn: 'text-warning', error: 'text-error' };

/**
 * Settings > SaveSphere > Markdown mirror (desktop; 32-SS3, Milestone 919 part B; PD-195). Shown only where the desktop bridge has `savesphereMirror` and `fs`. A grant writes the owner's notes and
 * bookmarks into a folder as Markdown files and keeps them current, so it is a previewed two-step action of class `filesystem-write` (the Destructive-Action Contract): the native folder picker
 * (`fs.pickDirectory`) grants one folder, "Preview" counts what would be written and writes nothing, and only "Start mirroring" in that preview, with its single-use 60 second token and, on a work device, the
 * acknowledged employer reminder, creates the grant. Changing the notebooks of a grant is the same two steps again (the folder is picked again: main only accepts a picked path). "Stop mirroring" only
 * removes authority: it is one step, the files stay and nothing is deleted. Every sentence is fixed text (`savesphere-mirror.ts`); folder and notebook names and sample paths are data in their own
 * elements; each grant's status is a glyph and a word in a polite live region.
 */
@Component({
  selector: 'app-savesphere-mirror-panel',
  imports: [EmployerPolicyReminder],
  template: `
    @if (supported) {
      <section data-setting class="flex flex-col gap-2" data-testid="mirror" aria-labelledby="mirror-h">
        <h3 id="mirror-h" class="text-ui-sm font-semibold text-text">Markdown mirror</h3>
        <p class="text-ui text-text-muted">Write your notes and bookmarks to a folder on this computer as Markdown files, and keep them up to date as you edit.</p>
        <p class="text-ui text-text-muted" data-testid="mirror-standing">{{ standing }}</p>
        <p class="text-ui text-text-muted" data-testid="mirror-incoming-explain">{{ incomingSentence }}</p>
        <div role="status" aria-live="polite" class="text-ui text-text" data-testid="mirror-live">{{ announce() }}</div>
        @if (error()) { <p class="text-ui text-error" role="alert" data-testid="mirror-error"><span aria-hidden="true">x </span>{{ error() }}</p> }
        @if (done()) { <p class="text-ui text-success" data-testid="mirror-done"><span aria-hidden="true">+ </span>{{ done() }}</p> }

        @if (views().length > 0) {
          <ul class="flex flex-col gap-2" aria-label="Mirrored folders" data-testid="mirror-grants">
            @for (view of views(); track view.grantId) {
              <li class="flex flex-col gap-1 rounded-sm border border-border bg-panel p-2" data-testid="mirror-grant">
                <p class="text-ui text-text">Folder: <code class="break-all font-mono text-ui-sm" data-testid="mirror-grant-folder">{{ view.folderName }}</code> <span class="text-text-muted" data-testid="mirror-grant-scope">{{ view.scope }}</span></p>
                <p role="status" aria-live="polite" class="text-ui font-semibold" [class]="toneClass[view.tone]" data-testid="mirror-grant-status">
                  <span aria-hidden="true">{{ view.glyph }} </span>{{ view.word }}@if (view.progress) { <span class="font-normal text-text-muted"> {{ view.progress }}</span> }
                </p>
                <p class="text-ui text-text-muted" data-testid="mirror-grant-written">{{ view.written }}@if (view.lastWritten) { {{ ' ' + view.lastWritten }} }</p>
                @if (view.folderNote) { <p class="text-ui text-warning"><span aria-hidden="true">! </span>{{ view.folderNote }}</p> }
                @if (view.errorNote) { <p class="text-ui text-warning" data-testid="mirror-grant-error"><span aria-hidden="true">! </span>{{ view.errorNote }}</p> }
                @if (view.attention) { <p class="text-ui text-warning" data-testid="mirror-grant-attention"><span aria-hidden="true">! </span>{{ view.attention }}</p> }
                @if (view.incoming) { <p class="text-ui" [class]="toneClass[view.incomingTone]" data-testid="mirror-grant-incoming">{{ view.incoming }}</p> }
                @if (view.conflicts) { <p class="text-ui text-warning" data-testid="mirror-grant-conflicts"><span aria-hidden="true">! </span>{{ view.conflicts }}</p> }
                @if (view.tooLarge) { <p class="text-ui text-warning" data-testid="mirror-grant-toolarge"><span aria-hidden="true">! </span>{{ view.tooLarge }}</p> }
                @if (view.gone) { <p class="text-ui text-text-muted" data-testid="mirror-grant-gone">{{ view.gone }}</p> }
                @if (view.attention) {
                  <div>
                    <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="mirror-attention-toggle" [attr.aria-expanded]="attention()[view.grantId] !== undefined" (click)="toggleAttention(view.grantId)">
                      {{ attention()[view.grantId] === undefined ? 'Show these files' : 'Hide these files' }}
                    </button>
                  </div>
                  @if (attention()[view.grantId]; as list) {
                    <ul class="flex flex-col gap-1" aria-label="Files that need attention" data-testid="mirror-attention-list">
                      @for (row of list.rows; track row.itemId) {
                        <li class="flex flex-col gap-0.5 rounded-sm border border-border p-1" data-testid="mirror-attention-row">
                          <code class="break-all font-mono text-ui-sm text-text" data-testid="mirror-attention-path">{{ row.path }}</code>
                          <span class="text-ui-sm text-text-muted" data-testid="mirror-attention-sentence">{{ row.sentence }}</span>
                          @if (row.hasConflictFile) {
                            <span><button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui-sm text-text hover:bg-panel-elevated" data-testid="mirror-open-conflict" (click)="openConflict(view.grantId, row.itemId)">Open conflict file</button></span>
                          }
                        </li>
                      } @empty { <li class="text-ui-sm text-text-muted">Nothing needs attention now.</li> }
                      @if (list.more) { <li class="text-ui-sm text-text-muted" data-testid="mirror-attention-more">{{ list.more }}</li> }
                    </ul>
                  }
                }
                @if (view.recycled) { <p class="text-ui text-text-muted" data-testid="mirror-grant-recycled">{{ view.recycled }}</p> }
                @if (view.released) { <p class="text-ui text-text-muted" data-testid="mirror-grant-released">{{ view.released }}</p> }
                @if (view.workNote) { <p class="text-ui text-text-muted" data-testid="mirror-grant-work">{{ view.workNote }}</p> }
                <div class="flex flex-wrap items-center gap-2">
                  <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="mirror-change" [disabled]="busy() || confirming()" (click)="chooseFolder(view.grantId)">Change notebooks...</button>
                  <button type="button" class="rounded-sm border border-error px-2 py-0.5 text-ui text-error hover:bg-panel-elevated disabled:opacity-50" data-testid="mirror-stop" [disabled]="stopping().has(view.grantId)" (click)="stop(view.grantId)">Stop mirroring</button>
                  <span class="text-ui-sm text-text-muted" data-testid="mirror-stop-note">{{ stopNote }}</span>
                </div>
              </li>
            }
          </ul>
        }

        @if (folderName() === null) {
          <div><button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="mirror-pick" [disabled]="busy() || confirming()" (click)="chooseFolder(null)">
            {{ busy() ? 'Opening the folder picker...' : 'Choose folder...' }}
          </button></div>
        } @else {
          <div class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" data-testid="mirror-setup">
            <p class="text-ui text-text">Folder: <code class="break-all font-mono text-ui-sm" data-testid="mirror-folder">{{ folderName() }}</code></p>
            @if (changing()) { <p class="text-ui text-text-muted" data-testid="mirror-change-note">{{ changeNote }}</p> }
            <fieldset class="flex flex-col gap-1" [disabled]="busy() || confirming()">
              <legend class="text-ui text-text">Which notebooks</legend>
              <label class="flex items-center gap-2 text-ui text-text">
                <input type="checkbox" class="accent-accent" data-testid="mirror-all" [checked]="all()" [disabled]="!notebooksReady()" (change)="setAll($any($event.target).checked)" />
                <span>All notebooks</span>
              </label>
              @if (!notebooksReady()) { <p class="text-ui text-text-muted" data-testid="mirror-notebooks-unavailable">{{ notebooksUnavailable }}</p> }
              @else if (!all()) {
                <ul class="flex max-h-48 flex-col gap-0.5 overflow-auto" aria-label="Notebooks" data-testid="mirror-notebooks">
                  @for (nb of notebooks(); track nb.id) {
                    <li><label class="flex items-center gap-2 text-ui text-text">
                      <input type="checkbox" class="accent-accent" [attr.data-testid]="'mirror-nb-' + nb.id" [checked]="chosen().has(nb.id)" (change)="toggle(nb.id, $any($event.target).checked)" />
                      <span>{{ nb.label }}</span>
                    </label></li>
                  } @empty { <li class="text-ui text-text-muted">There are no notebooks yet.</li> }
                </ul>
              }
            </fieldset>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="mirror-preview" [disabled]="busy() || confirming()" (click)="preview()">
                {{ busy() ? 'Counting...' : (expired() ? 'Preview again' : 'Preview') }}
              </button>
              <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="mirror-cancel" [disabled]="confirming()" (click)="cancel()">Cancel</button>
            </div>
          </div>
        }

        @if (review(); as r) {
          <div class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" data-testid="mirror-review">
            <p class="text-ui text-text">Folder: <code class="break-all font-mono text-ui-sm" data-testid="mirror-review-folder">{{ r.folderName }}</code></p>
            <p class="text-ui text-text" data-testid="mirror-summary">{{ r.summary }}</p>
            <p class="text-ui text-text" data-testid="mirror-notebook-sentence">{{ r.notebookSentence }}</p>
            <ul class="flex flex-wrap gap-x-3 gap-y-0.5" aria-label="Notebooks included" data-testid="mirror-review-notebooks">
              @for (name of r.notebooks; track $index) { <li class="text-ui-sm text-text-muted">{{ name }}</li> }
              @if (r.moreNotebooks) { <li class="text-ui-sm text-text-muted">{{ r.moreNotebooks }}</li> }
            </ul>
            @if (r.changeNote) { <p class="text-ui text-text-muted" data-testid="mirror-review-change">{{ r.changeNote }}</p> }
            @if (r.collisions) { <p class="text-ui text-warning" data-testid="mirror-collisions"><span aria-hidden="true">! </span>{{ r.collisions }}</p> }
            @if (r.lengthened) { <p class="text-ui text-text-muted" data-testid="mirror-lengthened">{{ r.lengthened }}</p> }
            @if (r.flattened) { <p class="text-ui text-text-muted" data-testid="mirror-flattened">{{ r.flattened }}</p> }
            @if (r.fileItems) { <p class="text-ui text-text-muted" data-testid="mirror-file-items">{{ r.fileItems }}</p> }
            @if (r.truncated) { <p class="text-ui text-warning" role="status"><span aria-hidden="true">! </span>{{ r.truncated }}</p> }
            <ul class="flex flex-col gap-0.5" aria-label="First files" data-testid="mirror-samples">
              @for (path of r.samples; track $index) { <li class="break-all font-mono text-ui-sm text-text-muted">{{ path }}</li> }
            </ul>
            <p class="text-ui text-text-muted" data-testid="mirror-nothing">{{ r.nothingWritten }}</p>
            @if (reminderNeeded()) { <app-employer-policy-reminder feature="mirror" [(acknowledged)]="acknowledged" /> }
            @if (expired()) { <p class="text-ui text-warning" role="status" data-testid="mirror-expired"><span aria-hidden="true">! </span>This preview expired. Choose "Preview again".</p> }
            <div class="flex flex-wrap gap-2">
              <button type="button" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="mirror-start" [disabled]="!canStart()" (click)="start()">
                {{ confirming() ? 'Starting...' : (r.change ? 'Change notebooks' : 'Start mirroring') }}
              </button>
            </div>
          </div>
        }
      </section>
    }
  `,
})
export class SaveSphereMirrorPanel {
  private readonly platform = inject(PLATFORM_BRIDGE);
  private readonly work = inject(WorkDeviceService);

  protected readonly supported = this.platform.get()?.savesphereMirror !== undefined && this.platform.get()?.fs !== undefined;
  protected readonly standing = MIRROR_STANDING_SENTENCE;
  protected readonly stopNote = MIRROR_STOP_NOTE;
  protected readonly incomingSentence = MIRROR_INCOMING_SENTENCE;
  protected readonly changeNote = MIRROR_CHANGE_NOTE;
  protected readonly notebooksUnavailable = MIRROR_NOTEBOOKS_UNAVAILABLE;
  protected readonly toneClass = TONE_CLASS;

  protected readonly grants = signal<readonly DesktopMirrorGrantStatus[]>([]);
  /** The needs-attention lists the owner opened, by grant (data from `listAttention`, refreshed when the status changes). */
  protected readonly attention = signal<Readonly<Record<string, MirrorAttentionList | undefined>>>({});
  protected readonly views = computed(() => this.grants().map((grant) => toMirrorStatusView(grant)));
  protected readonly folderName = signal<string | null>(null);
  /** The grant whose notebooks are being changed, or null for a new folder. */
  protected readonly changing = signal<string | null>(null);
  protected readonly all = signal(true);
  protected readonly chosen = signal<ReadonlySet<string>>(new Set());
  protected readonly notebooks = signal<readonly MirrorNotebookOption[]>([]);
  protected readonly notebooksReady = signal(false);
  protected readonly review = signal<MirrorPreviewView | null>(null);
  protected readonly expired = signal(false);
  protected readonly acknowledged = signal(false);
  protected readonly busy = signal(false);
  protected readonly confirming = signal(false);
  protected readonly stopping = signal<ReadonlySet<string>>(new Set());
  protected readonly announce = signal('');
  protected readonly error = signal('');
  protected readonly done = signal('');
  protected readonly reminderNeeded = computed(() => employerReminderRequired('mirror', { workDevice: this.work.enabled() }));
  protected readonly canStart = computed(() => this.review() !== null && !this.expired() && !this.busy() && !this.confirming() && (!this.reminderNeeded() || this.acknowledged()));

  /** What main handed to the picker: kept out of every signal and every template. */
  private rootPath: string | null = null;
  private token: string | null = null;
  private arrivedAt: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    const mirror = this.platform.get()?.savesphereMirror;
    if (!this.supported || mirror === undefined) return;
    const unsubscribe = mirror.onStatusChanged((status) => { this.grants.set(status.grants); this.refreshAttention(); });
    inject(DestroyRef).onDestroy(() => { unsubscribe(); this.clearTimer(); });
    void mirror.status().then((result) => { if (result.ok) this.grants.set(result.result.grants); }, () => undefined);
  }

  /** Opens or closes the list of the files that need attention (the main process answers with data: paths and closed reasons). */
  protected async toggleAttention(grantId: string): Promise<void> {
    if (this.attention()[grantId] !== undefined) {
      this.attention.update((lists) => ({ ...lists, [grantId]: undefined }));
      return;
    }
    await this.loadAttention(grantId);
  }

  private async loadAttention(grantId: string): Promise<void> {
    const mirror = this.platform.get()?.savesphereMirror;
    if (mirror === undefined) return;
    try {
      const result = await mirror.listAttention({ grantId, limit: MIRROR_ATTENTION_PAGE });
      if (result.ok) this.attention.update((lists) => ({ ...lists, [grantId]: toMirrorAttentionList(result.result.entries, result.result.total) }));
    } catch {
      // The main process is not answering: the list stays as it was.
    }
  }

  /** A list the owner opened follows the status; a grant that is gone drops its list. */
  private refreshAttention(): void {
    const open = Object.entries(this.attention()).filter(([, list]) => list !== undefined).map(([grantId]) => grantId);
    const live = new Set(this.grants().map((grant) => grant.grantId));
    for (const grantId of open) {
      if (live.has(grantId)) void this.loadAttention(grantId);
      else this.attention.update((lists) => ({ ...lists, [grantId]: undefined }));
    }
  }

  /** Shows the conflict copy in the file manager. Main resolves the path itself from its journal; no path is sent from here. */
  protected async openConflict(grantId: string, itemId: string): Promise<void> {
    const mirror = this.platform.get()?.savesphereMirror;
    if (mirror === undefined) return;
    this.error.set('');
    try {
      const result = await mirror.showConflict({ grantId, itemId });
      if (!result.ok || !result.result.shown) this.error.set('The conflict file could not be shown. It may have been moved or deleted.');
    } catch {
      this.error.set(mirrorErrorWords('unavailable'));
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Forgets the preview and its token (spent either way). */
  private dropReview(): void {
    this.review.set(null);
    this.token = null;
    this.arrivedAt = null;
    this.expired.set(false);
    this.clearTimer();
  }

  private reset(): void {
    this.dropReview();
    this.folderName.set(null);
    this.changing.set(null);
    this.rootPath = null;
    this.acknowledged.set(false);
  }

  private async loadNotebooks(): Promise<void> {
    const replica = this.platform.get()?.savesphere;
    this.notebooksReady.set(false);
    this.notebooks.set([]);
    if (replica === undefined) return;
    try {
      const result = await replica.listCollections({});
      if (!result.ok) return;
      this.notebooks.set(toNotebookOptions(result.result));
      this.notebooksReady.set(true);
    } catch {
      // The replica is not answering: only "All notebooks" is offered.
    }
  }

  /** Step zero: the native folder picker. For a grant, starts a change of its notebooks (the folder is picked again). Writes nothing. */
  protected async chooseFolder(grantId: string | null): Promise<void> {
    const bridge = this.platform.get();
    if (this.busy() || this.confirming() || bridge?.fs === undefined) return;
    this.busy.set(true);
    this.error.set('');
    this.done.set('');
    try {
      const picked = await bridge.fs.pickDirectory();
      if (picked.canceled) { this.announce.set('No folder was chosen.'); return; }
      this.dropReview();
      this.rootPath = picked.rootPath;
      this.folderName.set(picked.rootName);
      this.changing.set(grantId);
      this.acknowledged.set(false);
      await this.loadNotebooks();
      const grant = grantId === null ? undefined : this.grants().find((candidate) => candidate.grantId === grantId);
      const start = grant === undefined ? { all: true, notebookIds: [] as readonly string[] } : scopeToInput(grant.scope);
      this.all.set(start.all || !this.notebooksReady());
      this.chosen.set(new Set(start.notebookIds));
      this.announce.set('Choose the notebooks, then Preview. Nothing is written until you start mirroring.');
    } catch {
      this.reset();
      this.error.set(mirrorErrorWords('unavailable'));
    } finally {
      this.busy.set(false);
    }
  }

  protected setAll(value: boolean): void {
    this.all.set(value);
    this.invalidate();
  }

  protected toggle(id: string, value: boolean): void {
    const next = new Set(this.chosen());
    if (value) next.add(id); else next.delete(id);
    this.chosen.set(next);
    this.invalidate();
  }

  /** A preview belongs to the notebooks it counted: changing them needs a new preview. */
  private invalidate(): void {
    if (this.review() === null && this.token === null) return;
    this.dropReview();
    this.announce.set('The notebooks changed. Preview again.');
  }

  /** Step one: counts what would be written. Writes nothing. */
  protected async preview(): Promise<void> {
    const mirror = this.platform.get()?.savesphereMirror;
    const rootPath = this.rootPath;
    if (this.busy() || this.confirming() || mirror === undefined || rootPath === null) return;
    const scope = buildMirrorScope({ all: this.all(), notebookIds: [...this.chosen()] });
    if (!scope.ok) { this.error.set(scope.message); return; }
    this.busy.set(true);
    this.error.set('');
    this.done.set('');
    this.dropReview();
    try {
      const result = await mirror.preview({ rootPath, scope: scope.scope });
      if (!result.ok) {
        if (result.error.code === 'forbidden') this.reset();
        this.error.set(mirrorErrorWords(result.error.code));
        return;
      }
      this.token = result.result.token;
      this.arrivedAt = Date.now();
      this.review.set(toMirrorPreviewView(result.result));
      this.clearTimer();
      this.timer = setTimeout(() => this.expire(), MIRROR_REVIEW_TTL_MS);
      this.announce.set('Review the preview below. Nothing has been written yet.');
    } catch {
      this.error.set(mirrorErrorWords('unavailable'));
    } finally {
      this.busy.set(false);
    }
  }

  private expire(): void {
    if (this.review() === null) return;
    this.token = null;
    this.expired.set(true);
    this.announce.set('The preview expired. Preview again.');
  }

  protected cancel(): void {
    if (this.confirming()) return;
    this.reset();
    this.announce.set('');
  }

  /** Step two: the one call that creates (or changes) the grant. The checks run again here whatever the button looked like; the token is spent either way, and the guard is set before the await, so a double click is one call. */
  protected async start(): Promise<void> {
    const mirror = this.platform.get()?.savesphereMirror;
    const check = canConfirmMirror({
      hasToken: this.token !== null, arrivedAt: this.arrivedAt, now: Date.now(), busy: this.busy() || this.confirming(), workDevice: this.work.enabled(), acknowledged: this.acknowledged(),
    });
    if (!check.ok) {
      if (check.reason === 'expired') this.expire();
      if (check.reason === 'expired' || check.reason === 'reminder') this.error.set(check.message);
      return;
    }
    const token = this.token;
    if (mirror === undefined || token === null) return;
    this.confirming.set(true);
    this.token = null;
    this.error.set('');
    this.announce.set('Starting the mirror.');
    try {
      const result = await mirror.confirm({ token });
      this.dropReview();
      if (result.ok) {
        this.grants.set(result.result.grants);
        this.reset();
        this.done.set('Mirroring started. Files are written to the folder as your notes are caught up; the status above shows how far it is.');
        this.announce.set('Mirroring started.');
      } else {
        this.error.set(mirrorErrorWords(result.error.code));
      }
    } catch {
      this.dropReview();
      this.error.set(mirrorErrorWords('unavailable'));
    } finally {
      this.confirming.set(false);
    }
  }

  /** One step: only removes authority. The files stay and nothing is deleted. */
  protected async stop(grantId: string): Promise<void> {
    const mirror = this.platform.get()?.savesphereMirror;
    if (mirror === undefined || this.stopping().has(grantId)) return;
    this.stopping.update((set) => new Set(set).add(grantId));
    this.error.set('');
    this.done.set('');
    try {
      const result = await mirror.revoke({ grantId });
      if (result.ok) {
        this.grants.set(result.result.grants);
        if (this.changing() === grantId) this.reset();
        this.done.set('Mirroring stopped. The files stay in the folder and nothing was deleted.');
        this.announce.set('Mirroring stopped.');
      } else {
        this.error.set(mirrorErrorWords(result.error.code));
      }
    } catch {
      this.error.set(mirrorErrorWords('unavailable'));
    } finally {
      this.stopping.update((set) => { const next = new Set(set); next.delete(grantId); return next; });
    }
  }
}
