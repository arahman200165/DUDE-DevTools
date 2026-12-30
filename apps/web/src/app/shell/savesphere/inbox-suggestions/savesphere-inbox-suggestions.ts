import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereNearDuplicatesResponse, SaveSphereOrganizeFieldKind, SaveSphereOrganizeProposal } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { describeHubError } from '../../hub/hub-utils';
import {
  PIN_EXPLANATION, PIN_LABELS, STALE_NOTE, acceptOutcomeText, acceptRequest, acceptableKinds, buildEdits, buildFieldRows, confidenceBand, confidenceText, duplicateDiffText, duplicatesOf, editDraftFor,
  meterPercent, neverTagsFor, organizeErrorText, organizeOutcome, rejectOutcomeText, rejectRequest, toggleNever, undoOutcomeText,
  type EditDraft, type SuggestionFieldRow,
} from './organize-view';
import { SaveSphereFilingGuard } from '../sharing/savesphere-filing-guard';

type Kind = SaveSphereOrganizeFieldKind;

interface Editing {
  readonly kind: Kind;
  readonly draft: EditDraft;
  readonly error: string;
}

/**
 * The AI organization suggestions of one item (32-SS5, Milestone 1032, PD-257; Hub web only, lazy: the inbox and the item page mount it behind `@defer`). It reads the item's open proposal and shows, per field (title,
 * type, tags with new tags marked, notebook, links, properties), the proposed value, how sure the AI is (words and a meter, never color alone), its one-line reason and Accept, Edit and Reject; plus Accept all and
 * Reject all, a "never suggest this tag" choice on tags, a pin note where the owner pinned a field, and "Looks like ..." for a near-duplicate. NOTHING is applied without a click on Accept (there is no automatic path in this
 * component), an accept is ONE undoable revision attributed to AI and answered with an Undo button, a stale proposal can only be refreshed, and the AI never merges: a near-duplicate only opens that item. Every string of
 * the proposal (title, reason, tag, label) is rendered as text by interpolation, never as HTML.
 */
@Component({
  selector: 'app-savesphere-inbox-suggestions',
  imports: [RouterLink],
  template: `
    <section class="flex flex-col gap-2" aria-label="AI suggestions for this item" data-testid="suggestions">
      <div role="status" aria-live="polite" class="text-ui" data-testid="suggestions-notice">
        @if (notice(); as n) {
          <p [class]="n.kind === 'error' ? 'text-error' : 'text-text'" [attr.role]="n.kind === 'error' ? 'alert' : null">
            {{ n.text }}
            @if (noticeLink(); as link) {
              <a [routerLink]="link === 'settings' ? '/savesphere/ai' : '/savesphere/processing'" class="text-accent hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="suggestions-notice-link">{{ link === 'settings' ? 'Open the AI settings' : 'Open Processing' }}</a>
            }
          </p>
        }
      </div>

      @if (applied(); as a) {
        <div class="flex flex-wrap items-center gap-2 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" role="group" aria-label="Applied suggestions" data-testid="suggestions-applied">
          <span class="min-w-0 text-text" data-testid="suggestions-applied-text">{{ a.text }}</span>
          <button type="button" class="dude-chip dude-chip-on" [disabled]="busy()" data-testid="suggestions-undo" (click)="undo()">Undo</button>
        </div>
      }

      @switch (status()) {
        @case ('loading') { <p class="text-ui text-text-muted" role="status" data-testid="suggestions-loading">Loading suggestions…</p> }
        @case ('error') {
          <p class="text-ui text-error" role="alert" data-testid="suggestions-error">{{ errorText() }} <button type="button" class="dude-chip dude-chip-off" (click)="load()">Retry</button></p>
        }
        @case ('unavailable') { <p class="text-ui text-text-muted" data-testid="suggestions-unavailable">Suggestions need your Hub.</p> }
        @default {
          @if (proposal(); as p) {
            @if (p.stale) {
              <div class="flex flex-wrap items-center gap-2 rounded-sm border border-warning bg-panel px-2 py-1.5 text-ui" data-testid="suggestions-stale">
                <span class="text-text">{{ staleNote }}</span>
                <button type="button" class="dude-chip dude-chip-on" [disabled]="busy()" data-testid="suggestions-refresh" (click)="refresh()">Content changed — refresh suggestions</button>
              </div>
            }
            @if (rows().length > 0) {
              <div class="flex flex-wrap items-center gap-2">
                <button type="button" class="dude-chip dude-chip-on" [disabled]="busy() || p.stale || acceptable().length === 0" data-testid="suggestions-accept-all" (click)="accept(acceptable())">Accept all</button>
                <button type="button" class="dude-chip dude-chip-off" [disabled]="busy()" data-testid="suggestions-reject-all" (click)="reject(allKinds())">Reject all</button>
                <span class="font-mono text-ui-xs text-text-muted" data-testid="suggestions-provenance">{{ provenance() }}</span>
              </div>
              <ul class="flex flex-col gap-2" aria-label="Suggested changes">
                @for (row of rows(); track row.kind) {
                  <li class="flex flex-col gap-1 rounded-sm border border-border bg-panel px-2 py-1.5" data-testid="suggestion-field" [attr.data-kind]="row.kind">
                    <div class="flex flex-wrap items-center gap-2">
                      <h4 class="text-ui font-semibold text-text">{{ row.label }}</h4>
                      @if (row.pinned; as pin) {
                        <span class="rounded-sm border border-border px-1 text-ui-xs text-text" data-testid="suggestion-pinned" [attr.title]="pinExplanation">Pinned: {{ pinLabel(pin) }}. {{ pinExplanation }}</span>
                      }
                      <span class="ml-auto flex flex-wrap items-center gap-1">
                        <button type="button" class="dude-chip dude-chip-on" [disabled]="busy() || p.stale || row.pinned !== null" [attr.aria-label]="'Accept ' + row.label.toLowerCase()" data-testid="suggestion-accept" (click)="accept([row.kind])">Accept</button>
                        @if (row.editable) {
                          <button type="button" class="dude-chip dude-chip-off" [disabled]="busy() || p.stale || row.pinned !== null" [attr.aria-label]="'Edit ' + row.label.toLowerCase() + ' before accepting'" [attr.aria-expanded]="editing()?.kind === row.kind" data-testid="suggestion-edit" (click)="startEdit(row)">Edit</button>
                        }
                        <button type="button" class="dude-chip dude-chip-off" [disabled]="busy()" [attr.aria-label]="'Reject ' + row.label.toLowerCase()" data-testid="suggestion-reject" (click)="reject([row.kind])">Reject</button>
                      </span>
                    </div>
                    <ul class="flex flex-col gap-1" [attr.aria-label]="row.label + ' suggested'">
                      @for (entry of row.entries; track entry.key) {
                        <li class="flex flex-col gap-0.5" data-testid="suggestion-entry">
                          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span class="min-w-0 break-words text-ui text-text" data-testid="suggestion-value">{{ entry.text }}</span>
                            @if (entry.isNew) {
                              <span class="rounded-sm border border-border px-1 text-ui-xs text-text" data-testid="suggestion-new">{{ row.kind === 'tags' ? 'New tag' : 'New notebook' }}</span>
                            }
                            <span class="flex items-center gap-1.5" data-testid="suggestion-confidence">
                              <span role="meter" class="block h-1.5 w-16 shrink-0 overflow-hidden rounded-sm border border-border bg-bg" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="meter(entry.confidence)" [attr.aria-valuetext]="confidence(entry.confidence)" [attr.aria-label]="'Confidence for ' + entry.text">
                                <span class="block h-full bg-accent" [style.width.%]="meter(entry.confidence)"></span>
                              </span>
                              <span class="text-ui-xs text-text" data-testid="suggestion-confidence-text" [attr.data-band]="band(entry.confidence)">{{ confidence(entry.confidence) }}</span>
                            </span>
                            @if (entry.tagName !== null) {
                              <label class="flex items-center gap-1 text-ui-xs text-text-muted">
                                <input type="checkbox" [checked]="never().has(entry.tagName)" [disabled]="busy()" data-testid="suggestion-never" (change)="toggleNeverTag(entry.tagName)" />
                                Never suggest this tag (applies when you reject)
                              </label>
                            }
                          </div>
                          <p class="text-ui-xs text-text-muted" data-testid="suggestion-reason">{{ entry.reason }}</p>
                        </li>
                      }
                    </ul>
                    @if (editing(); as e) {
                      @if (e.kind === row.kind) {
                        <form class="flex flex-col gap-1 rounded-sm border border-border bg-bg p-1.5" [attr.aria-label]="'Edit ' + row.label.toLowerCase()" data-testid="suggestion-editor" (submit)="saveEdit($event)">
                          @switch (row.kind) {
                            @case ('title') {
                              <label class="text-ui-xs text-text-muted" [for]="'suggestion-edit-title-' + p.id">Title</label>
                              <input [id]="'suggestion-edit-title-' + p.id" type="text" class="dude-input" maxlength="300" autocomplete="off" [value]="e.draft.title ?? ''" data-testid="suggestion-edit-input" (input)="setDraft('title', $event)" />
                            }
                            @case ('tags') {
                              <label class="text-ui-xs text-text-muted" [for]="'suggestion-edit-tags-' + p.id">Tags, separated by commas</label>
                              <input [id]="'suggestion-edit-tags-' + p.id" type="text" class="dude-input" autocomplete="off" spellcheck="false" [value]="e.draft.tagsText ?? ''" data-testid="suggestion-edit-input" (input)="setDraft('tagsText', $event)" />
                            }
                            @case ('notebook') {
                              <label class="text-ui-xs text-text-muted" [for]="'suggestion-edit-notebook-' + p.id">Notebook</label>
                              <select [id]="'suggestion-edit-notebook-' + p.id" class="dude-input" [value]="e.draft.collectionId ?? ''" data-testid="suggestion-edit-notebook" (change)="setDraft('collectionId', $event)">
                                <option value="">A new notebook (name it below)</option>
                                @for (c of collections(); track c.id) { <option [value]="c.id">{{ c.path }}</option> }
                              </select>
                              <label class="text-ui-xs text-text-muted" [for]="'suggestion-edit-newname-' + p.id">New notebook name</label>
                              <input [id]="'suggestion-edit-newname-' + p.id" type="text" class="dude-input" maxlength="120" autocomplete="off" [value]="e.draft.newCollectionName ?? ''" [disabled]="(e.draft.collectionId ?? '') !== ''" data-testid="suggestion-edit-input" (input)="setDraft('newCollectionName', $event)" />
                            }
                          }
                          @if (e.error) { <p class="text-ui-xs text-error" role="alert" data-testid="suggestion-edit-error">{{ e.error }}</p> }
                          <div class="flex flex-wrap gap-1">
                            <button type="submit" class="dude-chip dude-chip-on" [disabled]="busy()" data-testid="suggestion-edit-save">Save and accept</button>
                            <button type="button" class="dude-chip dude-chip-off" (click)="editing.set(null)">Cancel</button>
                          </div>
                          <p class="text-ui-xs text-text-muted">Your own value is applied as you typed it and pinned, so the AI does not change it again.</p>
                        </form>
                      }
                    }
                  </li>
                }
              </ul>
            } @else if (!applied()) {
              <p class="text-ui text-text-muted" data-testid="suggestions-none">No open suggestions for this item.</p>
            }
          } @else if (!applied()) {
            <p class="text-ui text-text-muted" data-testid="suggestions-none">No open suggestions for this item.</p>
          }

          @if (dupes().duplicates.length > 0) {
            <ul class="flex flex-col gap-1" aria-label="Looks like an item you already have" data-testid="suggestions-duplicates">
              @for (d of dupes().duplicates; track d.itemId) {
                <li class="flex flex-col gap-0.5 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" data-testid="suggestion-duplicate">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-semibold text-text">Looks like <span class="break-words" data-testid="suggestion-duplicate-title">{{ d.title }}</span></span>
                    <span class="text-ui-xs text-text" data-testid="suggestion-duplicate-similarity">{{ confidence(d.similarity) }}</span>
                    <a [routerLink]="['/savesphere', d.itemId]" class="dude-chip dude-chip-off ml-auto" [attr.aria-label]="'Open ' + d.title + ' to compare and merge by hand'" data-testid="suggestion-duplicate-open">Open to merge by hand</a>
                  </div>
                  <p class="text-ui-xs text-text-muted" data-testid="suggestion-duplicate-diff">{{ diffText(d) }} {{ d.reason }}</p>
                </li>
              }
              @if (dupes().hint; as hint) { <li class="text-ui-xs text-text-muted" data-testid="suggestion-merge-hint">{{ hint.copy }} The AI never merges items for you.</li> }
            </ul>
          }
        }
      }
    </section>
  `,
})
export class SaveSphereInboxSuggestions {
  private readonly admin = inject(HUB_ADMIN);
  private readonly filing = inject(SaveSphereFilingGuard);

  readonly itemId = input.required<string>();
  /** The notebooks the "Edit" of a notebook suggestion can choose from (the page already has them). */
  readonly collections = input<readonly { readonly id: string; readonly path: string }[]>([]);
  /** Something about the item changed (an accept or an undo): the page may refresh its own list. */
  readonly changed = output<void>();

  protected readonly proposal = signal<SaveSphereOrganizeProposal | null>(null);
  protected readonly nearDuplicates = signal<SaveSphereNearDuplicatesResponse | null>(null);
  protected readonly status = signal<'loading' | 'loaded' | 'error' | 'unavailable'>('loading');
  protected readonly errorText = signal('Suggestions could not be loaded.');
  protected readonly busy = signal(false);
  protected readonly notice = signal<{ readonly kind: 'info' | 'error'; readonly text: string } | null>(null);
  protected readonly noticeLink = signal<'settings' | 'processing' | null>(null);
  /** The last accept that changed something: it is what Undo takes back. */
  protected readonly applied = signal<{ readonly proposalId: string; readonly text: string } | null>(null);
  protected readonly editing = signal<Editing | null>(null);
  protected readonly never = signal<ReadonlySet<string>>(new Set());

  protected readonly rows = computed(() => {
    const p = this.proposal();
    return p === null ? [] : buildFieldRows(p);
  });
  protected readonly acceptable = computed(() => acceptableKinds(this.rows()));
  protected readonly allKinds = computed(() => this.rows().map((row) => row.kind));
  protected readonly dupes = computed(() => duplicatesOf(this.proposal(), this.nearDuplicates()));
  protected readonly provenance = computed(() => {
    const p = this.proposal();
    return p === null ? '' : [p.processor, [p.provider, p.model].filter((part) => part !== '').join(' / ')].filter((part) => part !== '').join(' · ');
  });

  protected readonly staleNote = STALE_NOTE;
  protected readonly pinExplanation = PIN_EXPLANATION;
  protected readonly pinLabel = (pin: keyof typeof PIN_LABELS): string => PIN_LABELS[pin];
  protected readonly confidence = confidenceText;
  protected readonly band = confidenceBand;
  protected readonly meter = meterPercent;
  protected readonly diffText = duplicateDiffText;

  private requests = 0;

  constructor() {
    effect(() => {
      this.itemId();
      untracked(() => {
        this.applied.set(null);
        this.notice.set(null);
        this.editing.set(null);
        this.never.set(new Set());
        void this.load();
      });
    });
  }

  protected async load(): Promise<void> {
    const request = ++this.requests;
    const itemId = this.itemId();
    if (this.admin.getItemProposal === undefined) {
      this.status.set('unavailable');
      return;
    }
    if (this.proposal() === null) this.status.set('loading');
    try {
      const { proposal } = await this.admin.getItemProposal(itemId);
      if (request !== this.requests) return;
      this.proposal.set(proposal);
      this.nearDuplicates.set(null);
      if ((proposal === null || proposal.nearDuplicates.length === 0) && this.admin.getItemNearDuplicates !== undefined) {
        // An aside, like derived data: a failure here shows nothing.
        const duplicates = await this.admin.getItemNearDuplicates(itemId).catch(() => null);
        if (request !== this.requests) return;
        this.nearDuplicates.set(duplicates);
      }
      this.status.set('loaded');
    } catch (error) {
      if (request !== this.requests) return;
      this.errorText.set(describeHubError(error).message);
      this.status.set('error');
    }
  }

  private fail(error: unknown): void {
    const code = error instanceof HubAdminError ? error.code : '';
    this.notice.set({ kind: 'error', text: organizeErrorText(code) ?? describeHubError(error).message });
    this.noticeLink.set(null);
    // A stale or already-decided proposal is not what the owner saw any more: show the current one.
    if (code === 'stale-proposal' || code === 'proposal-decided') void this.load();
  }

  /** Accepts exactly these field kinds (the owner's click is the only way anything is applied). */
  protected async accept(kinds: readonly Kind[], edits?: Parameters<typeof acceptRequest>[1]): Promise<void> {
    const p = this.proposal();
    if (p === null || this.busy() || kinds.length === 0 || this.admin.acceptProposal === undefined) return;
    // A new notebook (by name) is not shared yet; an existing one may be.
    const notebookId = kinds.includes('notebook') ? (edits?.collectionId ?? (edits?.newCollectionName === undefined ? p.fields.notebook?.collectionId : undefined)) : undefined;
    if (notebookId !== undefined && !(await this.filing.confirm({ notebookIds: [notebookId], what: 'this item' }))) return;
    this.busy.set(true);
    this.notice.set(null);
    this.noticeLink.set(null);
    try {
      const response = await this.admin.acceptProposal(p.id, acceptRequest(kinds, edits));
      this.editing.set(null);
      const text = acceptOutcomeText(response);
      if (response.revisionId !== null) {
        this.applied.set({ proposalId: p.id, text });
      } else {
        this.applied.set(null);
        this.notice.set({ kind: 'info', text });
      }
      await this.load();
      this.changed.emit();
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy.set(false);
    }
  }

  protected async reject(kinds: readonly Kind[]): Promise<void> {
    const p = this.proposal();
    if (p === null || this.busy() || kinds.length === 0 || this.admin.rejectProposal === undefined) return;
    this.busy.set(true);
    this.notice.set(null);
    this.noticeLink.set(null);
    try {
      const response = await this.admin.rejectProposal(p.id, rejectRequest(kinds, neverTagsFor(this.rows(), kinds, this.never())));
      this.editing.set(null);
      this.never.set(new Set());
      this.notice.set({ kind: 'info', text: rejectOutcomeText(response) });
      await this.load();
      this.changed.emit();
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy.set(false);
    }
  }

  protected async undo(): Promise<void> {
    const a = this.applied();
    if (a === null || this.busy() || this.admin.undoProposal === undefined) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      const response = await this.admin.undoProposal(a.proposalId);
      this.applied.set(null);
      this.notice.set({ kind: 'info', text: undoOutcomeText(response) });
      await this.load();
      this.changed.emit();
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy.set(false);
    }
  }

  /** "Content changed — refresh suggestions": asks for a fresh proposal (it only queues the job). */
  protected async refresh(): Promise<void> {
    if (this.busy() || this.admin.organizeItem === undefined) return;
    this.busy.set(true);
    try {
      const outcome = organizeOutcome(await this.admin.organizeItem(this.itemId()));
      this.notice.set({ kind: 'info', text: outcome.text });
      this.noticeLink.set(outcome.link);
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy.set(false);
    }
  }

  protected toggleNeverTag(name: string): void {
    this.never.update((chosen) => toggleNever(chosen, name));
  }

  // ---- Edit --------------------------------------------------------------------------------------------------------------------------------------------

  protected startEdit(row: SuggestionFieldRow): void {
    this.editing.set({ kind: row.kind, draft: editDraftFor(row), error: '' });
  }

  protected setDraft(key: keyof EditDraft, event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLSelectElement).value;
    this.editing.update((e) => (e === null ? e : { ...e, draft: { ...e.draft, [key]: value }, error: '' }));
  }

  protected saveEdit(event: Event): void {
    event.preventDefault();
    const e = this.editing();
    if (e === null) return;
    const result = buildEdits(e.kind, e.draft);
    if (!result.ok) {
      this.editing.set({ ...e, error: result.message });
      return;
    }
    void this.accept([e.kind], result.edits);
  }
}
