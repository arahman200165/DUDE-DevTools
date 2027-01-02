import { Injectable, computed, inject, signal } from '@angular/core';
import { SAVESPHERE_PURGE_MAX_ITEMS, type SaveSphereItem, type SaveSpherePurgePreview, type SaveSpherePurgeResponse, type SaveSphereTrashSummary } from '@dude-devtools/contracts/hub';
import { mapPurgeError, mapSaveSphereError, purgeExpiredError } from './savesphere-errors';
import { isVaultItemType } from '@dude-devtools/savesphere';
import { DEFAULT_RETENTION_DAYS, describeResult, previewIsFresh, selectionIds, typedConfirmationMatches, type PurgeSelection } from './savesphere-purge';
import { SaveSphereError } from './savesphere.port';
import { SaveSphereStore, type LoadStatus } from './savesphere.store';
import { SAVESPHERE } from './savesphere.token';

/**
 * Where a purge is: `closed` (nothing open), `previewing` (asking the Hub what would be deleted), `ready` (the preview is on screen and waits for the owner's
 * acknowledgement and confirm), `applying` (the delete is in flight, possibly behind the password prompt), `done` (the result), `failed` (the preview or the apply
 * was refused or did not finish: the owner previews again, because the single-use confirmation may be spent).
 */
export type PurgePhase = 'closed' | 'previewing' | 'ready' | 'applying' | 'done' | 'failed';

export interface PurgeFlow {
  readonly phase: PurgePhase;
  /** Frozen when the flow started: the apply sends exactly the selection the preview described, whatever the list shows meanwhile. */
  readonly selection: PurgeSelection | null;
  readonly preview: SaveSpherePurgePreview | null;
  /** When the preview ARRIVED on this page (milliseconds), for the 60-second confirmation. */
  readonly previewedAt: number;
  readonly acknowledged: boolean;
  /** What the owner typed into the desktop's confirmation box (32-SS5, Milestone 1044); never sent anywhere. */
  readonly typed: string;
  readonly result: SaveSpherePurgeResponse | null;
  readonly error: SaveSphereError | null;
}

const CLOSED: PurgeFlow = { phase: 'closed', selection: null, preview: null, previewedAt: 0, acknowledged: false, typed: '', result: null, error: null };

/** Said when a vault item is offered to the purge (the vault is purged only by its own flow, PD-264). */
export const VAULT_PURGE_REFUSED = 'Vault items are not part of the trash purge. The vault has its own flow.';

/**
 * The trash and permanent purge state of the SaveSphere list (32-SS2, Milestone 874; PD-130, PD-167). Deletion is only ever a previewed, acknowledged, step-up
 * bulk apply (Destructive-Action Contract): `startPurge` asks the Hub for a preview and a single-use 60-second token, `confirmPurge` sends the same frozen selection
 * with that token, and nothing here deletes by a timer or a single click. Every answer is dropped when the flow was cancelled or restarted meanwhile
 * (`flowRequest`), and the trash summary has its own request counter. Item rows and the list stay in `SaveSphereStore`; a finished purge asks it to refresh.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereTrashStore {
  private readonly port = inject(SAVESPHERE);
  private readonly list = inject(SaveSphereStore);

  /** Permanent purge is a Hub step-up action (PD-177): only Hub web offers it. The desktop replica and Pages and standalone web do not (`capabilities.purge`). */
  readonly purgeAvailable = this.port.capabilities.purge;
  /** `typed` on the desktop (32-SS5, Milestone 1044): more than one item needs `PURGE <count>` typed, exactly one needs only the explicit button. Otherwise the Hub web "I understand" tick. */
  readonly confirmation: 'acknowledge' | 'typed' = this.port.capabilities.purgeConfirmation ?? 'acknowledge';

  private readonly summaryState = signal<{ readonly status: LoadStatus; readonly data: SaveSphereTrashSummary | null; readonly error: SaveSphereError | null }>({ status: 'idle', data: null, error: null });
  private readonly flowState = signal<PurgeFlow>(CLOSED);
  private summaryRequest = 0;
  private flowRequest = 0;

  /** Rows ticked in the Trash view. Only ids; what is purged is their intersection with the rows on screen (`selectedOf`). */
  private readonly selectedState = signal<ReadonlySet<string>>(new Set());

  readonly selected = this.selectedState.asReadonly();
  readonly summary = this.summaryState.asReadonly();
  readonly flow = this.flowState.asReadonly();
  /** Days before the daily job marks an item purge-eligible: the Hub's own number once the summary is read. */
  readonly retentionDays = computed(() => this.summaryState().data?.retentionDays ?? DEFAULT_RETENTION_DAYS);
  readonly open = computed(() => this.flowState().phase !== 'closed');
  /** The result sentence for the live region once a purge finished. */
  readonly resultText = computed(() => {
    const result = this.flowState().result;
    return result === null ? null : describeResult(result);
  });
  /**
   * The confirm button is enabled only for a ready preview that deletes something and has been confirmed: the Hub web tick, or on the desktop the typed phrase (more
   * than one item) or nothing more than the explicit button (exactly one).
   */
  readonly canConfirm = computed(() => {
    const flow = this.flowState();
    const items = flow.preview?.summary.items ?? 0;
    if (flow.phase !== 'ready' || items === 0) return false;
    return this.confirmation === 'typed' ? typedConfirmationMatches(flow.typed, items) : flow.acknowledged;
  });

  // ---- Summary ---------------------------------------------------------------------------------------------------------------------------------------

  async loadSummary(): Promise<void> {
    if (!this.purgeAvailable) return;
    const request = ++this.summaryRequest;
    this.summaryState.update((state) => ({ ...state, status: 'loading', error: null }));
    try {
      const data = await this.port.trashSummary();
      if (request !== this.summaryRequest) return;
      this.summaryState.set({ status: 'loaded', data, error: null });
    } catch (error) {
      if (request !== this.summaryRequest) return;
      this.summaryState.update((state) => ({ ...state, status: 'error', error: mapSaveSphereError(error) }));
    }
  }

  // ---- Selection (choosing only; deleting is the purge flow below) ------------------------------------------------------------------------------------

  /** The ticked ids among `shown`: a row that is no longer on screen (restored, filtered away) is never purged by an old tick. Vault items never count. */
  selectedOf(shown: readonly Pick<SaveSphereItem, 'id' | 'type'>[]): readonly string[] {
    const ticked = this.selectedState();
    return shown.filter((item) => ticked.has(item.id) && !isVaultItemType(item.type)).map((item) => item.id);
  }

  setSelected(id: string, on: boolean): void {
    this.selectedState.update((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /** Ticks every shown row (not pages that are not loaded yet). */
  selectAll(shown: readonly Pick<SaveSphereItem, 'id' | 'type'>[]): void {
    this.selectedState.set(new Set(shown.filter((item) => !isVaultItemType(item.type)).map((item) => item.id)));
  }

  clearSelection(): void {
    this.selectedState.set(new Set());
  }

  /** Step one for the ticked rows: the same preview as one row's Delete permanently, at most the Hub's per-request maximum. */
  purgeSelected(shown: readonly Pick<SaveSphereItem, 'id' | 'type'>[]): Promise<void> {
    const itemIds = this.selectedOf(shown).slice(0, SAVESPHERE_PURGE_MAX_ITEMS);
    return itemIds.length === 0 ? Promise.resolve() : this.startPurge({ mode: 'items', itemIds });
  }

  // ---- The purge flow --------------------------------------------------------------------------------------------------------------------------------

  /** Step one: asks the Hub what the selection would delete (the owner password may be asked for first). Nothing is deleted. */
  async startPurge(selection: PurgeSelection): Promise<void> {
    if (!this.purgeAvailable) return;
    if (this.flowState().phase === 'applying') return;
    const request = ++this.flowRequest;
    this.flowState.set({ ...CLOSED, phase: 'previewing', selection });
    try {
      const preview = await this.port.previewPurge(selectionIds(selection));
      if (request !== this.flowRequest) return;
      this.flowState.set({ ...CLOSED, phase: 'ready', selection, preview, previewedAt: Date.now() });
    } catch (error) {
      if (request !== this.flowRequest) return;
      this.flowState.set({ ...CLOSED, phase: 'failed', selection, error: mapPurgeError(error, 'preview') });
    }
  }

  /**
   * A row's "Delete permanently...": the selection is exactly that item. A vault item (or a type this client does not know to be an ordinary one) is refused here and
   * never reaches a preview (PD-264): the vault is not purged by the trash flow.
   */
  startPurgeOf(item: Pick<SaveSphereItem, 'id' | 'type'>): Promise<void> {
    if (isVaultItemType(item.type)) {
      this.flowRequest++;
      this.flowState.set({ ...CLOSED, phase: 'failed', error: new SaveSphereError('rejected', VAULT_PURGE_REFUSED, 'vault-type') });
      return Promise.resolve();
    }
    return this.startPurge({ mode: 'items', itemIds: [item.id] });
  }

  /** Previews the same selection again (after an expired or refused confirmation, or a cancelled password prompt). */
  repreview(): Promise<void> {
    const selection = this.flowState().selection;
    return selection === null ? Promise.resolve() : this.startPurge(selection);
  }

  setAcknowledged(acknowledged: boolean): void {
    this.flowState.update((flow) => (flow.phase === 'ready' ? { ...flow, acknowledged } : flow));
  }

  setTyped(typed: string): void {
    this.flowState.update((flow) => (flow.phase === 'ready' ? { ...flow, typed } : flow));
  }

  /**
   * Step two: sends the frozen selection with the preview's token. A preview older than the 60-second confirmation is not sent at all (it would only be refused
   * and spend the token). A cancelled or failed password prompt leaves the preview in place (the Hub checks step-up before it looks at the token); any other
   * refusal or failure ends the flow in `failed`, because the single-use token may be spent and, after an unreachable Hub, the owner must look before trying again.
   */
  async confirmPurge(): Promise<void> {
    const flow = this.flowState();
    if (!this.canConfirm() || flow.preview === null || flow.selection === null) return;
    if (!previewIsFresh(flow.previewedAt, Date.now())) {
      this.flowState.set({ ...flow, phase: 'failed', acknowledged: false, typed: '', error: purgeExpiredError() });
      return;
    }
    const request = ++this.flowRequest;
    this.flowState.set({ ...flow, phase: 'applying', error: null });
    try {
      const itemIds = selectionIds(flow.selection);
      const result = await this.port.purge({ ...(itemIds === undefined ? {} : { itemIds }), confirmToken: flow.preview.confirmToken });
      if (request !== this.flowRequest) return;
      this.flowState.set({ ...flow, phase: 'done', acknowledged: false, typed: '', result, error: null });
      this.clearSelection();
      this.list.refresh();
      void this.loadSummary();
    } catch (error) {
      if (request !== this.flowRequest) return;
      const mapped = mapPurgeError(error, 'apply');
      if (mapped.reason === 'step-up-required') {
        this.flowState.set({ ...flow, phase: 'ready', error: mapped });
      } else {
        this.flowState.set({ ...flow, phase: 'failed', acknowledged: false, typed: '', error: mapped });
        void this.loadSummary();
        this.list.refresh();
      }
    }
  }

  /** Closes the panel (and drops any answer still on its way). A purge already sent cannot be cancelled, so closing is refused while `applying`. */
  closePurge(): void {
    const flow = this.flowState();
    if (flow.phase === 'applying') return;
    this.flowRequest++;
    this.flowState.set(CLOSED);
  }
}
