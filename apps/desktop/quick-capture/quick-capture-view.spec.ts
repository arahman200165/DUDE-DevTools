// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CaptureStatus } from '@dude-devtools/contracts';
import type { QuickCaptureApi, QuickCaptureRecent, QuickCaptureResult, QuickCaptureShown } from './quick-capture-contract';
import { mountQuickCapture } from './quick-capture-view';
import type { QuickMounted } from './quick-capture-view';

const STATUS = (over: Partial<CaptureStatus> = {}): CaptureStatus => ({ blockedBy: null, message: null, counts: { locallySaved: 0, pendingUpload: 0, savedToHub: 0, failed: 0 }, nextAttemptAt: null, draining: false, ...over });
const ok = <T,>(result: T): QuickCaptureResult<T> => ({ ok: true, result });
const recentEntry = (over: Partial<QuickCaptureRecent> = {}): QuickCaptureRecent => ({ key: 'capture-key-0001', state: 'pending-upload', errorCode: null, createdAt: '2026-12-08T10:00:00Z', title: null, textPreview: 'hello', url: null, fileCount: 0, ...over });

interface Fake { api: QuickCaptureApi; shown: ((s: QuickCaptureShown) => void)[]; changed: ((s: CaptureStatus) => void)[]; recentList: QuickCaptureRecent[]; calls: Record<string, unknown[][]> }
function fakeBridge(): Fake {
  const fake: Fake = { api: undefined as never, shown: [], changed: [], recentList: [], calls: {} };
  const track = <A extends unknown[], R>(name: string, impl: (...a: A) => R) => (...a: A): R => { (fake.calls[name] ??= []).push(a); return impl(...a); };
  fake.api = {
    ready: track('ready', () => undefined),
    submit: track('submit', async () => ok({ key: 'capture-key-0001', state: 'locally-saved' as const, ackMs: 3, fileCount: 0, message: null })),
    attachDropped: track('attachDropped', async (files: readonly unknown[]) => ok({ attachments: files.map((_, i) => ({ grantId: `grant-id-aaaaaaaa-${i}`, name: `dropped-${i}.txt`, size: 2048 })), skipped: 0 })),
    pickFiles: track('pickFiles', async () => ok({ attachments: [{ grantId: 'grant-id-picked-0001', name: 'picked.pdf', size: 1536 }], skipped: 0 })),
    release: track('release', async () => ok({ released: true })),
    hide: track('hide', async () => ok({ hidden: true as const })),
    status: track('status', async () => ok(STATUS())),
    recent: track('recent', async () => ok(fake.recentList)),
    retry: track('retry', async () => ok({ retried: true })),
    openInbox: track('openInbox', async () => ok({ opened: true })),
    onShown: (cb) => { fake.shown.push(cb); return () => undefined; },
    onStatusChanged: (cb) => { fake.changed.push(cb); return () => undefined; },
  };
  return fake;
}

const html = readFileSync(resolve(__dirname, 'quick-capture.html'), 'utf-8');
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const flush = async (ms = 0): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); };
const keydown = (target: HTMLElement, init: KeyboardEventInit): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};
const SHOWN = (over: Partial<QuickCaptureShown> = {}): QuickCaptureShown => ({ clipboardText: null, status: STATUS(), hotkeyProblem: false, ...over });

let fake: Fake;
let mounted: QuickMounted;
beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.innerHTML = html.replace(/<!doctype html>/i, '');
  fake = fakeBridge();
  mounted = mountQuickCapture(document, fake.api, { autoHideMs: 1500, refreshDebounceMs: 150 });
});
afterEach(() => { mounted.dispose(); vi.useRealTimers(); });

describe('quick-capture page markup', () => {
  it('labels every control, has one live status region and loads the theme tokens before its own CSS', () => {
    expect($('app').getAttribute('aria-label')).toBe('Quick capture');
    for (const id of ['text', 'remark']) expect(document.querySelector(`label[for="${id}"]`), id).not.toBeNull();
    expect($('status').getAttribute('role')).toBe('status');
    expect($('status').getAttribute('aria-live')).toBe('polite');
    expect(document.querySelectorAll('[aria-live]')).toHaveLength(1);
    expect($('files').getAttribute('aria-label')).toBe('Attached files');
    expect(html.indexOf('theme.generated.css')).toBeGreaterThan(-1);
    expect(html.indexOf('theme.generated.css')).toBeLessThan(html.indexOf('quick-capture.css'));
    // Tab order is the source order: note, clipboard chip, remark, attach, save, inbox.
    const order = ['text', 'use-clipboard', 'remark', 'pick', 'save', 'open-inbox'].map((id) => html.indexOf(`id="${id}"`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).not.toMatch(/tabindex="[1-9]/);
  });

  it('the stylesheet has no raw colour and takes its colours from the generated tokens', () => {
    const css = readFileSync(resolve(__dirname, 'quick-capture.css'), 'utf-8');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|(?<![-\w])(?:white|black|red|blue|green)(?![-\w])/i);
    expect(css).toMatch(/var\(--dude-accent\)/);
    expect(css).toMatch(/:focus-visible\s*{[^}]*var\(--dude-focus-width\)/);
  });
});

describe('focus, appearance and the first paint', () => {
  it('focuses the note box on load and tells main it is ready', () => {
    expect(document.activeElement).toBe($('text'));
    expect(fake.calls['ready']).toHaveLength(1);
  });

  it('sets the theme attributes the generated CSS selects on (dark, standard by default)', () => {
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-contrast')).toBe('standard');
  });

  it('is summoned: clears the last draft, focuses the box and lists recent captures', async () => {
    $<HTMLTextAreaElement>('text').value = 'old';
    $<HTMLInputElement>('remark').value = 'old remark';
    ($('pick') as HTMLButtonElement).click();
    await flush();
    fake.recentList = [recentEntry({ textPreview: 'first' }), recentEntry({ key: 'capture-key-0002', state: 'saved-to-hub', textPreview: 'second' })];
    ($('save') as HTMLButtonElement).blur();
    fake.shown.forEach((cb) => cb(SHOWN()));
    await flush();
    expect($<HTMLTextAreaElement>('text').value).toBe('');
    expect($<HTMLInputElement>('remark').value).toBe('');
    expect($('files').hidden).toBe(true);
    expect(document.activeElement).toBe($('text'));
    const rows = Array.from(document.querySelectorAll('#recent li')).map((li) => li.textContent);
    expect(rows).toEqual(['firstPending upload', 'secondSaved to Hub']);
    expect($('recent-empty').hidden).toBe(true);
  });
});

describe('save', () => {
  it('Enter saves a note, acknowledges locally at once, clears the form, keeps focus and refreshes the list', async () => {
    const text = $<HTMLTextAreaElement>('text');
    text.value = 'remember this';
    $<HTMLInputElement>('remark').value = ' because ';
    const event = keydown(text, { key: 'Enter' });
    expect(event.defaultPrevented).toBe(true);
    await flush();
    expect(fake.calls['submit']).toEqual([[{ draft: { text: 'remember this', remark: 'because' }, grants: [] }]]);
    expect($('status').textContent).toBe('Locally saved in 3 ms.');
    expect($('status').dataset['tone']).toBe('ok');
    expect(text.value).toBe('');
    expect(document.activeElement).toBe(text);
    expect(fake.calls['recent']!.length).toBeGreaterThanOrEqual(2);
  });

  it('a pasted link is sent as a bookmark', async () => {
    $<HTMLTextAreaElement>('text').value = ' https://example.com/page ';
    ($('save') as HTMLButtonElement).click();
    await flush();
    expect(fake.calls['submit']![0]).toEqual([{ draft: { url: 'https://example.com/page' }, grants: [] }]);
  });

  it('Shift+Enter is left to the browser (a newline) and Ctrl+Enter saves from the remark box too', async () => {
    const text = $<HTMLTextAreaElement>('text');
    text.value = 'line';
    expect(keydown(text, { key: 'Enter', shiftKey: true }).defaultPrevented).toBe(false);
    expect(fake.calls['submit']).toBeUndefined();
    keydown($('remark'), { key: 'Enter' });
    await flush();
    expect(fake.calls['submit']).toHaveLength(1);
  });

  it('refuses an empty capture without calling main and says so in the live region', async () => {
    keydown($('text'), { key: 'Enter' });
    await flush();
    expect(fake.calls['submit']).toBeUndefined();
    expect($('status').textContent).toMatch(/Nothing to save/);
    expect($('status').dataset['tone']).toBe('error');
  });

  it('ignores Enter during IME composition', async () => {
    $<HTMLTextAreaElement>('text').value = 'x';
    keydown($('text'), { key: 'Enter', isComposing: true });
    await flush();
    expect(fake.calls['submit']).toBeUndefined();
  });

  it('keeps what was typed and shows the message when main refuses, and drops expired attachments', async () => {
    fake.api.submit = async () => ({ ok: false, error: { code: 'stale-attachment', message: 'An attached file is no longer available. Attach it again.' } });
    ($('pick') as HTMLButtonElement).click();
    await flush();
    expect(document.querySelectorAll('#files li')).toHaveLength(1);
    $<HTMLTextAreaElement>('text').value = 'keep me';
    ($('save') as HTMLButtonElement).click();
    await flush();
    expect($<HTMLTextAreaElement>('text').value).toBe('keep me');
    expect($('status').textContent).toMatch(/no longer available/);
    expect($('files').hidden).toBe(true);
    expect(($('save') as HTMLButtonElement).disabled).toBe(false);
  });

  it('does not double-submit while a save is in flight', async () => {
    let resolveSubmit!: (r: QuickCaptureResult<never>) => void;
    fake.api.submit = (() => new Promise((resolve) => { resolveSubmit = resolve as never; })) as never;
    $<HTMLTextAreaElement>('text').value = 'once';
    keydown($('text'), { key: 'Enter' });
    keydown($('text'), { key: 'Enter' });
    expect(($('save') as HTMLButtonElement).disabled).toBe(true);
    resolveSubmit(ok({ key: 'k', state: 'locally-saved', ackMs: 1, fileCount: 0, message: null }) as never);
    await flush();
    expect(($('save') as HTMLButtonElement).disabled).toBe(false);
  });

  it('hides itself shortly after a clean save, unless the owner keeps typing, and stays open when there is something to read', async () => {
    $<HTMLTextAreaElement>('text').value = 'a';
    keydown($('text'), { key: 'Enter' });
    await flush(1400);
    expect(fake.calls['hide']).toBeUndefined();
    await flush(200);
    expect(fake.calls['hide']).toHaveLength(1);

    $<HTMLTextAreaElement>('text').value = 'b';
    keydown($('text'), { key: 'Enter' });
    await flush(100);
    keydown($('text'), { key: 'x' });
    await flush(3000);
    expect(fake.calls['hide']).toHaveLength(1);

    fake.api.submit = async () => ok({ key: 'k', state: 'locally-saved' as const, ackMs: 2, fileCount: 0, message: 'The Hub is not reachable.' });
    $<HTMLTextAreaElement>('text').value = 'c';
    keydown($('text'), { key: 'Enter' });
    await flush(5000);
    expect(fake.calls['hide']).toHaveLength(1);
    expect($('status').textContent).toBe('Locally saved in 2 ms. The Hub is not reachable.');
  });

  it('Esc hides the window', async () => {
    const event = keydown($('text'), { key: 'Escape' });
    expect(event.defaultPrevented).toBe(true);
    expect(fake.calls['hide']).toHaveLength(1);
  });
});

describe('clipboard chip', () => {
  it('is hidden until offered, shows only a length, and fills the box only when pressed', async () => {
    expect($('offer').hidden).toBe(true);
    fake.shown.forEach((cb) => cb(SHOWN({ clipboardText: 'secret-ish text' })));
    expect($('offer').hidden).toBe(false);
    expect($('use-clipboard').textContent).toBe('Use clipboard text (15 characters)');
    expect(document.body.textContent).not.toContain('secret-ish text');
    expect($<HTMLTextAreaElement>('text').value).toBe('');
    expect(fake.calls['submit']).toBeUndefined();
    ($('use-clipboard') as HTMLButtonElement).click();
    expect($<HTMLTextAreaElement>('text').value).toBe('secret-ish text');
    expect($('offer').hidden).toBe(true);
    expect(document.activeElement).toBe($('text'));
    expect(fake.calls['submit']).toBeUndefined();
  });
});

describe('files', () => {
  it('the picker adds an attachment with its name and size, Remove releases the grant, and save sends grant ids only', async () => {
    ($('pick') as HTMLButtonElement).click();
    await flush();
    const row = document.querySelector('#files li')!;
    expect(row.textContent).toContain('picked.pdf');
    expect(row.textContent).toContain('1.5 KB');
    expect(row.querySelector('button')!.getAttribute('aria-label')).toBe('Remove picked.pdf');
    expect($('status').textContent).toBe('Attached 1 file.');
    ($('save') as HTMLButtonElement).click();
    await flush();
    expect(fake.calls['submit']![0]).toEqual([{ draft: {}, grants: ['grant-id-picked-0001'] }]);

    ($('pick') as HTMLButtonElement).click();
    await flush();
    (document.querySelector('#files li button') as HTMLButtonElement).click();
    expect(fake.calls['release']).toEqual([['grant-id-picked-0001']]);
    expect($('files').hidden).toBe(true);
  });

  it('a drop of files goes through the preload, never a path from the page', async () => {
    const file = new File(['x'], 'a.txt');
    const drop = new Event('drop', { bubbles: true, cancelable: true }) as Event & { dataTransfer: unknown };
    drop.dataTransfer = { files: [file], types: ['Files'], getData: () => '' };
    document.dispatchEvent(drop);
    await flush();
    expect(drop.defaultPrevented).toBe(true);
    expect(fake.calls['attachDropped']![0]![0]).toEqual([file]);
    expect(document.querySelector('#files li')!.textContent).toContain('dropped-0.txt');
    expect(document.body.classList.contains('dragging')).toBe(false);
  });

  it('dropped text (a link dragged from a browser) lands in the box on its own line', () => {
    $<HTMLTextAreaElement>('text').value = 'see';
    const drop = new Event('drop', { bubbles: true, cancelable: true }) as Event & { dataTransfer: unknown };
    drop.dataTransfer = { files: [], types: ['text/uri-list'], getData: (type: string) => (type === 'text/uri-list' ? '# comment\r\nhttps://example.com/x\r\n' : '') };
    document.dispatchEvent(drop);
    expect($<HTMLTextAreaElement>('text').value).toBe('see\nhttps://example.com/x');
  });

  it('shows the drop outline while a drag is over the window and removes it when the drag leaves', () => {
    const over = new Event('dragover', { bubbles: true, cancelable: true }) as Event & { dataTransfer: unknown };
    over.dataTransfer = { types: ['Files'] };
    document.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(document.body.classList.contains('dragging')).toBe(true);
    document.dispatchEvent(new Event('dragleave', { bubbles: true }));
    expect(document.body.classList.contains('dragging')).toBe(false);
  });

  it('caps attachments at 20 and releases the extras', async () => {
    fake.api.attachDropped = async (files) => ok({ attachments: Array.from({ length: files.length }, (_, i) => ({ grantId: `grant-id-bulk-${String(i).padStart(4, '0')}`, name: `f${i}`, size: 1 })), skipped: 0 });
    const drop = new Event('drop', { bubbles: true, cancelable: true }) as Event & { dataTransfer: unknown };
    drop.dataTransfer = { files: Array.from({ length: 22 }, () => new File(['x'], 'x')), types: ['Files'], getData: () => '' };
    document.dispatchEvent(drop);
    await flush();
    expect(document.querySelectorAll('#files li')).toHaveLength(20);
    expect(fake.calls['release']).toHaveLength(2);
    expect($('status').textContent).toMatch(/At most 20 files/);
  });
});

describe('live queue state', () => {
  it('shows banners for a conflicting shortcut and for captures that wait', () => {
    fake.shown.forEach((cb) => cb(SHOWN({ hotkeyProblem: true, status: STATUS({ blockedBy: 'category-off' }) })));
    expect($('banners').hidden).toBe(false);
    expect(Array.from(document.querySelectorAll('#banners p')).map((p) => (p as HTMLElement).dataset['banner'])).toEqual(['hotkey', 'blocked']);
    fake.changed.forEach((cb) => cb(STATUS()));
    expect(Array.from(document.querySelectorAll('#banners p')).map((p) => (p as HTMLElement).dataset['banner'])).toEqual(['hotkey']);
  });

  it('applies the app appearance carried by a summon, over what the native theme says', () => {
    fake.shown.forEach((cb) => cb(SHOWN({ appearance: { 'data-accent': 'violet', 'data-density': 'ultra', 'data-contrast': 'high' } })));
    const root = document.documentElement;
    expect([root.getAttribute('data-accent'), root.getAttribute('data-density'), root.getAttribute('data-contrast')]).toEqual(['violet', 'ultra', 'high']);
    expect(root.getAttribute('data-theme')).toBe('dark');
  });

  it('a capture.changed push updates the queue line at once and refetches the list once after the burst settles', async () => {
    fake.shown.forEach((cb) => cb(SHOWN()));
    await flush();
    const before = fake.calls['recent']!.length;
    fake.recentList = [recentEntry({ state: 'saved-to-hub', textPreview: 'done' })];
    for (let i = 0; i < 4; i += 1) fake.changed.forEach((cb) => cb(STATUS({ counts: { locallySaved: 0, pendingUpload: 3 - i, savedToHub: i, failed: 0 } })));
    expect($('queue').hidden).toBe(true);
    await flush(160);
    expect(fake.calls['recent']!.length).toBe(before + 1);
    expect(document.querySelector('#recent li')!.textContent).toBe('doneSaved to Hub');
  });

  it('the queue line counts what is waiting and failed', () => {
    fake.changed.forEach((cb) => cb(STATUS({ counts: { locallySaved: 1, pendingUpload: 1, savedToHub: 5, failed: 2 } })));
    expect($('queue').hidden).toBe(false);
    expect($('queue').textContent).toBe('2 waiting to upload, 2 failed');
  });

  it('a failed capture shows its sentence and Retry; Retry calls main once and refreshes', async () => {
    fake.recentList = [recentEntry({ state: 'failed', errorCode: 'refused', textPreview: 'broken one' })];
    fake.shown.forEach((cb) => cb(SHOWN()));
    await flush();
    const item = document.querySelector('#recent li')!;
    expect(item.textContent).toContain('Failed');
    expect(item.textContent).toContain('The Hub refused this capture.');
    const retry = item.querySelector('button') as HTMLButtonElement;
    expect(retry.getAttribute('aria-label')).toBe('Retry upload of broken one');
    retry.click();
    retry.click();
    await flush();
    expect(fake.calls['retry']).toEqual([['capture-key-0001']]);
    expect($('status').textContent).toBe('Retrying the upload.');
  });

  it('Open inbox asks main to show the inbox', async () => {
    ($('open-inbox') as HTMLButtonElement).click();
    await flush();
    expect(fake.calls['openInbox']).toHaveLength(1);
  });

  it('an older list answer never overwrites a newer one', async () => {
    const resolvers: Array<(r: QuickCaptureResult<QuickCaptureRecent[]>) => void> = [];
    fake.api.recent = (() => new Promise((resolve) => { resolvers.push(resolve as never); })) as never;
    fake.shown.forEach((cb) => cb(SHOWN()));
    fake.shown.forEach((cb) => cb(SHOWN()));
    const [older, newer] = resolvers.slice(-2);
    newer!(ok([recentEntry({ textPreview: 'new' })]));
    await flush();
    older!(ok([recentEntry({ textPreview: 'old' })]));
    await flush();
    expect(document.querySelector('#recent li')!.textContent).toContain('new');
  });
});

describe('page builds DOM from text only', () => {
  it('a hostile preview is shown as text, never parsed', async () => {
    fake.recentList = [recentEntry({ textPreview: '<img src=x onerror=alert(1)>' })];
    fake.shown.forEach((cb) => cb(SHOWN()));
    await flush();
    expect(document.querySelector('#recent img')).toBeNull();
    expect(document.querySelector('#recent li')!.textContent).toContain('<img src=x');
  });
});
