const mock = vi.hoisted(() => ({
  shown: [] as Array<{ options: { title: string; body: string }; listeners: Map<string, () => void> }>,
  power: new Map<string, Set<() => void>>(),
}));
vi.mock('electron', () => ({
  Notification: class {
    static isSupported(): boolean { return true; }
    readonly listeners = new Map<string, () => void>();
    constructor(readonly options: { title: string; body: string }) {}
    on(event: string, listener: () => void): this { this.listeners.set(event, listener); return this; }
    show(): void { mock.shown.push(this); }
  },
  powerMonitor: {
    on: (event: string, listener: () => void) => { (mock.power.get(event) ?? mock.power.set(event, new Set()).get(event)!).add(listener); },
    removeListener: (event: string, listener: () => void) => { mock.power.get(event)?.delete(listener); },
  },
}));

import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { NOTIFY_TOAST_LINK_RE, SAVESPHERE_METHODS, parseToastRequest } from '@dude-devtools/contracts';
import type { AgentEvent, NotifyReportEvent } from '@dude-devtools/contracts';
import { isNotifyDeepLink } from '@dude-devtools/savesphere';
import type { DeviceStoreHost } from './device-store/agent-host';
import { createSaveSphereToastHandler, installSaveSphereNotifyToasts } from './savesphere-notify-toasts';

/**
 * Milestone 1045 gate (32-SS5, PD-260, PD-264): the desktop toast path under hostile frames. Milestone 1040's spec proves the happy path and a dozen hostile ones; this one runs a GENERATED corpus (every field
 * mutated, prototype-pollution keys, uuid look-alikes, counts that are negative, huge or not integers, links that are not in the `isNotifyDeepLink` set) through the contract parser, the main handler and the installed
 * subscription, and pins that a click opens only a link both validators accept and that nothing the renderer can call reaches the toast or `notify.report`.
 */
const ID = '0198f8a0-0000-7000-8000-000000000001';
const SENTINEL = 'SENTINEL-Quarterly-Salary-9f3a';
const good = { kind: 'reminder', count: 2, title: 'DUDE-DevTools', text: '2 reminders are due', deepLink: '/savesphere/reminders' };

const label = (v: unknown): string => { try { return typeof v === 'object' ? JSON.stringify(v) ?? 'object' : typeof v === 'symbol' || typeof v === 'function' ? typeof v : `${typeof v} ${String(v)}`; } catch { return typeof v; } };
const nullProto = (o: Record<string, unknown>): unknown => Object.assign(Object.create(null), o);

const BAD_COUNTS = [-1, 0, -0, 0.5, 1.5, NaN, Infinity, -Infinity, 39_997, 2 ** 31, 2 ** 53, Number.MAX_VALUE, '2', '', null, true, [2], { valueOf: () => 2 }, 1n, [], {}];
const BAD_TEXTS = [
  '', SENTINEL, `${SENTINEL} is due`, '2 reminders are due: x', '2 reminders are due\n', '\n2 reminders are due', ' 2 reminders are due', '2 reminders are due ', '２ reminders are due', '123456 reminders are due', '-2 reminders are due',
  '2.5 reminders are due', '2 Reminders are due', '2 reminders are due<script>', '2 reminders are due'.repeat(10), '2  reminders are due', '2 reminders are due\u200b', 'javascript:alert(1)', '<b>2 reminders are due</b>', null, 2, ['2 reminders are due'], { toString: () => '2 reminders are due' },
];
const BAD_TITLES = ['', SENTINEL, 'DUDE-DevTools ', ' DUDE-DevTools', 'dude-devtools', 'DUDE-DevTools\n', 'DUDE-DevTools: Quarterly salary', null, 5, ['DUDE-DevTools']];
const BAD_KINDS = ['', 'Reminder', 'reminder ', 'vault', 'secure-note', '__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', null, 1, ['reminder'], {}];
const BAD_LINKS = [
  '', '/', '/app/', '/App', '/app?x=1', '/app#x', '/app\n', ' /app', '/savesphere', '/savesphere/', '/savesphere/reminders/', '/savesphere/Reminders', '/savesphere/reminders?title=x', '/savesphere/reminders#x', '/savesphere/vault', '/savesphere/inbox',
  '/savesphere/../app', '/savesphere/./reminders', '/savesphere/%2e%2e/app', '/savesphere/reminders/../../settings', '/savesphere/..%2fapp', '..\\app', '\\savesphere\\reminders', '//evil.example/app', '///app', 'app', 'savesphere/reminders',
  'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'file:///C:/Windows/win.ini', 'http://evil.example/app', 'https://evil.example/', 'dude-devtools://tool/base64', 'dude-devtools-app://app/app', 'blob:x', 'about:blank', 'C:\\Windows\\win.ini',
  `/savesphere/${ID}/`, `/savesphere/${ID}/x`, `/savesphere/${ID}?x=1`, `/savesphere/${ID}\n`, `/savesphere/${ID} `, `/savesphere/${ID}%00`, `/savesphere/${ID}\0`, `/savesphere/${ID}\u200b`, `/savesphere/ ${ID}`, `/savesphere//${ID}`, `/savesphere/${ID}${ID}`,
  `/savesphere/${ID.slice(0, -1)}`, `/savesphere/${ID}0`, `/savesphere/${ID.replaceAll('-', '')}`, `/savesphere/{${ID}}`, `/savesphere/urn:uuid:${ID}`, `/savesphere/${ID.replace('0198', '０１９８')}`, `/savesphere/${ID.replace('-7000-', '-zzzz-')}`,
  `/savesphere/${'a'.repeat(40_000)}`, '/savesphere/__proto__', '/savesphere/constructor', '/savesphere/undefined', '/savesphere/null', '/savesphere/[object Object]', '/savesphere/Symbol(x)', SENTINEL, `/savesphere/${SENTINEL}`,
  null, undefined, 5, ['/app'], { toString: () => '/app' }, Symbol('x'),
];
const UUID_LOOKALIKES = BAD_LINKS.filter((l) => typeof l === 'string' && l.includes(ID.slice(0, 8)));

function corpus(): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  for (const v of BAD_COUNTS) out.push([`count ${label(v)}`, { ...good, count: v }]);
  for (const v of BAD_TEXTS) out.push([`text ${label(v).slice(0, 30)}`, { ...good, text: v }]);
  for (const v of BAD_TITLES) out.push([`title ${label(v)}`, { ...good, title: v }]);
  for (const v of BAD_KINDS) out.push([`kind ${label(v)}`, { ...good, kind: v }]);
  for (const v of BAD_LINKS) out.push([`link ${label(v).slice(0, 30)}`, { ...good, deepLink: v }]);
  for (const key of ['body', 'itemTitle', 'title2', 'url', 'icon', 'actions', 'data', 'toJSON', 'toString', 'valueOf', 'then', '__proto__', 'constructor', 'prototype', '']) {
    out.push([`extra key ${key}`, JSON.parse(`{${Object.entries(good).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(',')},${JSON.stringify(key)}:"${SENTINEL}"}`)]);
    out.push([`null-prototype extra key ${key}`, nullProto({ ...good, [key]: SENTINEL })]);
  }
  for (const key of Object.keys(good)) {
    const without: Record<string, unknown> = { ...good }; delete without[key];
    out.push([`missing ${key}`, without]);
    // Five keys again, but one of them is a pollution name instead of the real one.
    for (const proto of ['__proto__', 'constructor', 'prototype']) out.push([`${key} replaced by ${proto}`, JSON.parse(`{${Object.entries(without).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(',')},"${proto}":"${SENTINEL}"}`)]);
  }
  for (const v of [null, undefined, 0, NaN, '', SENTINEL, JSON.stringify(good), true, [], [good], [[good]], new Map(Object.entries(good)), new Set([good]), new Date(), Buffer.from(JSON.stringify(good)), new (class T { kind = 'reminder'; count = 2; title = 'DUDE-DevTools'; text = '2 reminders are due'; deepLink = '/app'; })(), () => good, Symbol('x'), 1n]) out.push([`non-plain ${label(v).slice(0, 30)}`, v]);
  out.push(['throwing getter', { ...good, get text(): string { throw new Error(SENTINEL); } }], ['proxy that throws', new Proxy({}, { ownKeys: () => { throw new Error(SENTINEL); }, getPrototypeOf: () => { throw new Error(SENTINEL); } })]);
  return out;
}

function harness() {
  const shown: Array<{ toast: { title: string; body: string }; hooks: { onShown(): void; onFailed(): void; onClick(): void } }> = [];
  const opened: string[] = [];
  const reports: NotifyReportEvent[] = [];
  const handle = createSaveSphereToastHandler({ supported: () => true, show: (toast, hooks) => { shown.push({ toast, hooks }); }, openLink: (p) => { opened.push(p); }, report: (e) => { reports.push(e); } });
  return { handle, shown, opened, reports };
}

describe('a generated hostile corpus never becomes a toast', () => {
  it('is large, and every case is refused by the contract parser (never a throw) and by the main handler: nothing shown, nothing opened, nothing reported', () => {
    const cases = corpus();
    expect(cases.length).toBeGreaterThan(200);
    const h = harness();
    for (const [name, payload] of cases) {
      expect(() => parseToastRequest(payload), name).not.toThrow();
      const parsed = parseToastRequest(payload);
      // Uppercase and padded uuids are the only look-alikes the contract may accept; the case below pins which.
      if (parsed !== null) throw new Error(`the contract parser accepted ${name}: ${JSON.stringify(payload)}`);
      expect(h.handle(payload), name).toBe('invalid');
    }
    expect(h.shown).toEqual([]);
    expect(h.opened).toEqual([]);
    expect(h.reports).toEqual([]);
  });

  it('the link grammar of the contract and the portable isNotifyDeepLink agree on the whole corpus: a link is raised only when BOTH accept it, and a raised link is a plain path', () => {
    const links = [...BAD_LINKS, '/app', '/savesphere/reminders', '/savesphere/agenda', '/savesphere/review', '/savesphere/resurfaced', `/savesphere/${ID}`, `/savesphere/${ID.toUpperCase()}`, `/savesphere/${ID.toUpperCase().replace('0198F8A0', '0198f8A0')}`];
    const h = harness();
    for (const deepLink of links) {
      const outcome = h.handle({ ...good, deepLink });
      const both = typeof deepLink === 'string' && NOTIFY_TOAST_LINK_RE.test(deepLink) && isNotifyDeepLink(deepLink);
      expect(outcome === 'raised', `link ${label(deepLink).slice(0, 40)}`).toBe(both);
    }
    expect(h.shown.length).toBeGreaterThanOrEqual(7);
    for (const { hooks } of h.shown) hooks.onClick();
    expect(h.opened.length).toBe(h.shown.length);
    for (const path of h.opened) {
      expect(path).toMatch(/^\/(app|savesphere\/[A-Za-z0-9-]+)$/);
      expect(path).not.toMatch(/\.\.|[?#:\\%\s\0]|\/\/|javascript/i);
      expect(isNotifyDeepLink(path)).toBe(true);
    }
    // Every uuid look-alike in the corpus was refused (the genuine id, upper-cased, is the one accepted form).
    expect(UUID_LOOKALIKES.length).toBeGreaterThan(10);
    for (const link of UUID_LOOKALIKES) expect(h.opened).not.toContain(link);
  });

  it('a count and a text that the sweeper can never pair is still content-free: every accepted sentence is a closed phrase with at most five digits', () => {
    const h = harness();
    for (const text of ['0 reminders are due', '99999 tasks are due today', '12345 cards are due', '1 item to review', '3 things need your attention']) {
      expect(h.handle({ ...good, text })).toBe('raised');
    }
    for (const { toast } of h.shown) expect(toast.body).toMatch(/^\d{1,5} (reminders? (is|are) due|tasks? (is|are) due today|cards? (is|are) due|items? to review|things need your attention)$/);
    expect(h.shown.map((s) => s.toast.title)).toEqual(Array(5).fill('DUDE-DevTools'));
  });

  it('a click opens the link validated when the frame arrived, even when the frame object is changed afterwards, and a toast that was never raised has no click', () => {
    const h = harness();
    const frame = { ...good, deepLink: `/savesphere/${ID}`, text: '1 reminder is due', count: 1 };
    expect(h.handle(frame)).toBe('raised');
    frame.deepLink = 'https://evil.example/';
    frame.text = SENTINEL;
    h.shown[0]!.hooks.onClick();
    h.shown[0]!.hooks.onClick();
    expect(h.opened).toEqual([`/savesphere/${ID}`, `/savesphere/${ID}`]);
    expect(h.shown[0]!.toast).toEqual({ title: 'DUDE-DevTools', body: '1 reminder is due' });
    expect(h.handle({ ...frame })).toBe('invalid');
    expect(h.shown).toHaveLength(1);
  });
});

describe('the installed subscription under hostile frames', () => {
  function install() {
    mock.shown.length = 0;
    mock.power.clear();
    let listener: ((frame: AgentEvent) => void) | undefined;
    const call = vi.fn(async () => ({ ok: true }));
    const host = { call, onEvent: (l: (frame: AgentEvent) => void) => { listener = l; return () => { listener = undefined; }; } } as unknown as DeviceStoreHost;
    const sent: unknown[][] = [];
    const window = { isDestroyed: () => false, isMinimized: () => false, restore: vi.fn(), show: vi.fn(), focus: vi.fn(), webContents: { isDestroyed: () => false, send: (...args: unknown[]) => { sent.push(args); } } };
    installSaveSphereNotifyToasts(window as never, () => host);
    return { emit: (frame: unknown) => listener?.(frame as AgentEvent), call, sent, window };
  }

  it('drops every corpus case delivered as a toast frame (the parser upstream is not trusted): no OS notification, no renderer message, no report to the Agent', () => {
    const t = install();
    for (const [name, toast] of corpus()) {
      expect(() => t.emit({ type: 'event', event: 'savesphere.notify.toast', toast }), name).not.toThrow();
    }
    expect(mock.shown).toEqual([]);
    expect(t.sent).toEqual([]);
    expect(t.call).not.toHaveBeenCalled();
    expect(t.window.show).not.toHaveBeenCalled();
  });

  it('a toast under another event name, a missing toast and a toast carried by a different frame type are ignored', () => {
    const t = install();
    for (const frame of [{ type: 'event', event: 'hub.status', toast: good }, { type: 'event', event: 'savesphere.changed', toast: good }, { type: 'event', event: 'savesphere.notify.toast' }, { type: 'event', event: 'savesphere.notify.toast', toasts: [good] }, { type: 'event', event: 'Savesphere.Notify.Toast', toast: good }]) t.emit(frame);
    // (A frame with the right event name and a valid toast is the only one that raises.)
    expect(mock.shown).toEqual([]);
    t.emit({ type: 'event', event: 'savesphere.notify.toast', toast: good });
    expect(mock.shown).toHaveLength(1);
    mock.shown[0]!.listeners.get('click')!();
    expect(t.sent).toEqual([['dude:savesphere:notify:open', '/savesphere/reminders']]);
  });

  it('a click sends exactly one message, on the one channel, with the validated path; a destroyed renderer receives nothing', () => {
    const t = install();
    t.emit({ type: 'event', event: 'savesphere.notify.toast', toast: { ...good, count: 1, text: '1 reminder is due', deepLink: `/savesphere/${ID}` } });
    mock.shown[0]!.listeners.get('click')!();
    expect(t.sent).toEqual([['dude:savesphere:notify:open', `/savesphere/${ID}`]]);
    const dead = install();
    (dead.window.webContents as { isDestroyed: () => boolean }).isDestroyed = () => true;
    dead.emit({ type: 'event', event: 'savesphere.notify.toast', toast: good });
    mock.shown[0]!.listeners.get('click')!();
    expect(dead.sent).toEqual([]);
  });
});

describe('what the renderer can and cannot reach', () => {
  const here = __dirname;
  const sources = readdirSync(here, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.spec\.ts$/.test(f) && !f.includes('node_modules')).map((f) => f.replaceAll('\\', '/'));
  const withText = (needle: RegExp): string[] => sources.filter((f) => needle.test(readFileSync(resolve(here, f), 'utf8'))).sort();

  it('only the toast module sends the open message or reports to the Agent; the renderer bridge only listens, and no generated renderer channel can report or raise a toast', () => {
    expect(withText(/dude:savesphere:notify:open/)).toEqual(['savesphere-notify-toasts.ts']);
    expect(withText(/notify:open/)).toEqual(['device-store/savesphere-renderer-bridge.ts', 'savesphere-notify-toasts.ts']);
    expect(withText(/'notify\.report'/)).toEqual(['savesphere-notify-toasts.ts']);
    expect(withText(/savesphere\.notify\.toast/)).toEqual(['savesphere-notify-toasts.ts']);
    const bridge = readFileSync(resolve(here, 'device-store/savesphere-renderer-bridge.ts'), 'utf8');
    expect(bridge).not.toMatch(/notify:open`,\s*(link|path)|ipcRenderer\.(send|invoke)\([^)]*notify:open/);
    for (const [method, definition] of Object.entries(SAVESPHERE_METHODS)) {
      expect(method, 'a renderer channel that could report or show a toast').not.toMatch(/notify\.(report|toast)/);
      expect((definition as { channel: string }).channel).not.toMatch(/notify:(report|toast|open)$/);
    }
  });

  it('the toast module never navigates, opens a URL, runs a script or reads anything but the five parsed fields', () => {
    const source = readFileSync(resolve(here, 'savesphere-notify-toasts.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(source).not.toMatch(/openExternal|loadURL|loadFile|executeJavaScript|navigate|require\(|child_process|eval\(|new Function|shell\./);
    expect(source).toMatch(/isNotifyDeepLink\(toast\.deepLink\)/);
    expect(source).toMatch(/title: toast\.title, body: toast\.text/);
  });
});
