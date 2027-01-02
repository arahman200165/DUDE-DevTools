import { DestroyRef, Injectable, InjectionToken, computed, inject, signal } from '@angular/core';
import type { SaveSphereVaultItem, SaveSphereVaultItemSummary, SaveSphereVaultItemType, SaveSphereVaultStatus } from '@dude-devtools/contracts/hub';
import { isSessionGone, isVaultLocked, mapVaultError } from './savesphere-vault-errors';
import {
  DESTROY_CLOSED, DESTROY_SENTENCES, RECOVERY_CLOSED, VAULT_NOTICES, VAULT_REVEAL_MS, VAULT_STATUS_POLL_MS, VAULT_TICK_MS, VAULT_FIELD_SPECS, beginDestroyApply, createClipboardGuard,
  describeDestroyResult, destroyPreviewIsFresh, draftFields, draftOf, reduceDestroy, reduceRecovery, validateDraft, type ClipboardGuardDeps, type DestroyFlow, type RecoveryPanel, type VaultDraft,
} from './savesphere-vault';
import { SAVESPHERE_VAULT } from './savesphere-vault.token';
import { SaveSphereError } from './savesphere.port';

export type VaultLoad = 'idle' | 'loading' | 'loaded' | 'error';
export type VaultView = 'items' | 'trash';
export type VaultState = 'unknown' | 'none' | 'locked' | 'unlocked' | 'recovery-required';

/** The browser clipboard behind the guard; a spec swaps it. */
export const VAULT_CLIPBOARD = new InjectionToken<Pick<ClipboardGuardDeps, 'write' | 'read'>>('DUDE-DevTools SaveSphere vault clipboard', {
  providedIn: 'root',
  factory: () => ({
    write: (text) => (typeof navigator === 'undefined' || navigator.clipboard === undefined ? Promise.reject(new Error('no clipboard')) : navigator.clipboard.writeText(text)),
    read: () => (typeof navigator === 'undefined' || navigator.clipboard?.readText === undefined ? Promise.reject(new Error('no clipboard read')) : navigator.clipboard.readText()),
  }),
});

/** How long a typed search waits before it is sent. */
export const VAULT_SEARCH_DEBOUNCE_MS = 250;
/** How often typing and clicking on the vault page are reported to the Hub. Well under its idle timeout. */
export const VAULT_ACTIVITY_MS = 15_000;
const SEARCH_MAX = 200;
const SIGN_OUT_LOCK_WAIT_MS = 2_000;

/**
 * The vault client state (32-SS2, Milestone 883, chunk B2; PD-156, PD-175, PD-176). EVERYTHING here is memory only: titles, fields, revisions, search text and the
 * recovery key are signals of this service and nowhere else. The store never reads or writes browser storage, IndexedDB, the service worker cache, the address,
 * history state or the console, and it never touches the SaveSphere read cache, the list store or the palette (specs assert each). `clearPlaintext` is the one
 * drop: it runs at lock (manual, or the Hub's idle lock seen as a 409 `vault-locked` or by the status poll, or by this page's own countdown), sign-out, a 401, leaving
 * the vault section and `pagehide`. A copied secret is put on the clipboard only on the owner's click and taken off again after 30 seconds (best effort).
 * Destroy is the Destructive-Action Contract: a previewed, fresh, phrase-confirmed, single-use apply driven by `reduceDestroy` and `beginDestroyApply`.
 */
@Injectable({ providedIn: 'root' })
export class SaveSphereVaultStore {
  private readonly port = inject(SAVESPHERE_VAULT);
  private readonly clipboardDeps = inject(VAULT_CLIPBOARD);

  readonly available = this.port.available;

  // ---- State -------------------------------------------------------------------------------------------------------------------------------------------
  private readonly statusState = signal<SaveSphereVaultStatus | null>(null);
  private readonly loadState = signal<VaultLoad>('idle');
  private readonly loadErrorState = signal<SaveSphereError | null>(null);
  private readonly busyState = signal<string | null>(null);
  private readonly errorState = signal<SaveSphereError | null>(null);
  private readonly noticeState = signal<string>('');
  private readonly clipboardState = signal<string>('');
  private readonly viewState = signal<VaultView>('items');
  private readonly typeFilterState = signal<SaveSphereVaultItemType | null>(null);
  private readonly itemsState = signal<readonly SaveSphereVaultItemSummary[]>([]);
  private readonly itemsLoadState = signal<VaultLoad>('idle');
  private readonly searchTextState = signal('');
  private readonly searchResultsState = signal<readonly SaveSphereVaultItemSummary[] | null>(null);
  private readonly selectedState = signal<SaveSphereVaultItem | null>(null);
  private readonly selectedLoadState = signal<VaultLoad>('idle');
  private readonly revisionsState = signal<readonly { readonly revision: number; readonly createdAt: string }[]>([]);
  private readonly revealedState = signal<string | null>(null);
  private readonly editorState = signal<{ readonly mode: 'closed' } | { readonly mode: 'create'; readonly type: SaveSphereVaultItemType } | { readonly mode: 'edit' }>({ mode: 'closed' });
  private readonly recoveryState = signal<RecoveryPanel>(RECOVERY_CLOSED);
  private readonly destroyState = signal<DestroyFlow>(DESTROY_CLOSED);
  private readonly rotateArmedState = signal(false);
  private readonly deadlineState = signal<number | null>(null);
  private readonly nowState = signal(Date.now());

  readonly status = this.statusState.asReadonly();
  readonly loadStatus = this.loadState.asReadonly();
  readonly loadError = this.loadErrorState.asReadonly();
  readonly busy = this.busyState.asReadonly();
  readonly error = this.errorState.asReadonly();
  /** The polite live-region sentence for lock and unlock transitions and results (fixed wording, never vault content). */
  readonly notice = this.noticeState.asReadonly();
  /** The polite live-region sentence for the clipboard (copied, cleared, left alone). */
  readonly clipboardMessage = this.clipboardState.asReadonly();
  readonly view = this.viewState.asReadonly();
  readonly typeFilter = this.typeFilterState.asReadonly();
  readonly itemsLoad = this.itemsLoadState.asReadonly();
  readonly searchText = this.searchTextState.asReadonly();
  readonly selected = this.selectedState.asReadonly();
  readonly selectedLoad = this.selectedLoadState.asReadonly();
  readonly revisions = this.revisionsState.asReadonly();
  /** The one secret field currently shown (it hides itself after 30 seconds), or null. */
  readonly revealed = this.revealedState.asReadonly();
  readonly editor = this.editorState.asReadonly();
  readonly recovery = this.recoveryState.asReadonly();
  readonly destroy = this.destroyState.asReadonly();
  readonly rotateArmed = this.rotateArmedState.asReadonly();

  readonly state = computed<VaultState>(() => this.statusState()?.state ?? 'unknown');
  /** The rows shown: search results while there is a query, else the list, narrowed by the type filter. */
  readonly rows = computed(() => {
    const base = this.searchResultsState() ?? this.itemsState();
    const type = this.typeFilterState();
    return type === null ? base : base.filter((item) => item.type === type);
  });
  readonly searching = computed(() => this.searchResultsState() !== null);
  /** Milliseconds until the idle lock, from this page's clock; null while locked. */
  readonly remainingMs = computed(() => {
    const deadline = this.deadlineState();
    return deadline === null ? null : Math.max(0, deadline - this.nowState());
  });

  // ---- Internals -----------------------------------------------------------------------------------------------------------------------------------
  private listRequest = 0;
  private openRequest = 0;
  private searchRequest = 0;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private revealTimer: ReturnType<typeof setTimeout> | undefined;
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  private ticks = 0;
  private activityAt = 0;
  private idleMs = 0;
  private readonly clipboard = createClipboardGuard({
    write: (text) => this.clipboardDeps.write(text),
    read: this.clipboardDeps.read === undefined ? undefined : () => this.clipboardDeps.read!(),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    announce: (message) => this.clipboardState.set(message),
  });

  constructor() {
    if (typeof window !== 'undefined') {
      const onHide = (): void => this.leave();
      window.addEventListener('pagehide', onHide);
      inject(DestroyRef).onDestroy(() => {
        window.removeEventListener('pagehide', onHide);
        this.clearPlaintext();
      });
    }
  }

  // ---- Status, lock and unlock -------------------------------------------------------------------------------------------------------------------------

  /** Reads where the vault is (counts only, readable while locked). Seeing it locked drops everything this page holds. */
  async refreshStatus(): Promise<void> {
    if (!this.available) return;
    this.loadState.set('loading');
    this.loadErrorState.set(null);
    try {
      this.applyStatus(await this.port.status());
      this.loadState.set('loaded');
      // Already unlocked on arrival (after "Move to vault", or unlocked in another tab): the list is read too.
      if (this.itemsLoadState() === 'idle') void this.loadItems();
    } catch (error) {
      const mapped = mapVaultError(error);
      if (isSessionGone(mapped)) this.clearPlaintext();
      this.loadErrorState.set(mapped);
      this.loadState.set('error');
    }
  }

  /** Makes the vault (step-up). The recovery key goes straight into the panel; nothing else keeps it. */
  async createVault(): Promise<void> {
    await this.act('create', async () => {
      const made = await this.port.create();
      this.recoveryState.set(reduceRecovery(this.recoveryState(), { kind: 'show', key: made.recoveryKey, origin: 'create' }));
      this.applyStatus(made.status);
      this.noticeState.set(VAULT_NOTICES.unlocked);
      await this.loadItems();
    });
  }

  /** `items: false` opens the vault for an operation elsewhere (`VaultOperationUnlock`): no titles are read into this page. */
  async unlock(options: { readonly items?: boolean } = {}): Promise<void> {
    await this.act('unlock', async () => {
      this.applyStatus(await this.port.unlock());
      this.noticeState.set(VAULT_NOTICES.unlocked);
      if (options.items !== false) await this.loadItems();
    });
  }

  /** The recovery key is a parameter only: this store never keeps it. */
  async unlockWithRecovery(recoveryKey: string, options: { readonly items?: boolean } = {}): Promise<void> {
    const key = recoveryKey.trim();
    if (key === '') return;
    await this.act('unlock', async () => {
      this.applyStatus(await this.port.unlockWithRecovery(key));
      this.noticeState.set(VAULT_NOTICES.unlocked);
      if (options.items !== false) await this.loadItems();
    });
  }

  /** Locks on the Hub and drops everything here. The page is cleared even when the Hub cannot be reached (the Hub then locks itself when idle). */
  async lock(): Promise<void> {
    if (this.busyState() === 'lock') return;
    this.busyState.set('lock');
    this.clearPlaintext();
    try {
      this.applyStatus((await this.port.lock()).status);
      this.noticeState.set(VAULT_NOTICES.lockedNow);
    } catch (error) {
      const mapped = mapVaultError(error);
      this.noticeState.set(isVaultLocked(mapped) ? VAULT_NOTICES.lockedNow : VAULT_NOTICES.lockFailed);
      if (isVaultLocked(mapped)) this.markLocked();
    } finally {
      this.busyState.set(null);
    }
  }

  /** Leaving the vault section or the page: plaintext goes at once and the Hub is asked to lock (best effort; its idle lock covers a request that does not finish). */
  leave(): void {
    const wasUnlocked = this.state() === 'unlocked';
    this.clearPlaintext();
    if (wasUnlocked && this.available) {
      this.markLocked();
      void this.port.lock().catch(() => undefined);
    }
  }

  /** Before sign-out: locks on the Hub (waiting a moment for it) and clears. Never throws. */
  async lockForSignOut(): Promise<void> {
    const wasUnlocked = this.state() === 'unlocked';
    this.clearPlaintext();
    if (!wasUnlocked || !this.available) return;
    this.markLocked();
    await Promise.race([this.port.lock().catch(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, SIGN_OUT_LOCK_WAIT_MS))]);
  }

  /** After sign-out: nothing is left (the page reloads anyway). */
  clear(): void {
    this.clearPlaintext();
    this.statusState.set(null);
    this.noticeState.set('');
    this.clipboardState.set('');
  }

  // ---- Items ---------------------------------------------------------------------------------------------------------------------------------------------

  async loadItems(): Promise<void> {
    if (this.state() !== 'unlocked') return;
    const request = ++this.listRequest;
    this.itemsLoadState.set('loading');
    try {
      const response = await this.port.listItems({ trashed: this.viewState() === 'trash' });
      if (request !== this.listRequest || this.state() !== 'unlocked') return;
      this.itemsState.set(response.items);
      this.itemsLoadState.set('loaded');
      this.touch();
    } catch (error) {
      if (request !== this.listRequest) return;
      this.itemsLoadState.set('error');
      this.handleFailure(error);
    }
  }

  setView(view: VaultView): void {
    if (this.viewState() === view) return;
    this.viewState.set(view);
    this.closeItem();
    this.setSearchText('');
    this.itemsState.set([]);
    void this.loadItems();
  }

  setTypeFilter(type: SaveSphereVaultItemType | null): void {
    this.typeFilterState.set(type);
  }

  /** The query lives only in this signal and in the request to the Hub: never stored, logged or put in the address. Blank is the plain list. */
  setSearchText(text: string): void {
    const query = text.trim().slice(0, SEARCH_MAX);
    this.searchTextState.set(text.slice(0, SEARCH_MAX));
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    this.searchTimer = undefined;
    const request = ++this.searchRequest;
    if (query === '') {
      this.searchResultsState.set(null);
      return;
    }
    this.searchTimer = setTimeout(() => void this.runSearch(query, request), VAULT_SEARCH_DEBOUNCE_MS);
  }

  private async runSearch(query: string, request: number): Promise<void> {
    if (this.state() !== 'unlocked') return;
    try {
      const response = await this.port.search(query, { trashed: this.viewState() === 'trash' });
      if (request !== this.searchRequest || this.state() !== 'unlocked') return;
      this.searchResultsState.set(response.items);
      this.touch();
    } catch (error) {
      if (request === this.searchRequest) this.handleFailure(error);
    }
  }

  async openItem(id: string): Promise<void> {
    if (this.state() !== 'unlocked') return;
    const request = ++this.openRequest;
    this.hideSecret();
    this.editorState.set({ mode: 'closed' });
    this.selectedLoadState.set('loading');
    this.revisionsState.set([]);
    try {
      const item = await this.port.getItem(id);
      if (request !== this.openRequest || this.state() !== 'unlocked') return;
      this.selectedState.set(item);
      this.selectedLoadState.set('loaded');
      this.touch();
      await this.loadRevisions(id, request);
    } catch (error) {
      if (request !== this.openRequest) return;
      this.selectedLoadState.set('error');
      this.handleFailure(error);
    }
  }

  private async loadRevisions(id: string, request: number): Promise<void> {
    try {
      const response = await this.port.listRevisions(id);
      if (request === this.openRequest && this.state() === 'unlocked') this.revisionsState.set([...response.revisions].sort((a, b) => b.revision - a.revision));
    } catch (error) {
      if (request === this.openRequest) this.handleFailure(error);
    }
  }

  closeItem(): void {
    this.openRequest++;
    this.hideSecret();
    this.selectedState.set(null);
    this.selectedLoadState.set('idle');
    this.revisionsState.set([]);
    this.editorState.set({ mode: 'closed' });
    this.errorState.set(null);
  }

  startCreate(type: SaveSphereVaultItemType): void {
    if (this.state() !== 'unlocked') return;
    this.openRequest++;
    this.hideSecret();
    this.selectedState.set(null);
    this.revisionsState.set([]);
    this.errorState.set(null);
    this.editorState.set({ mode: 'create', type });
  }

  startEdit(): void {
    if (this.selectedState() !== null && this.selectedState()!.trashedAt === null) {
      this.hideSecret();
      this.editorState.set({ mode: 'edit' });
    }
  }

  cancelEdit(): void {
    this.editorState.set({ mode: 'closed' });
    this.errorState.set(null);
  }

  /** The draft of the open item, for the edit form. */
  editDraft(): VaultDraft | null {
    const item = this.selectedState();
    return item === null ? null : draftOf(item);
  }

  /** Saves the editor's draft: a new item (create) or the open item (last writer wins; `superseded` is announced). Returns whether it was saved. */
  async saveDraft(draft: VaultDraft): Promise<boolean> {
    const editor = this.editorState();
    if (editor.mode === 'closed' || this.state() !== 'unlocked') return false;
    const selected = this.selectedState();
    const type = editor.mode === 'create' ? editor.type : selected?.type;
    if (type === undefined) return false;
    const invalid = validateDraft(type, draft);
    if (invalid !== null) {
      this.errorState.set(this.localError(invalid));
      return false;
    }
    let saved = false;
    await this.act('save', async () => {
      if (editor.mode === 'create') {
        const created = await this.port.createItem({ type, title: draft.title.trim(), fields: draftFields(type, draft) });
        this.selectedState.set(created);
        this.noticeState.set('The item was saved.');
      } else if (selected !== null) {
        const result = await this.port.updateItem(selected.id, { title: draft.title.trim(), fields: draftFields(type, draft), basedOnRevision: selected.revision });
        this.selectedState.set(result.item);
        this.noticeState.set(result.superseded ? 'Saved. The item had changed since you opened it; the other version is in its revisions.' : 'The item was saved.');
      }
      this.editorState.set({ mode: 'closed' });
      saved = true;
      const id = this.selectedState()?.id;
      await this.loadItems();
      if (id !== undefined) await this.loadRevisions(id, this.openRequest);
    });
    return saved;
  }

  async trashSelected(): Promise<void> {
    const item = this.selectedState();
    if (item === null) return;
    await this.act('trash', async () => {
      await this.port.trashItem(item.id);
      this.noticeState.set('The item was moved to the vault trash.');
      this.closeItem();
      await this.loadItems();
    });
  }

  async restoreSelected(): Promise<void> {
    const item = this.selectedState();
    if (item === null) return;
    await this.act('restore', async () => {
      await this.port.restoreItem(item.id);
      this.noticeState.set('The item was restored.');
      this.closeItem();
      await this.loadItems();
    });
  }

  /** Restores an earlier revision as the new current state (last writer wins; the state it replaces becomes a revision). */
  async restoreRevision(revision: number): Promise<void> {
    const item = this.selectedState();
    if (item === null || item.trashedAt !== null) return;
    await this.act('revision', async () => {
      const old = await this.port.getRevision(item.id, revision);
      const draft = draftOf(old);
      const result = await this.port.updateItem(item.id, { title: draft.title, fields: draftFields(item.type, draft), basedOnRevision: item.revision });
      this.selectedState.set(result.item);
      this.noticeState.set(`Revision ${revision} was restored as the current version.`);
      await this.loadItems();
      await this.loadRevisions(item.id, this.openRequest);
    });
  }

  // ---- Secrets: reveal and copy ---------------------------------------------------------------------------------------------------------------------

  /** Shows one secret field of the open item for 30 seconds (hidden again by the timer, a second click, closing the item or locking). */
  reveal(fieldName: string): void {
    if (this.selectedState() === null) return;
    this.hideSecret();
    this.revealedState.set(fieldName);
    this.revealTimer = setTimeout(() => this.hideSecret(), VAULT_REVEAL_MS);
  }

  hideSecret(): void {
    if (this.revealTimer !== undefined) clearTimeout(this.revealTimer);
    this.revealTimer = undefined;
    this.revealedState.set(null);
  }

  /** Copies one named field: the Hub gives the value for this click only; it goes to the clipboard and nowhere else, and the clipboard is cleared after 30 seconds. */
  async copyField(fieldName: string): Promise<void> {
    const item = this.selectedState();
    if (item === null || this.state() !== 'unlocked') return;
    const label = VAULT_FIELD_SPECS[item.type].find((spec) => spec.name === fieldName)?.label ?? 'The value';
    await this.act('copy', async () => {
      const { value } = await this.port.copyField(item.id, fieldName);
      await this.clipboard.copy(value, label);
    });
  }

  // ---- The recovery key panel ------------------------------------------------------------------------------------------------------------------------------

  acknowledgeRecovery(acknowledged: boolean): void {
    this.recoveryState.update((panel) => reduceRecovery(panel, { kind: 'acknowledge', acknowledged }));
  }

  /** Called after the panel put the key on the clipboard or the printer. */
  markRecoveryCopied(): void {
    this.recoveryState.update((panel) => reduceRecovery(panel, { kind: 'copied' }));
  }

  /** Only works once "I have saved the recovery key" is ticked; the key leaves memory with the closed state. */
  dismissRecovery(): void {
    this.recoveryState.update((panel) => reduceRecovery(panel, { kind: 'dismiss' }));
  }

  // ---- Rotate ----------------------------------------------------------------------------------------------------------------------------------------------------

  armRotate(): void {
    if (this.state() === 'unlocked') this.rotateArmedState.set(true);
  }

  cancelRotate(): void {
    this.rotateArmedState.set(false);
  }

  /** Runs only after `armRotate` (the explanation is on screen); the new key goes into the same one-time panel. */
  async confirmRotate(): Promise<void> {
    if (!this.rotateArmedState() || this.state() !== 'unlocked') return;
    await this.act('rotate', async () => {
      const rotated = await this.port.rotate();
      this.recoveryState.set(reduceRecovery(this.recoveryState(), { kind: 'show', key: rotated.recoveryKey, origin: 'rotate' }));
      this.noticeState.set('The vault key was rotated.');
    });
    this.rotateArmedState.set(false);
  }

  // ---- Destroy (Destructive-Action Contract) ---------------------------------------------------------------------------------------------------------

  /** Step one: asks the Hub what a destroy removes (step-up may be asked first). Nothing is deleted. */
  async startDestroy(): Promise<void> {
    if (!this.available || this.destroyState().phase === 'applying') return;
    this.destroyState.update((flow) => reduceDestroy(flow, { kind: 'open' }));
    try {
      const preview = await this.port.previewDestroy();
      this.destroyState.update((flow) => reduceDestroy(flow, { kind: 'previewed', preview, now: Date.now() }));
    } catch (error) {
      this.destroyState.update((flow) => reduceDestroy(flow, { kind: 'preview-failed', error: mapVaultError(error) }));
    }
  }

  setDestroyPhrase(text: string): void {
    this.destroyState.update((flow) => reduceDestroy(flow, { kind: 'phrase', text }));
  }

  /**
   * Step two, the confirmation boundary: sends the preview's token ONCE and only from a fresh preview with the phrase typed exactly (`beginDestroyApply`);
   * otherwise nothing is sent. An old preview ends in `failed` without a request.
   */
  async confirmDestroy(): Promise<void> {
    const begun = beginDestroyApply(this.destroyState(), Date.now());
    if (begun === null) {
      const flow = this.destroyState();
      if (flow.phase === 'ready' && flow.token !== null && !destroyPreviewIsFresh(flow.previewedAt, Date.now())) {
        this.destroyState.set({ ...DESTROY_CLOSED, phase: 'failed', counts: flow.counts, error: this.localError(DESTROY_SENTENCES.expired) });
      }
      return;
    }
    this.destroyState.set(begun.next);
    try {
      const result = await this.port.destroy(begun.confirmToken);
      this.clearPlaintext(true);
      this.statusState.set(null);
      this.destroyState.update((flow) => reduceDestroy(flow, { kind: 'applied', result }));
      this.noticeState.set(describeDestroyResult(result));
      void this.refreshStatus();
    } catch (error) {
      this.destroyState.update((flow) => reduceDestroy(flow, { kind: 'apply-failed', error: mapVaultError(error) }));
    }
  }

  /**
   * Real user input on the vault page (typing, clicking), so that writing a long note is not idle. Called only from those events, never by a timer. The Hub holds
   * the idle lock, so it must hear: a list read restarts its clock, is not audited and its answer is dropped here. At most one per `VAULT_ACTIVITY_MS`, none while
   * the countdown restarted that recently, and it never unlocks.
   */
  async userActivity(): Promise<void> {
    const deadline = this.deadlineState();
    if (this.state() !== 'unlocked' || deadline === null || Date.now() - Math.max(deadline - this.idleMs, this.activityAt) < VAULT_ACTIVITY_MS) return;
    this.activityAt = Date.now();
    try {
      await this.port.listItems({ trashed: false });
      this.touch();
    } catch (error) {
      // Only a lock or a gone session concerns the page, and not while the owner's own lock is on its way.
      const mapped = mapVaultError(error);
      if (this.state() === 'unlocked' && this.busyState() !== 'lock' && (isVaultLocked(mapped) || isSessionGone(mapped))) this.handleFailure(error);
    }
  }

  // ---- Files (their state lives in `createVaultFiles`, inside the open item) --------------------------------------------------------------------------

  /** A file chunk went through: the Hub restarted its idle clock, so this page does too. */
  noteActivity(): void {
    this.touch();
  }

  /** A refusal from the files panel: only a locked vault or a gone session concerns the store. */
  noteFileFailure(error: SaveSphereError): void {
    if (isVaultLocked(error) || isSessionGone(error)) this.handleFailure(error);
  }

  closeDestroy(): void {
    this.destroyState.update((flow) => reduceDestroy(flow, { kind: 'close' }));
  }

  // ---- Internals -------------------------------------------------------------------------------------------------------------------------------------------

  private localError(message: string): SaveSphereError {
    return new SaveSphereError('rejected', message);
  }

  private async act(key: string, body: () => Promise<void>): Promise<void> {
    if (this.busyState() !== null) return;
    this.busyState.set(key);
    this.errorState.set(null);
    try {
      await body();
    } catch (error) {
      this.handleFailure(error);
    } finally {
      this.busyState.set(null);
    }
  }

  /** A locked vault (409 `vault-locked`) or a gone session drops everything; any other refusal is a fixed sentence beside the control. */
  private handleFailure(error: unknown): void {
    const mapped = mapVaultError(error);
    if (isSessionGone(mapped)) {
      this.clearPlaintext();
      this.errorState.set(mapped);
      return;
    }
    if (isVaultLocked(mapped)) {
      this.clearPlaintext();
      this.markLocked();
      this.noticeState.set(VAULT_NOTICES.lockedIdle);
      return;
    }
    if (mapped.reason === 'recovery-required') this.statusState.update((status) => (status === null ? status : { ...status, state: 'recovery-required' }));
    this.errorState.set(mapped);
  }

  private markLocked(): void {
    this.statusState.update((status) => (status === null ? status : { ...status, state: 'locked', autoLockAt: null }));
  }

  private applyStatus(status: SaveSphereVaultStatus): void {
    const wasUnlocked = this.state() === 'unlocked';
    this.statusState.set(status);
    this.idleMs = status.idleTimeoutMs;
    if (status.state === 'unlocked') {
      this.touch();
      this.startWatch();
    } else {
      if (wasUnlocked) {
        this.clearPlaintext();
        this.noticeState.set(VAULT_NOTICES.lockedIdle);
      }
      this.stopWatch();
    }
  }

  /** Every successful vault call restarts the Hub's idle clock; so it does this page's countdown. */
  private touch(): void {
    if (this.idleMs > 0 && this.state() === 'unlocked') {
      this.nowState.set(Date.now());
      this.deadlineState.set(Date.now() + this.idleMs);
    }
  }

  private startWatch(): void {
    if (this.tickTimer !== undefined) return;
    this.ticks = 0;
    this.tickTimer = setInterval(() => {
      this.nowState.set(Date.now());
      const deadline = this.deadlineState();
      if (deadline !== null && Date.now() >= deadline) {
        // Our clock says the Hub has locked: drop everything now, then let the Hub confirm.
        this.clearPlaintext();
        this.markLocked();
        this.noticeState.set(VAULT_NOTICES.lockedIdle);
        void this.refreshStatus();
        return;
      }
      if (++this.ticks % Math.max(1, Math.round(VAULT_STATUS_POLL_MS / VAULT_TICK_MS)) === 0) void this.pollStatus();
    }, VAULT_TICK_MS);
  }

  /** The Hub's idle lock is the authority: a poll that finds it locked clears this page (a poll does not refresh the Hub's idle clock). */
  private async pollStatus(): Promise<void> {
    if (this.state() !== 'unlocked') return;
    try {
      const status = await this.port.status();
      if (status.state !== 'unlocked') this.applyStatus(status);
    } catch (error) {
      const mapped = mapVaultError(error);
      if (isSessionGone(mapped)) this.clearPlaintext();
    }
  }

  private stopWatch(): void {
    if (this.tickTimer !== undefined) clearInterval(this.tickTimer);
    this.tickTimer = undefined;
    this.deadlineState.set(null);
  }

  /**
   * Drops every plaintext this store holds and stops its timers: items, search, the open item and revisions, the editor, the revealed field, the recovery key
   * panel and the destroy flow (unless its apply is in flight), and asks the clipboard guard to clear a secret it put there. `keepDestroy` is for the destroy
   * success itself.
   */
  private clearPlaintext(keepDestroy = false): void {
    this.stopWatch();
    this.listRequest++;
    this.openRequest++;
    this.searchRequest++;
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    this.searchTimer = undefined;
    this.hideSecret();
    this.itemsState.set([]);
    this.itemsLoadState.set('idle');
    this.searchTextState.set('');
    this.searchResultsState.set(null);
    this.selectedState.set(null);
    this.selectedLoadState.set('idle');
    this.revisionsState.set([]);
    this.editorState.set({ mode: 'closed' });
    this.rotateArmedState.set(false);
    this.errorState.set(null);
    this.viewState.set('items');
    this.typeFilterState.set(null);
    if (this.recoveryState().phase === 'shown') this.noticeState.set(VAULT_NOTICES.recoveryKeyLost);
    this.recoveryState.set(reduceRecovery(this.recoveryState(), { kind: 'force-clear' }));
    if (!keepDestroy) this.destroyState.update((flow) => (flow.phase === 'applying' ? flow : DESTROY_CLOSED));
    void this.clipboard.flush();
  }
}
