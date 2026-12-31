import type { SaveSphereVaultItem, SaveSphereVaultItemSummary, SaveSphereVaultItemType } from '@dude-devtools/contracts/hub';
import { SAVESPHERE_VAULT_FILES_PER_ITEM, SAVESPHERE_VAULT_FILE_MAX_BYTES, SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS, type SaveSphereVaultFile } from '@dude-devtools/contracts/hub';
import { VaultFileError, type VaultDeviceFiles } from './files';
import { classifyFailure, failureMessage, type VaultFailure } from './failures';
import type { VaultHubPort } from './hub-port';
import {
  CLIPBOARD_CLEAR_MS, NO_VAULT_FILES, PICKER_LOCK_AFTER_MS, fieldLimitProblem, fileSizeLabel, EXPIRY_MARGIN_MS, FALLBACK_TOKEN_LIFE_MS, MAX_TOKEN_LIFE_MS, REVEAL_MS, VAULT_FIELD_SPECS, VAULT_TYPE_LABEL, lockNotice, toSummaryView, unavailableText,
  type LockReason, type UnavailableReason, type VaultDraft, type VaultFailureKind, type VaultFilesView, type VaultFieldView, type VaultItemView, type VaultOutcome, type VaultRevisionRow, type VaultState,
  type VaultSummaryView, type VaultView,
} from './model';

/**
 * The Android vault session controller (32-SS2, Milestone 884, PD-175 to PD-177). Pure: the Hub port, the clock, the clipboard and the timers are injected, so the whole state
 * machine runs under node with a fake clock.
 *
 *   unavailable --(connected and enrolled)--> locked --openPrompt--> password-prompt --unlock--> unlocking --> unlocked --lock / expiry / background / 401 / 409--> locked
 *
 * What it guarantees (each one is asserted by `controller.spec.ts` and `security.spec.ts`):
 * - The vault token (`dvt_`, minted by the owner password re-entered just now) lives in this closure only: never in the view, a log, storage or the replica, and it is handed to
 *   nothing but the Hub port. The password is a parameter of `unlock` and is not kept.
 * - Every lock bumps an epoch: an answer that arrives after a lock is dropped, so a slow request can never repopulate a locked vault.
 * - Locking (explicit, background, token expiry, Hub lock, disconnect, 401 or 403) discards the token, the list, the open item, every reveal timer and flushes the clipboard.
 * - The plaintext of a masked field (a password, an ID number) is NOT in the view until the owner reveals it, and hides again after `REVEAL_MS`.
 * - A copy asks the Hub for the one field (audited there), writes the clipboard, and 30 seconds later clears it, but only if it still holds that value.
 * - The vault is online-only: this module imports no storage and no replica.
 */

export interface VaultClipboard {
  write(text: string): Promise<boolean>;
  /** Null when the platform will not let the app read it (Android 10 and later, from the background); then nothing is cleared. */
  read(): Promise<string | null>;
}
export interface VaultTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
export interface VaultAvailability {
  /** A device session for the enrolled Hub exists. */
  readonly connected: boolean;
  /** SaveSphere is on for this phone (the Hub gates the vault on the device's own category report). */
  readonly enrolled: boolean;
}
export interface VaultControllerOptions {
  readonly hub: VaultHubPort;
  readonly now: () => number;
  readonly clipboard: VaultClipboard;
  readonly timers: VaultTimers;
  /** The phone's pickers and file access for vault files; without them files can be listed and deleted only. */
  readonly files?: VaultDeviceFiles;
  readonly expiryMarginMs?: number;
  readonly revealMs?: number;
  readonly clipboardClearMs?: number;
}

export interface VaultController {
  view(): VaultView;
  subscribe(listener: () => void): () => void;
  /** Merges what the app knows. Losing either input locks the vault at once and discards the token. */
  setAvailability(patch: Partial<VaultAvailability>): void;
  /** When unavailable only because the Hub could not be reached: asks the Hub (no credential) and moves to `locked` if it answers. */
  probe(): Promise<void>;
  /** `locked` to `password-prompt`: only the Vault screen's explicit button calls it, so a deep link or another app cannot open the prompt. */
  openPrompt(): boolean;
  cancelPrompt(): void;
  /** Mints the token with the owner's password, opens the vault on the Hub and starts the token's timers. The password is not kept. */
  unlock(password: string): Promise<VaultOutcome>;
  /** Drops the token and everything decrypted. `remote` also locks the vault on the Hub (it affects every client). */
  lock(options?: { remote?: boolean }): Promise<void>;
  /** From `AppState`: anything but `active` locks. */
  handleAppState(state: string): void;
  loadItems(options?: { trashed?: boolean }): Promise<VaultOutcome>;
  search(query: string): Promise<VaultOutcome>;
  openItem(id: string): Promise<VaultOutcome>;
  openRevision(id: string, revision: number): Promise<VaultOutcome>;
  closeItem(): void;
  listRevisions(id: string): Promise<VaultOutcome<readonly VaultRevisionRow[]>>;
  reveal(field: string): boolean;
  hide(field: string): void;
  copy(field: string): Promise<VaultOutcome>;
  startCreate(type: SaveSphereVaultItemType): VaultDraft;
  /** The open item as a form: every plain field is filled, every masked one is empty ("keep"). Null when no item is open or it is an earlier revision or in the trash. */
  startEdit(): VaultDraft | null;
  saveDraft(draft: VaultDraft): Promise<VaultOutcome>;
  trash(id: string): Promise<VaultOutcome>;
  restore(id: string): Promise<VaultOutcome>;
  /** The files of one item; asking for another item drops the previous list and stops its transfer. */
  loadFiles(itemId: string): Promise<VaultOutcome>;
  /** The system file picker, then the upload. */
  addFile(): Promise<VaultOutcome>;
  /** The system folder picker, then a NEW document there: an existing file is never written over. A failure or lock removes what was written. */
  saveFile(fileId: string): Promise<VaultOutcome>;
  /** Step one of a delete: nothing is deleted. */
  previewFileDelete(fileId: string): Promise<VaultOutcome>;
  cancelFileDelete(): void;
  /** Step two: sends the preview's single-use token once, and nothing without a fresh preview. */
  confirmFileDelete(): Promise<VaultOutcome>;
  /** The screen closed: drops the names and stops a transfer. */
  closeFiles(): void;
}

const ok = (extra: { superseded?: boolean; id?: string; message?: string } = {}): VaultOutcome => ({ ok: true, value: undefined, ...extra });
const fail = (kind: VaultFailureKind): VaultOutcome<never> => ({ ok: false, kind, message: failureMessage(kind) });
const failed = (failure: VaultFailure): VaultOutcome<never> => ({ ok: false, kind: failure.kind, message: failure.message });

interface Current {
  readonly item: SaveSphereVaultItem;
  readonly viewingRevision: number | null;
}

const DELETE_TOKEN_TTL_MS = 60_000;
/** Carries a refused Hub step out of a file action. */
class StepFailed extends Error {
  constructor(readonly outcome: VaultOutcome<never>) { super('refused'); }
}

export function createVaultController(options: VaultControllerOptions): VaultController {
  const { hub, now, clipboard, timers } = options;
  const margin = options.expiryMarginMs ?? EXPIRY_MARGIN_MS;
  const revealMs = options.revealMs ?? REVEAL_MS;
  const clearMs = options.clipboardClearMs ?? CLIPBOARD_CLEAR_MS;

  let availability: VaultAvailability = { connected: false, enrolled: false };
  let state: VaultState = 'unavailable';
  let reason: UnavailableReason | null = 'not-connected';
  /** The vault token. Only this closure holds it. */
  let token: string | null = null;
  let expiresAt: number | null = null;
  let epoch = 0;
  let notice: string | null = null;
  let announcement = '';
  let list: readonly SaveSphereVaultItemSummary[] = [];
  let listMode: VaultView['listMode'] = 'live';
  let current: Current | null = null;
  const revealed = new Map<string, number>();
  const revealTimers = new Map<string, unknown>();
  let expiryTimer: unknown = null;
  let copied: string | null = null;
  let clipboardTimer: unknown = null;
  let version = 0;
  let filesView: VaultFilesView = NO_VAULT_FILES;
  let fileList: readonly SaveSphereVaultFile[] = [];
  /** The confirm token of a delete preview, never in the view. */
  let pendingDelete: { fileId: string; token: string; at: number } | null = null;
  let filesGeneration = 0;
  /** While our own system picker is up, leaving the foreground does not lock (the picker IS another activity). */
  let picking = 0;
  let cache: VaultView | null = null;
  const listeners = new Set<() => void>();

  const emit = (): void => {
    version += 1;
    cache = null;
    for (const listener of [...listeners]) { try { listener(); } catch { /* a listener never breaks the vault */ } }
  };

  const fieldViews = (item: SaveSphereVaultItem): readonly VaultFieldView[] => VAULT_FIELD_SPECS[item.type].map((spec): VaultFieldView => {
    const value = item.fields[spec.name] ?? '';
    const until = revealed.get(spec.name) ?? null;
    const shown = !spec.secret || until !== null;
    return { ...spec, value: shown ? value : null, empty: value === '', revealed: spec.secret && until !== null, hidesAt: spec.secret ? until : null };
  });
  const itemView = (value: Current): VaultItemView => ({
    id: value.item.id, type: value.item.type, typeLabel: VAULT_TYPE_LABEL[value.item.type], title: value.item.title, revision: value.item.revision, createdAt: value.item.createdAt,
    updatedAt: value.item.updatedAt, trashed: value.item.trashedAt !== null, viewingRevision: value.viewingRevision, fields: fieldViews(value.item),
  });
  const build = (): VaultView => ({
    state, reason, notice, announcement, expiresAt, items: list.map(toSummaryView), listMode, item: current === null ? null : itemView(current), files: filesView, version,
  });

  const clearReveals = (): void => {
    for (const handle of revealTimers.values()) timers.clearTimeout(handle);
    revealTimers.clear();
    revealed.clear();
  };
  const clearExpiry = (): void => {
    if (expiryTimer !== null) timers.clearTimeout(expiryTimer);
    expiryTimer = null;
  };
  const cancelClipboardTimer = (): void => {
    if (clipboardTimer !== null) timers.clearTimeout(clipboardTimer);
    clipboardTimer = null;
  };
  /** Best effort: clears the clipboard only while it still holds the value this controller copied. */
  const flushClipboard = async (): Promise<boolean> => {
    const value = copied;
    copied = null;
    cancelClipboardTimer();
    if (value === null) return false;
    try {
      if ((await clipboard.read()) !== value) return false;
      return await clipboard.write('');
    } catch { return false; }
  };

  const clearFiles = (): void => {
    filesGeneration += 1;
    filesView = NO_VAULT_FILES;
    fileList = [];
    pendingDelete = null;
  };
  const patchFiles = (patch: Partial<VaultFilesView>): void => { filesView = { ...filesView, ...patch }; emit(); };
  const showFiles = (files: readonly SaveSphereVaultFile[]): void => {
    fileList = files;
    patchFiles({ rows: files.map((file) => ({ id: file.id, name: file.name, size: file.size, sizeLabel: fileSizeLabel(file.size) })) });
  };

  /** Everything decrypted and the token go; `state` becomes `locked` (or stays/becomes `unavailable`). */
  const discard = (): string | null => {
    const previous = token;
    epoch += 1;
    token = null;
    expiresAt = null;
    clearExpiry();
    clearReveals();
    list = [];
    listMode = 'live';
    current = null;
    clearFiles();
    return previous;
  };
  const lockWith = async (why: LockReason, remote = false): Promise<void> => {
    const wasOpen = state === 'unlocked' || state === 'unlocking';
    const previous = discard();
    const clipboardFlush = flushClipboard();
    state = availability.connected && availability.enrolled ? 'locked' : 'unavailable';
    if (state === 'unavailable') reason = availability.connected ? 'not-enrolled' : 'not-connected';
    else reason = null;
    notice = state === 'unavailable' ? unavailableText(reason!) : wasOpen ? lockNotice(why) : null;
    announcement = wasOpen ? (why === 'user' ? 'Vault locked' : `Vault locked. ${lockNotice(why) ?? ''}`.trim()) : '';
    emit();
    if (remote && previous !== null) { try { await hub.lock(previous); } catch { /* the Hub's idle timeout still locks it */ } }
    await clipboardFlush;
  };

  const markUnavailable = (why: UnavailableReason): void => {
    discard();
    void flushClipboard();
    state = 'unavailable';
    reason = why;
    notice = unavailableText(why);
    announcement = '';
    emit();
  };

  /** One authenticated call: stale answers (a lock happened meanwhile) are dropped, and a 401, 403 or 409 `vault-locked` locks. */
  async function authed<T>(run: (bearer: string) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; outcome: VaultOutcome<never> }> {
    if (state !== 'unlocked' || token === null) return { ok: false, outcome: fail('not-unlocked') };
    if (expiresAt !== null && now() >= expiresAt) { void lockWith('expired'); return { ok: false, outcome: fail('expired') }; }
    const mine = epoch;
    try {
      const value = await run(token);
      if (mine !== epoch) return { ok: false, outcome: fail('vault-locked') };
      return { ok: true, value };
    } catch (error) {
      if (mine !== epoch) return { ok: false, outcome: fail('vault-locked') };
      // A local file problem is not a Hub refusal: it goes to the file action with its own sentence.
      if (error instanceof VaultFileError) return { ok: false, outcome: { ok: false, kind: 'file', message: error.message } };
      const failure = classifyFailure(error, 'call');
      if (failure.kind === 'expired') void lockWith('expired');
      else if (failure.kind === 'vault-locked') void lockWith('hub-locked');
      else { notice = failure.message; emit(); }
      return { ok: false, outcome: failed(failure) };
    }
  }

  const scheduleExpiry = (): void => {
    clearExpiry();
    if (expiresAt === null) return;
    const wait = Math.max(0, expiresAt - margin - now());
    expiryTimer = timers.setTimeout(() => { expiryTimer = null; void lockWith('expired'); }, wait);
  };

  const unlockFailed = (failure: VaultFailure): VaultOutcome<never> => {
    discard();
    if (failure.kind === 'no-vault' || failure.kind === 'recovery-required' || failure.kind === 'hub-unavailable') {
      markUnavailable(failure.kind);
      return failed(failure);
    }
    if (failure.kind === 'not-connected') { markUnavailable('not-connected'); return failed(failure); }
    // The prompt stays open (a typo is not a reason to leave it); the field was already cleared by the screen.
    state = 'password-prompt';
    reason = null;
    notice = failure.message;
    announcement = failure.message;
    emit();
    return failed(failure);
  };

  const replaceInList = (summary: SaveSphereVaultItemSummary): void => {
    list = list.map((row) => (row.id === summary.id ? summary : row));
  };

  const draftFields = (draft: VaultDraft, original: SaveSphereVaultItem | null): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const spec of VAULT_FIELD_SPECS[draft.type]) {
      const value = draft.fields[spec.name] ?? '';
      if (original === null) { if (value !== '') out[spec.name] = value; continue; }
      if (spec.secret ? value !== '' : value !== (original.fields[spec.name] ?? '')) out[spec.name] = value;
    }
    return out;
  };

  /**
   * One file action on the listed item: one at a time, and anything that answers after the list was dropped (a lock, another item, the screen closed) is discarded.
   * `run` gets `alive`, which it calls between every step so a transfer stops at once.
   */
  async function fileAction(run: (itemId: string, alive: () => void) => Promise<string | null>): Promise<VaultOutcome> {
    const itemId = filesView.itemId;
    if (state !== 'unlocked' || itemId === null) return fail('not-unlocked');
    if (filesView.busy) return fail('busy');
    const mine = filesGeneration;
    const alive = (): void => { if (mine !== filesGeneration) throw new VaultFileError('Stopped.'); };
    patchFiles({ busy: true, problem: null, message: null });
    try {
      const message = await run(itemId, alive);
      alive();
      patchFiles({ busy: false, progress: null, message });
      return ok(message === null ? {} : { message });
    } catch (error) {
      const outcome: VaultOutcome<never> = error instanceof StepFailed ? error.outcome
        : { ok: false, kind: 'file', message: error instanceof VaultFileError ? error.message : failureMessage('file') };
      if (mine === filesGeneration) patchFiles({ busy: false, progress: null, problem: outcome.ok ? null : outcome.message });
      return outcome;
    }
  }

  /** `authed` for one step of a file action: a refusal ends the action with its outcome. */
  async function step<T>(run: (bearer: string) => Promise<T>): Promise<T> {
    const result = await authed(run);
    if (!result.ok) throw new StepFailed(result.outcome);
    return result.value;
  }

  /** Runs one system picker without locking for it; back after too long, or with the token over, the vault locks. */
  async function duringPicker<T>(pick: () => Promise<T>): Promise<T> {
    const since = now();
    picking += 1;
    try {
      return await pick();
    } catch (error) {
      throw error instanceof VaultFileError ? error : new VaultFileError('The file picker could not be opened.');
    } finally {
      picking -= 1;
      if (state === 'unlocked' && now() - since >= PICKER_LOCK_AFTER_MS) await lockWith('background');
      else if (state === 'unlocked' && expiresAt !== null && now() >= expiresAt) await lockWith('expired');
    }
  }

  async function loadItems(loadOptions: { trashed?: boolean } = {}): Promise<VaultOutcome> {
    const trashed = loadOptions.trashed === true;
    const result = await authed((bearer) => hub.listItems(bearer, { trashed }));
    if (!result.ok) return result.outcome;
    list = result.value.items;
    listMode = trashed ? 'trash' : 'live';
    emit();
    return ok();
  }

  return {
    view() { return cache ??= build(); },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },

    setAvailability(patch) {
      const next = { ...availability, ...patch };
      if (next.connected === availability.connected && next.enrolled === availability.enrolled) return;
      const lost = (availability.connected && !next.connected) || (availability.enrolled && !next.enrolled);
      availability = next;
      if (next.connected && next.enrolled) {
        if (state === 'unavailable' && (reason === 'not-connected' || reason === 'not-enrolled')) { state = 'locked'; reason = null; notice = null; announcement = ''; emit(); }
        return;
      }
      if (lost || state !== 'unavailable') void lockWith(next.connected ? 'unavailable' : 'disconnected');
      else { reason = next.connected ? 'not-enrolled' : 'not-connected'; notice = unavailableText(reason); emit(); }
    },

    async probe() {
      if (state !== 'locked' && !(state === 'unavailable' && reason === 'offline')) return;
      if (!availability.connected || !availability.enrolled) return;
      let reached = true;
      try { await hub.probe(); } catch { reached = false; }
      if (reached && state === 'unavailable' && reason === 'offline') { state = 'locked'; reason = null; notice = null; emit(); }
      else if (!reached && state === 'locked') markUnavailable('offline');
    },

    openPrompt() {
      if (state !== 'locked') return false;
      state = 'password-prompt';
      notice = null;
      announcement = 'Enter your password to unlock the vault';
      emit();
      return true;
    },
    cancelPrompt() {
      if (state !== 'password-prompt') return;
      state = 'locked';
      notice = null;
      announcement = '';
      emit();
    },

    async unlock(password) {
      if (state !== 'password-prompt' && state !== 'locked') return fail(state === 'unlocking' ? 'busy' : state === 'unlocked' ? 'busy' : 'not-connected');
      const mine = ++epoch;
      state = 'unlocking';
      reason = null;
      notice = null;
      announcement = 'Unlocking the vault';
      emit();
      let bearer: string;
      let end: number;
      try {
        const minted = await hub.mintToken(password);
        const at = now();
        const parsed = Date.parse(minted.expiresAt);
        end = Math.min(Number.isFinite(parsed) ? parsed : at + FALLBACK_TOKEN_LIFE_MS, at + MAX_TOKEN_LIFE_MS);
        bearer = minted.token;
      } catch (error) {
        if (mine !== epoch) return fail('vault-locked');
        return unlockFailed(classifyFailure(error, 'mint'));
      }
      if (mine !== epoch) return fail('vault-locked');
      if (end - margin <= now()) return unlockFailed({ kind: 'refused', message: failureMessage('refused') });
      try {
        const status = await hub.status(bearer);
        if (mine !== epoch) return fail('vault-locked');
        if (status.state === 'none') return unlockFailed({ kind: 'no-vault', message: failureMessage('no-vault') });
        if (status.state === 'recovery-required') return unlockFailed({ kind: 'recovery-required', message: failureMessage('recovery-required') });
        if (status.state === 'locked') await hub.unlock(bearer);
      } catch (error) {
        if (mine !== epoch) return fail('vault-locked');
        return unlockFailed(classifyFailure(error, 'call'));
      }
      if (mine !== epoch) return fail('vault-locked');
      token = bearer;
      expiresAt = end;
      state = 'unlocked';
      notice = null;
      announcement = 'Vault unlocked';
      scheduleExpiry();
      emit();
      return ok();
    },

    async lock(lockOptions = {}) {
      if (state === 'unavailable') { await flushClipboard(); return; }
      await lockWith('user', lockOptions.remote === true);
    },

    handleAppState(next) {
      if (next === 'active' || (picking > 0 && state === 'unlocked')) return;
      if (state === 'unlocked' || state === 'unlocking' || state === 'password-prompt') void lockWith('background');
      else void flushClipboard();
    },

    loadItems,

    async search(query) {
      const text = query.trim();
      if (text === '') return loadItems();
      const result = await authed((bearer) => hub.search(bearer, text.slice(0, 200)));
      if (!result.ok) return result.outcome;
      list = result.value.items;
      listMode = 'search';
      emit();
      return ok();
    },

    async openItem(id) {
      const result = await authed((bearer) => hub.getItem(bearer, id));
      if (!result.ok) return result.outcome;
      clearReveals();
      if (filesView.itemId !== id) clearFiles();
      current = { item: result.value, viewingRevision: null };
      emit();
      return ok({ id });
    },

    async openRevision(id, revision) {
      const result = await authed((bearer) => hub.getRevision(bearer, id, revision));
      if (!result.ok) return result.outcome;
      clearReveals();
      current = { item: result.value, viewingRevision: revision };
      emit();
      return ok({ id });
    },

    closeItem() {
      if (current === null) return;
      clearReveals();
      clearFiles();
      current = null;
      emit();
    },

    async listRevisions(id) {
      const result = await authed((bearer) => hub.listRevisions(bearer, id));
      if (!result.ok) return result.outcome;
      return { ok: true, value: result.value.revisions.map((row): VaultRevisionRow => ({ revision: row.revision, createdAt: row.createdAt })) };
    },

    reveal(field) {
      if (state !== 'unlocked' || current === null) return false;
      const spec = VAULT_FIELD_SPECS[current.item.type].find((entry) => entry.name === field);
      if (spec === undefined || !spec.secret) return false;
      const earlier = revealTimers.get(field);
      if (earlier !== undefined) timers.clearTimeout(earlier);
      revealed.set(field, now() + revealMs);
      revealTimers.set(field, timers.setTimeout(() => {
        revealTimers.delete(field);
        revealed.delete(field);
        announcement = `${spec.label} hidden`;
        emit();
      }, revealMs));
      announcement = `${spec.label} shown for ${Math.round(revealMs / 1000)} seconds`;
      emit();
      return true;
    },

    hide(field) {
      const handle = revealTimers.get(field);
      if (handle !== undefined) timers.clearTimeout(handle);
      revealTimers.delete(field);
      if (revealed.delete(field)) { announcement = 'Hidden'; emit(); }
    },

    async copy(field) {
      const shown = current;
      if (shown === null) return fail('not-unlocked');
      const spec = VAULT_FIELD_SPECS[shown.item.type].find((entry) => entry.name === field);
      if (spec === undefined) return fail('invalid');
      const result = await authed((bearer) => hub.copyField(bearer, shown.item.id, field));
      if (!result.ok) return result.outcome;
      const value = result.value.value;
      let written = false;
      try { written = await clipboard.write(value); } catch { written = false; }
      if (!written) { notice = 'The value could not be copied.'; emit(); return { ok: false, kind: 'refused', message: notice }; }
      cancelClipboardTimer();
      copied = value;
      clipboardTimer = timers.setTimeout(() => {
        clipboardTimer = null;
        void flushClipboard().then((cleared) => { if (cleared) { announcement = 'Clipboard cleared'; emit(); } });
      }, clearMs);
      const message = `${spec.label} copied. The clipboard is cleared after ${Math.round(clearMs / 1000)} seconds if it still holds it.`;
      announcement = message;
      emit();
      return ok({ message });
    },

    startCreate(type) {
      return { id: null, type, title: '', fields: {}, basedOnRevision: null };
    },

    startEdit() {
      if (current === null || current.viewingRevision !== null || current.item.trashedAt !== null) return null;
      const fields: Record<string, string> = {};
      for (const spec of VAULT_FIELD_SPECS[current.item.type]) fields[spec.name] = spec.secret ? '' : current.item.fields[spec.name] ?? '';
      return { id: current.item.id, type: current.item.type, title: current.item.title, fields, basedOnRevision: current.item.revision };
    },

    async saveDraft(draft) {
      const title = draft.title.trim();
      if (title === '') return { ok: false, kind: 'invalid', message: 'Give the item a title.' };
      const tooLong = fieldLimitProblem(draft.type, draft.fields);
      if (tooLong !== null) return { ok: false, kind: 'invalid', message: tooLong };
      if (draft.id === null) {
        const fields = draftFields(draft, null);
        const result = await authed((bearer) => hub.createItem(bearer, { type: draft.type, title, ...(Object.keys(fields).length === 0 ? {} : { fields }) }));
        if (!result.ok) return result.outcome;
        current = { item: result.value, viewingRevision: null };
        clearReveals();
        announcement = 'Saved to the vault.';
        emit();
        return ok({ id: result.value.id, message: 'Saved to the vault.' });
      }
      const original = current !== null && current.item.id === draft.id && current.viewingRevision === null ? current.item : null;
      if (original === null) return fail('invalid');
      const fields = draftFields(draft, original);
      const titleChanged = title !== original.title;
      if (!titleChanged && Object.keys(fields).length === 0) return ok({ id: draft.id, message: 'No changes to save.' });
      const body = { ...(titleChanged ? { title } : {}), ...(Object.keys(fields).length === 0 ? {} : { fields }), ...(draft.basedOnRevision === null ? {} : { basedOnRevision: draft.basedOnRevision }) };
      const result = await authed((bearer) => hub.updateItem(bearer, draft.id!, body));
      if (!result.ok) return result.outcome;
      clearReveals();
      current = { item: result.value.item, viewingRevision: null };
      replaceInList({ id: result.value.item.id, type: result.value.item.type, title: result.value.item.title, revision: result.value.item.revision, createdAt: result.value.item.createdAt, updatedAt: result.value.item.updatedAt, trashedAt: result.value.item.trashedAt });
      const superseded = result.value.superseded;
      const message = superseded ? 'Saved, and it replaced a newer version made somewhere else. The earlier version is in History.' : 'Saved to the vault.';
      announcement = message;
      emit();
      return ok({ id: draft.id, superseded, message });
    },

    async trash(id) {
      const result = await authed((bearer) => hub.trashItem(bearer, id));
      if (!result.ok) return result.outcome;
      list = list.filter((row) => row.id !== id);
      if (current?.item.id === id) { clearReveals(); current = null; }
      announcement = 'Moved to trash';
      emit();
      return ok({ id, message: 'Moved to trash.' });
    },

    async restore(id) {
      const result = await authed((bearer) => hub.restoreItem(bearer, id));
      if (!result.ok) return result.outcome;
      list = list.filter((row) => row.id !== id);
      announcement = 'Restored';
      emit();
      return ok({ id, message: 'Restored.' });
    },

    async loadFiles(itemId) {
      if (state !== 'unlocked') return fail('not-unlocked');
      if (filesView.itemId !== itemId) { clearFiles(); patchFiles({ itemId }); }
      return fileAction(async (id, alive) => {
        const listed = await step((bearer) => hub.listFiles(bearer, id));
        alive();
        showFiles(listed.files);
        return null;
      });
    },

    async addFile() {
      const device = options.files;
      if (device === undefined) return fail('file');
      return fileAction(async (id, alive) => {
        pendingDelete = null;
        patchFiles({ pendingDelete: null });
        const picked = await duringPicker(() => device.pick());
        if (picked === null) return null;
        try {
          alive();
          if (fileList.length >= SAVESPHERE_VAULT_FILES_PER_ITEM) throw new VaultFileError(`An item holds at most ${SAVESPHERE_VAULT_FILES_PER_ITEM} files.`);
          if (picked.size > SAVESPHERE_VAULT_FILE_MAX_BYTES) throw new VaultFileError('That file is too large: a vault file is at most 512 MiB.');
          if (picked.name.length === 0 || picked.name.length > SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS) throw new VaultFileError(`A file name is 1 to ${SAVESPHERE_VAULT_FILE_NAME_MAX_CHARS} characters.`);
          patchFiles({ progress: { kind: 'upload', name: picked.name, done: 0, total: picked.size } });
          const added = await step((bearer) => hub.uploadFile(bearer, id, {
            name: picked.name, type: picked.type.slice(0, 127), size: picked.size,
            slice: async (start, end) => { alive(); return picked.read(end - start); },
          }, (done, total) => { alive(); patchFiles({ progress: { kind: 'upload', name: picked.name, done, total } }); }));
          alive();
          showFiles([...fileList, added]);
          return 'The file was added.';
        } finally {
          picked.close();
        }
      });
    },

    async saveFile(fileId) {
      const device = options.files;
      const file = fileList.find((row) => row.id === fileId);
      if (device === undefined || file === undefined) return fail('file');
      return fileAction(async (id, alive) => {
        const folder = await duringPicker(() => device.pickFolder());
        if (folder === null) return null;
        alive();
        const target = folder.create(file.name);
        try {
          let done = 0;
          patchFiles({ progress: { kind: 'download', name: file.name, done, total: file.size } });
          await step((bearer) => hub.downloadFile(bearer, id, file, (chunk) => {
            alive();
            target.write(chunk);
            done += chunk.length;
            patchFiles({ progress: { kind: 'download', name: file.name, done, total: file.size } });
          }));
          alive();
          target.done();
        } catch (error) {
          if (!target.discard()) throw new VaultFileError(`The save did not finish, and a partly written copy named "${target.name}" could not be removed. Delete it yourself.`);
          throw error;
        }
        return `Saved as "${target.name}".`;
      });
    },

    async previewFileDelete(fileId) {
      return fileAction(async (id, alive) => {
        pendingDelete = null;
        patchFiles({ pendingDelete: null });
        const preview = await step((bearer) => hub.previewFileDelete(bearer, id, fileId));
        alive();
        pendingDelete = { fileId: preview.fileId, token: preview.confirmToken, at: now() };
        patchFiles({ pendingDelete: { fileId: preview.fileId, name: preview.name, sizeLabel: fileSizeLabel(preview.size) } });
        return null;
      });
    },

    cancelFileDelete() {
      if (pendingDelete === null) return;
      pendingDelete = null;
      patchFiles({ pendingDelete: null });
    },

    async confirmFileDelete() {
      const pending = pendingDelete;
      if (pending === null) return fail('invalid');
      return fileAction(async (id, alive) => {
        pendingDelete = null;
        patchFiles({ pendingDelete: null });
        if (now() - pending.at >= DELETE_TOKEN_TTL_MS) throw new VaultFileError('The preview is older than 60 seconds, so nothing was deleted. Preview again.');
        await step((bearer) => hub.deleteFile(bearer, id, pending.fileId, pending.token));
        alive();
        showFiles(fileList.filter((row) => row.id !== pending.fileId));
        return 'The file was deleted.';
      });
    },

    closeFiles() {
      if (filesView.itemId === null) return;
      clearFiles();
      emit();
    },
  };
}

export type { VaultSummaryView };
