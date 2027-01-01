import type { CaptureStatus } from '@dude-devtools/contracts';
import type { QuickCaptureApi, QuickCaptureAttachment, QuickCaptureRecent, QuickCaptureResult, QuickCaptureShown } from './quick-capture-contract';
import {
  ackSentence, appearanceAttributes, applyClipboard, applyDroppedText, bannersFor, buildDraft, formatBytes, keyAction, queueSummary, recentRows,
} from './quick-capture-logic';

/**
 * The quick-capture page's behaviour (32-SS3, Milestone 901 part B, PD-188). `mountQuickCapture(document, window.quickCapture)` wires the static markup in `quick-capture.html` to the
 * sandboxed preload's `QuickCaptureApi`; `quick-capture-page.ts` is the one-line bootstrap, so a spec can mount it against a fake bridge. The page is dependency-free, builds DOM with
 * `textContent` and `createElement` only (never HTML), keeps no paths (attachments are opaque grant ids) and holds no timers beyond a short debounce and the post-save hide.
 *
 * Behaviour: Enter saves (Shift+Enter is a newline, Esc hides), the box auto-grows, the clipboard text is a chip the owner presses, files come from a drop or the picker, the save is
 * acknowledged at once (`locally saved`), the "Recent captures" list follows the queue's pushes, a failed capture has Retry, and banners say why the shortcut or the upload is not working.
 */

/** After a save that needs no attention the window hides itself; any key or click in that time keeps it open. */
export const QUICK_AUTO_HIDE_MS = 1500;
/** Queue pushes are bursts (one per state change); the list is refetched once after they settle. */
export const QUICK_REFRESH_DEBOUNCE_MS = 150;
const FILES_MAX = 20;

export interface QuickMountOptions { readonly autoHideMs?: number; readonly refreshDebounceMs?: number }
export interface QuickMounted { readonly dispose: () => void }

function required<T extends HTMLElement>(doc: Document, id: string): T {
  const element = doc.getElementById(id);
  if (element === null) throw new Error(`quick-capture: missing #${id}`);
  return element as T;
}

export function mountQuickCapture(doc: Document, bridge: QuickCaptureApi, options: QuickMountOptions = {}): QuickMounted {
  const win = doc.defaultView;
  const autoHideMs = options.autoHideMs ?? QUICK_AUTO_HIDE_MS;
  const debounceMs = options.refreshDebounceMs ?? QUICK_REFRESH_DEBOUNCE_MS;

  const text = required<HTMLTextAreaElement>(doc, 'text');
  const remark = required<HTMLInputElement>(doc, 'remark');
  const offer = required<HTMLElement>(doc, 'offer');
  const useClipboard = required<HTMLButtonElement>(doc, 'use-clipboard');
  const files = required<HTMLUListElement>(doc, 'files');
  const pick = required<HTMLButtonElement>(doc, 'pick');
  const save = required<HTMLButtonElement>(doc, 'save');
  const status = required<HTMLElement>(doc, 'status');
  const queue = required<HTMLElement>(doc, 'queue');
  const banners = required<HTMLElement>(doc, 'banners');
  const recent = required<HTMLUListElement>(doc, 'recent');
  const recentEmpty = required<HTMLElement>(doc, 'recent-empty');
  const openInbox = required<HTMLButtonElement>(doc, 'open-inbox');

  let attachments: QuickCaptureAttachment[] = [];
  let clipboardOffer: string | null = null;
  let queueStatus: CaptureStatus | null = null;
  let hotkeyProblem = false;
  let saving = false;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshSeq = 0;
  let disposed = false;
  const retrying = new Set<string>();
  let lastRecent: readonly QuickCaptureRecent[] = [];

  // ---- Appearance: the generated theme CSS selects on the data-* axes. Theme and contrast follow the native theme until the app's own axes (accent, density, ...) arrive with a summon.
  let appAppearance: Readonly<Record<string, string>> = {};
  const root = doc.documentElement;
  const mediaLists: MediaQueryList[] = [];
  const applyAppearance = (): void => {
    const matches = (query: string): boolean => (typeof win?.matchMedia === 'function' ? win.matchMedia(query).matches : false);
    const attributes = appearanceAttributes({ prefersLight: matches('(prefers-color-scheme: light)'), prefersMoreContrast: matches('(prefers-contrast: more)') });
    for (const [name, value] of Object.entries({ ...attributes, ...appAppearance })) root.setAttribute(name, value);
  };
  applyAppearance();
  if (typeof win?.matchMedia === 'function') {
    for (const query of ['(prefers-color-scheme: light)', '(prefers-contrast: more)']) {
      const list = win.matchMedia(query);
      list.addEventListener?.('change', applyAppearance);
      mediaLists.push(list);
    }
  }

  // ---- Rendering
  const setStatus = (message: string, tone: 'ok' | 'error' | 'info' = 'info'): void => {
    status.textContent = message;
    status.dataset['tone'] = tone;
  };

  const autosize = (): void => {
    text.style.height = 'auto';
    text.style.height = `${text.scrollHeight}px`;
  };

  const renderBanners = (): void => {
    banners.replaceChildren(...bannersFor(queueStatus, hotkeyProblem).map((banner) => {
      const item = doc.createElement('p');
      item.className = 'banner';
      item.dataset['tone'] = banner.tone;
      item.dataset['banner'] = banner.id;
      item.textContent = banner.text;
      return item;
    }));
    banners.hidden = banners.childElementCount === 0;
  };

  const renderQueue = (): void => {
    const summary = queueSummary(queueStatus);
    queue.textContent = summary ?? '';
    queue.hidden = summary === null;
  };

  const renderOffer = (): void => {
    offer.hidden = clipboardOffer === null;
    useClipboard.textContent = clipboardOffer === null ? 'Use clipboard text' : `Use clipboard text (${clipboardOffer.length.toLocaleString('en-US')} characters)`;
  };

  const renderFiles = (): void => {
    files.hidden = attachments.length === 0;
    files.replaceChildren(...attachments.map((attachment) => {
      const item = doc.createElement('li');
      item.className = 'file';
      const name = doc.createElement('span');
      name.className = 'file-name';
      name.textContent = attachment.name;
      const size = doc.createElement('span');
      size.className = 'muted';
      size.textContent = formatBytes(attachment.size);
      const remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'link-button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove ${attachment.name}`);
      remove.addEventListener('click', () => {
        attachments = attachments.filter((a) => a.grantId !== attachment.grantId);
        void bridge.release(attachment.grantId);
        renderFiles();
        setStatus(`Removed ${attachment.name}.`);
        text.focus();
      });
      item.append(name, size, remove);
      return item;
    }));
  };

  const renderRecent = (): void => {
    const rows = recentRows(lastRecent);
    recentEmpty.hidden = rows.length > 0;
    recent.hidden = rows.length === 0;
    recent.replaceChildren(...rows.map((row) => {
      const item = doc.createElement('li');
      item.className = 'recent-row';
      item.dataset['state'] = row.state;
      const title = doc.createElement('span');
      title.className = 'recent-title';
      title.textContent = row.title;
      const badge = doc.createElement('span');
      badge.className = 'badge';
      badge.dataset['tone'] = row.tone;
      badge.textContent = row.stateLabel;
      item.append(title, badge);
      if (row.detail !== null) {
        const detail = doc.createElement('span');
        detail.className = 'recent-detail';
        detail.textContent = row.detail;
        item.append(detail);
      }
      if (row.canRetry) {
        const retry = doc.createElement('button');
        retry.type = 'button';
        retry.className = 'link-button';
        retry.textContent = retrying.has(row.key) ? 'Retrying…' : 'Retry';
        retry.disabled = retrying.has(row.key);
        retry.setAttribute('aria-label', `Retry upload of ${row.title}`);
        retry.addEventListener('click', () => { void retryCapture(row.key); });
        item.append(retry);
      }
      return item;
    }));
  };

  const refreshRecent = async (): Promise<void> => {
    const seq = ++refreshSeq;
    let result: QuickCaptureResult<readonly QuickCaptureRecent[]>;
    try { result = await bridge.recent(); } catch { return; }
    // A newer request, or a closed page, supersedes this answer.
    if (disposed || seq !== refreshSeq || !result.ok) return;
    lastRecent = result.result;
    renderRecent();
  };

  const scheduleRefresh = (): void => {
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { refreshTimer = null; void refreshRecent(); }, debounceMs);
  };

  async function retryCapture(key: string): Promise<void> {
    if (retrying.has(key)) return;
    retrying.add(key);
    renderRecent();
    try {
      const result = await bridge.retry(key);
      setStatus(result.ok ? (result.result.retried ? 'Retrying the upload.' : 'That capture is not waiting for a retry.') : result.error.message, result.ok ? 'info' : 'error');
    } catch { setStatus('The capture could not be retried.', 'error'); } finally {
      retrying.delete(key);
      await refreshRecent();
    }
  }

  // ---- Auto-hide after a clean save
  const cancelAutoHide = (): void => {
    if (hideTimer !== null) { clearTimeout(hideTimer); hideTimer = null; }
  };
  const keepOpen = (): void => cancelAutoHide();
  doc.addEventListener('keydown', keepOpen, true);
  doc.addEventListener('pointerdown', keepOpen, true);

  // ---- Actions
  const clearDraft = (): void => {
    text.value = '';
    remark.value = '';
    attachments = [];
    renderFiles();
    autosize();
  };

  async function submit(): Promise<void> {
    if (saving) return;
    cancelAutoHide();
    const built = buildDraft({ text: text.value, remark: remark.value, fileCount: attachments.length });
    if (!built.ok) {
      setStatus(built.message, 'error');
      text.focus();
      return;
    }
    saving = true;
    save.disabled = true;
    save.setAttribute('aria-busy', 'true');
    setStatus('Saving…');
    try {
      const result = await bridge.submit({ draft: built.draft, grants: attachments.map((a) => a.grantId) });
      if (!result.ok) {
        // A file grant that expired is gone for good; the note itself is kept so nothing typed is lost.
        if (result.error.code === 'stale-attachment') { attachments = []; renderFiles(); }
        setStatus(result.error.message, 'error');
        text.focus();
        return;
      }
      setStatus(ackSentence(result.result), 'ok');
      clearDraft();
      void refreshRecent();
      text.focus();
      // The window closes by itself only when there is nothing the owner needs to read (PD-188: Enter saves and closes).
      if (result.result.message === null && autoHideMs > 0) hideTimer = setTimeout(() => { hideTimer = null; void bridge.hide(); }, autoHideMs);
    } catch {
      setStatus('The capture could not be saved.', 'error');
    } finally {
      saving = false;
      save.disabled = false;
      save.removeAttribute('aria-busy');
    }
  }

  const addAttachments = async (promise: Promise<QuickCaptureResult<{ readonly attachments: readonly QuickCaptureAttachment[]; readonly skipped: number }>>): Promise<void> => {
    let result;
    try { result = await promise; } catch { setStatus('The files could not be attached.', 'error'); return; }
    if (!result.ok) { setStatus(result.error.message, 'error'); return; }
    const room = Math.max(0, FILES_MAX - attachments.length);
    const accepted = result.result.attachments.slice(0, room);
    for (const extra of result.result.attachments.slice(room)) void bridge.release(extra.grantId);
    attachments = [...attachments, ...accepted];
    renderFiles();
    const dropped = result.result.attachments.length - accepted.length;
    const parts: string[] = [];
    if (accepted.length > 0) parts.push(`Attached ${accepted.length} ${accepted.length === 1 ? 'file' : 'files'}.`);
    if (result.result.skipped > 0) parts.push(`${result.result.skipped} ${result.result.skipped === 1 ? 'item was' : 'items were'} not a file and skipped.`);
    if (dropped > 0) parts.push(`At most ${FILES_MAX} files per capture; ${dropped} not attached.`);
    if (parts.length > 0) setStatus(parts.join(' '), dropped > 0 || (accepted.length === 0 && result.result.skipped > 0) ? 'error' : 'info');
  };

  const onShown = (shown: QuickCaptureShown): void => {
    cancelAutoHide();
    if (refreshTimer !== null) { clearTimeout(refreshTimer); refreshTimer = null; }
    clearDraft();
    clipboardOffer = shown.clipboardText;
    queueStatus = shown.status;
    hotkeyProblem = shown.hotkeyProblem;
    appAppearance = shown.appearance ?? {};
    applyAppearance();
    renderOffer();
    renderBanners();
    renderQueue();
    setStatus('');
    text.focus();
    void refreshRecent();
  };

  // ---- Events
  const onTextKey = (multiline: boolean) => (event: KeyboardEvent): void => {
    const action = keyAction(event, multiline);
    if (action === 'submit') { event.preventDefault(); void submit(); }
  };
  text.addEventListener('keydown', onTextKey(true));
  remark.addEventListener('keydown', onTextKey(false));
  text.addEventListener('input', autosize);
  doc.addEventListener('keydown', (event) => {
    if (keyAction(event, false) === 'hide') { event.preventDefault(); void bridge.hide(); }
  });
  save.addEventListener('click', () => { void submit(); });
  pick.addEventListener('click', () => { void addAttachments(bridge.pickFiles()); });
  openInbox.addEventListener('click', () => { void bridge.openInbox(); });
  useClipboard.addEventListener('click', () => {
    if (clipboardOffer === null) return;
    text.value = applyClipboard(text.value, clipboardOffer);
    clipboardOffer = null;
    renderOffer();
    autosize();
    setStatus('Clipboard text added. Press Enter to save.');
    text.focus();
  });

  const hasPayload = (event: DragEvent): boolean => {
    const types = Array.from(event.dataTransfer?.types ?? []);
    return types.includes('Files') || types.includes('text/uri-list') || types.includes('text/plain');
  };
  doc.addEventListener('dragover', (event) => {
    if (!hasPayload(event)) return;
    event.preventDefault();
    doc.body.classList.add('dragging');
  });
  doc.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) doc.body.classList.remove('dragging');
  });
  doc.addEventListener('drop', (event) => {
    // The default would navigate the window to a dropped file; main also cancels navigation.
    event.preventDefault();
    doc.body.classList.remove('dragging');
    const dropped = Array.from(event.dataTransfer?.files ?? []);
    if (dropped.length > 0) { void addAttachments(bridge.attachDropped(dropped)); return; }
    const droppedText = event.dataTransfer?.getData('text/uri-list') || event.dataTransfer?.getData('text/plain') || '';
    if (droppedText.trim() !== '') {
      text.value = applyDroppedText(text.value, droppedText.split(/\r?\n/).find((line) => line.trim() !== '' && !line.startsWith('#')) ?? droppedText);
      autosize();
      text.focus();
    }
  });

  const offShown = bridge.onShown(onShown);
  const offStatus = bridge.onStatusChanged((next) => {
    queueStatus = next;
    renderBanners();
    renderQueue();
    scheduleRefresh();
  });

  renderOffer();
  renderBanners();
  renderQueue();
  renderFiles();
  renderRecent();
  autosize();
  text.focus();
  bridge.ready();
  // The first list does not wait for the first `shown`: a window summoned before the page was ready still has one.
  void refreshRecent();
  void bridge.status().then((result) => { if (!disposed && result.ok && queueStatus === null) { queueStatus = result.result; renderBanners(); renderQueue(); } }).catch(() => undefined);

  return {
    dispose: () => {
      disposed = true;
      cancelAutoHide();
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      offShown();
      offStatus();
      for (const list of mediaLists) list.removeEventListener?.('change', applyAppearance);
    },
  };
}
