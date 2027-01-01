import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { DesktopHubResult, DesktopVaultBridge, DesktopVaultItem, DesktopVaultItemSummary, DesktopVaultStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { PLATFORM_BRIDGE } from '../../platform/platform-bridge.adapter';
import { VAULT_CLIPBOARD } from '../savesphere-vault.store';
import { VAULT_REVEAL_MS, VAULT_TICK_MS, createClipboardGuard } from '../savesphere-vault';

/** The one sentence of a host without the desktop vault bridge. */
export const DESKTOP_VAULT_UNAVAILABLE_TEXT = 'The vault is not available in this build.';
/** Why the vault cannot be used right now, one fixed sentence per closed reason of the main process. */
export const DESKTOP_VAULT_UNAVAILABLE_SENTENCES: Readonly<Record<string, string>> = {
  offline: 'The vault is not available offline. It opens only while this device is connected to your Hub.',
  'not-enrolled': 'The vault needs this device to be connected to your Hub. Connect it in Settings first.',
  blocked: 'This device cannot use its Hub right now, so the vault is not available.',
  agent: 'The device agent is not running, so the vault is not available.',
};
/** What the Lock reason is called to the owner (closed list; never content). */
export const DESKTOP_VAULT_LOCK_NOTES: Readonly<Record<string, string>> = {
  manual: 'The vault is locked.',
  idle: 'The vault locked itself because nothing happened for a while.',
  suspend: 'The vault locked because the computer went to sleep.',
  'lock-screen': 'The vault locked because the screen was locked.',
  quit: 'The vault locked.',
  'token-expired': 'The vault locked because its session ended. Unlock it again.',
  'renderer-reset': 'The vault locked because the window was reloaded.',
  unavailable: 'The vault locked because the Hub could not be reached.',
  'session-ended': 'The vault locked because its session ended. Unlock it again.',
  'hub-locked': 'The Hub locked the vault.',
};

export interface DesktopVaultNoteDraft { readonly title: string; readonly body: string }

/**
 * The desktop vault screen's state (32-SS5, Milestone 1043, PD-261, PD-264). EVERYTHING here is memory only and every decrypted value arrives from Electron main per request (`window.dude.savesphereVault`); main owns the
 * session, the token and the idle lock. This store never reads or writes browser storage, IndexedDB or the console, never touches the SaveSphere store, the read cache or the Command Palette, and `clearPlaintext` is the one
 * drop: it runs the moment main reports anything but `unlocked`, on a lock, and when the page is left. The password is a parameter of `unlock` and is not kept. A copy goes through the vault's own timed-clear clipboard guard.
 */
@Injectable({ providedIn: 'root' })
export class DesktopVaultStore {
  private readonly platform = inject(PLATFORM_BRIDGE);
  private readonly clipboardDeps = inject(VAULT_CLIPBOARD);

  readonly status = signal<DesktopVaultStatus | null>(null);
  private readonly statusAt = signal(Date.now());
  private readonly nowState = signal(Date.now());
  readonly items = signal<readonly DesktopVaultItemSummary[]>([]);
  readonly selected = signal<DesktopVaultItem | null>(null);
  /** The search hits shown instead of the list, or null without a query. */
  readonly searchHits = signal<readonly DesktopVaultItemSummary[] | null>(null);
  readonly editor = signal<{ readonly mode: 'closed' } | { readonly mode: 'create' } | { readonly mode: 'edit' }>({ mode: 'closed' });
  readonly revealed = signal<string | null>(null);
  readonly busy = signal<string | null>(null);
  readonly error = signal<{ readonly code: string; readonly message: string; readonly retryAfterMs?: number } | null>(null);
  readonly notice = signal('');
  readonly clipboardMessage = signal('');

  readonly available = computed(() => this.bridge() !== undefined);
  readonly state = computed(() => this.status()?.state ?? 'unknown');
  /** The time to the idle lock on this page's clock, measured from the moment main reported it; null unless unlocked. */
  readonly remainingMs = computed(() => {
    const status = this.status();
    if (status === null || status.state !== 'unlocked' || status.idleRemainingMs === null) return null;
    return Math.max(0, status.idleRemainingMs - (this.nowState() - this.statusAt()));
  });

  private revealTimer: ReturnType<typeof setTimeout> | undefined;
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  private off: (() => void) | undefined;
  private readonly clipboard = createClipboardGuard({
    write: (text) => this.clipboardDeps.write(text),
    read: this.clipboardDeps.read === undefined ? undefined : () => this.clipboardDeps.read!(),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    announce: (message) => this.clipboardMessage.set(message),
  });

  constructor() { inject(DestroyRef).onDestroy(() => this.leave()); }

  private bridge(): DesktopVaultBridge | undefined { return this.platform.get()?.savesphereVault; }

  /** Starts listening to main's state pushes and reads the status. Idempotent. */
  async start(): Promise<void> {
    const bridge = this.bridge();
    if (bridge === undefined) return;
    this.off ??= bridge.onStateChanged((status) => this.adopt(status));
    this.tickTimer ??= setInterval(() => this.nowState.set(Date.now()), VAULT_TICK_MS);
    await this.refreshStatus();
  }

  async refreshStatus(): Promise<void> {
    const bridge = this.bridge();
    if (bridge === undefined) return;
    const result = await bridge.status();
    if (result.ok) this.adopt(result.result);
    else this.fail(result);
  }

  private adopt(status: DesktopVaultStatus): void {
    const was = this.status()?.state;
    this.statusAt.set(Date.now());
    this.nowState.set(Date.now());
    this.status.set(status);
    if (status.state !== 'unlocked') {
      this.clearPlaintext();
      if (was === 'unlocked') this.notice.set(DESKTOP_VAULT_LOCK_NOTES[status.lastLock ?? 'manual'] ?? 'The vault is locked.');
    } else if (was !== 'unlocked') {
      this.notice.set('The vault is unlocked.');
    }
  }

  private fail(result: Extract<DesktopHubResult<unknown>, { ok: false }>): void {
    this.error.set({ code: result.error.code, message: result.error.message, ...(result.error.retryAfterMs === undefined ? {} : { retryAfterMs: result.error.retryAfterMs }) });
    // A refusal that means the session is gone leaves nothing on screen.
    if (result.error.code === 'vault-locked' || result.error.code === 'session-ended') this.clearPlaintext();
  }

  /** Drops every decrypted value and the clipboard copy. */
  clearPlaintext(): void {
    this.items.set([]);
    this.searchHits.set(null);
    this.selected.set(null);
    this.editor.set({ mode: 'closed' });
    this.revealed.set(null);
    if (this.revealTimer !== undefined) clearTimeout(this.revealTimer);
    this.revealTimer = undefined;
    void this.clipboard.flush();
  }

  /** One bridge request with the busy label and the fixed-sentence error; null when refused. */
  async run<T>(label: string, work: (bridge: DesktopVaultBridge) => Promise<DesktopHubResult<T>>): Promise<T | null> {
    const bridge = this.bridge();
    if (bridge === undefined) return null;
    this.busy.set(label);
    this.error.set(null);
    try {
      const result = await work(bridge);
      if (result.ok) return result.result;
      this.fail(result);
      return null;
    } finally {
      this.busy.set(null);
    }
  }

  /** The password leaves this call as the argument and is not kept. */
  async unlock(password: string, options: { readonly items?: boolean } = {}): Promise<boolean> {
    const status = await this.run('unlock', (b) => b.unlock({ password }));
    if (status === null) { await this.refreshStatus(); return false; }
    this.adopt(status);
    if (options.items !== false) await this.loadList();
    return true;
  }

  async lock(): Promise<void> {
    const status = await this.run('lock', (b) => b.lock());
    if (status !== null) this.adopt(status);
    else await this.refreshStatus();
  }

  async loadList(trashed = false): Promise<void> {
    const answer = await this.run('list', (b) => b.list({ trashed }));
    if (answer !== null) this.items.set(answer.items);
  }

  async open(id: string): Promise<void> {
    const item = await this.run('open', (b) => b.get({ id }));
    if (item !== null) { this.selected.set(item); this.revealed.set(null); this.editor.set({ mode: 'closed' }); }
  }

  /** A file request reached main, which restarted the idle clock without pushing a status. */
  noteActivity(): void {
    const status = this.status();
    if (status?.state !== 'unlocked') return;
    this.statusAt.set(Date.now());
    this.nowState.set(Date.now());
    this.status.set({ ...status, idleRemainingMs: status.idleTimeoutMs });
  }

  closeItem(): void { this.selected.set(null); this.revealed.set(null); this.editor.set({ mode: 'closed' }); }
  startCreate(): void { this.selected.set(null); this.editor.set({ mode: 'create' }); }
  startEdit(): void { if (this.selected()?.type === 'secure-note' && this.selected()?.trashedAt === null) this.editor.set({ mode: 'edit' }); }
  cancelEdit(): void { this.editor.set({ mode: 'closed' }); }

  /** Creates (or saves) a plain secure note: a title and a body, nothing else. */
  async saveNote(draft: DesktopVaultNoteDraft): Promise<boolean> {
    const editor = this.editor();
    if (editor.mode === 'closed') return false;
    const current = this.selected();
    const saved = editor.mode === 'create'
      ? await this.run('save', (b) => b.create({ type: 'secure-note', title: draft.title, fields: { body: draft.body } }))
      : current === null ? null : (await this.run('save', (b) => b.update({ id: current.id, title: draft.title, fields: { body: draft.body }, basedOnRevision: current.revision })))?.item ?? null;
    if (saved === null) return false;
    this.selected.set(saved);
    this.editor.set({ mode: 'closed' });
    this.notice.set('Saved.');
    await this.loadList();
    return true;
  }

  async trash(id: string): Promise<void> {
    if ((await this.run('trash', (b) => b.trash({ id }))) === null) return;
    this.closeItem();
    this.notice.set('Moved to the vault trash.');
    await this.loadList();
  }

  /** Shows one secret field for 30 seconds. */
  reveal(field: string): void {
    this.revealed.set(field);
    if (this.revealTimer !== undefined) clearTimeout(this.revealTimer);
    this.revealTimer = setTimeout(() => this.revealed.set(null), VAULT_REVEAL_MS);
  }
  hide(): void { this.revealed.set(null); }

  /** Asks main for the one field (audited on the Hub) and puts it on the clipboard for 30 seconds. */
  async copy(id: string, field: string, label: string): Promise<void> {
    const answer = await this.run('copy', (b) => b.copy({ id, field }));
    if (answer !== null) await this.clipboard.copy(answer.value, label);
  }

  /** Leaving the page: lock (main tells the Hub) and drop everything. */
  leave(): void {
    this.off?.();
    this.off = undefined;
    if (this.tickTimer !== undefined) clearInterval(this.tickTimer);
    this.tickTimer = undefined;
    this.clearPlaintext();
    const bridge = this.bridge();
    if (this.status()?.state === 'unlocked' && bridge !== undefined) void bridge.lock();
  }
}
