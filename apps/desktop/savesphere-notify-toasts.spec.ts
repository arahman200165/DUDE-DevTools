const mock = vi.hoisted(() => ({
  shown: [] as Array<{ options: { title: string; body: string }; listeners: Map<string, () => void> }>,
  supported: true,
  power: new Map<string, Set<() => void>>(),
}));

vi.mock('electron', () => ({
  Notification: class {
    static isSupported(): boolean { return mock.supported; }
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

import type { AgentEvent, NotifyReportEvent } from '@dude-devtools/contracts';
import type { DeviceStoreHost } from './device-store/agent-host';
import { createSaveSphereToastHandler, installSaveSphereNotifyToasts } from './savesphere-notify-toasts';
import type { SaveSphereToastDeps } from './savesphere-notify-toasts';

const ID = '0198f8a0-0000-7000-8000-000000000001';
const SENTINEL = 'SENTINEL-Quarterly-Salary-9f3a';
const toast = { kind: 'reminder', count: 2, title: 'DUDE-DevTools', text: '2 reminders are due', deepLink: '/savesphere/reminders' };

function harness(supported = true) {
  const shown: Array<{ toast: { title: string; body: string }; hooks: Parameters<SaveSphereToastDeps['show']>[1] }> = [];
  const opened: string[] = [];
  const reports: NotifyReportEvent[] = [];
  const handle = createSaveSphereToastHandler({
    supported: () => supported,
    show: (t, hooks) => { shown.push({ toast: t, hooks }); },
    openLink: (path) => { opened.push(path); },
    report: (event) => { reports.push(event); },
  });
  return { handle, shown, opened, reports };
}

describe('SaveSphere reminder toasts in main (Milestone 1040, PD-260)', () => {
  it('raises a toast of exactly the fixed title and the count sentence, and nothing else', () => {
    const h = harness();
    expect(h.handle(toast)).toBe('raised');
    expect(h.shown).toHaveLength(1);
    expect(h.shown[0]!.toast).toEqual({ title: 'DUDE-DevTools', body: '2 reminders are due' });
  });

  it('PRIVACY: no field outside the closed shape can reach the toast, whatever the frame carries', () => {
    const h = harness();
    for (const hostile of [
      { ...toast, body: SENTINEL }, { ...toast, title: SENTINEL }, { ...toast, text: `${SENTINEL} is due` }, { ...toast, text: `2 reminders are due: ${SENTINEL}` },
      { ...toast, itemTitle: SENTINEL }, { ...toast, deepLink: `/savesphere/${SENTINEL}` }, { ...toast, deepLink: `/savesphere/reminders?title=${SENTINEL}` },
    ]) expect(h.handle(hostile)).toBe('invalid');
    expect(h.shown).toEqual([]);
    expect(JSON.stringify(h.shown)).not.toContain(SENTINEL);
    expect(h.reports).toEqual([]);
  });

  it('drops a link that is not a fixed SaveSphere path or one item by id', () => {
    const h = harness();
    for (const deepLink of ['https://evil.example/', '//evil.example/app', '/settings', '/savesphere/../settings', '/savesphere/reminders/', '/savesphere/not-an-id', 'javascript:alert(1)', '', '/app?x=1', 'dude-devtools://tool/base64']) {
      expect(h.handle({ ...toast, deepLink })).toBe('invalid');
    }
    expect(h.shown).toEqual([]);
  });

  it('accepts the five list paths and one item', () => {
    const h = harness();
    for (const deepLink of ['/app', '/savesphere/reminders', '/savesphere/agenda', '/savesphere/review', '/savesphere/resurfaced', `/savesphere/${ID}`]) expect(h.handle({ ...toast, deepLink })).toBe('raised');
  });

  it('a click opens exactly the validated path; the system answering reports shown or denied to the Agent', () => {
    const h = harness();
    h.handle({ ...toast, count: 1, text: '1 reminder is due', deepLink: `/savesphere/${ID}` });
    h.shown[0]!.hooks.onShown();
    h.shown[0]!.hooks.onClick();
    expect(h.opened).toEqual([`/savesphere/${ID}`]);
    expect(h.reports).toEqual(['shown']);
    h.shown[0]!.hooks.onFailed();
    expect(h.reports).toEqual(['shown', 'denied']);
  });

  it('when the system cannot show notifications nothing is raised, and the Agent is told (denied)', () => {
    const h = harness(false);
    expect(h.handle(toast)).toBe('denied');
    expect(h.shown).toEqual([]);
    expect(h.reports).toEqual(['denied']);
  });
});

describe('installSaveSphereNotifyToasts', () => {
  function install() {
    mock.shown.length = 0;
    mock.supported = true;
    mock.power.clear();
    let listener: ((frame: AgentEvent) => void) | undefined;
    const call = vi.fn(async () => ({ ok: true }));
    const host = { call, onEvent: (l: (frame: AgentEvent) => void) => { listener = l; return () => { listener = undefined; }; } } as unknown as DeviceStoreHost;
    const sent: unknown[][] = [];
    const window = {
      isDestroyed: () => false, isMinimized: () => true, restore: vi.fn(), show: vi.fn(), focus: vi.fn(),
      webContents: { isDestroyed: () => false, send: (...args: unknown[]) => { sent.push(args); } },
    };
    const off = installSaveSphereNotifyToasts(window as never, () => host);
    return { emit: (frame: unknown) => listener?.(frame as AgentEvent), call, window, sent, off, hasListener: () => listener !== undefined };
  }

  it('turns a toast frame into one OS notification, reports shown, and a click shows the window and sends the path only', () => {
    const t = install();
    t.emit({ type: 'event', event: 'savesphere.notify.toast', toast });
    expect(mock.shown).toHaveLength(1);
    expect(mock.shown[0]!.options).toEqual({ title: 'DUDE-DevTools', body: '2 reminders are due' });
    mock.shown[0]!.listeners.get('show')!();
    expect(t.call).toHaveBeenCalledWith('notify.report', { event: 'shown' });
    mock.shown[0]!.listeners.get('click')!();
    expect(t.window.restore).toHaveBeenCalled();
    expect(t.window.show).toHaveBeenCalled();
    expect(t.sent).toEqual([['dude:savesphere:notify:open', '/savesphere/reminders']]);
  });

  it('reports denied when Electron says it failed or when notifications are unsupported', () => {
    const t = install();
    t.emit({ type: 'event', event: 'savesphere.notify.toast', toast });
    mock.shown[0]!.listeners.get('failed')!();
    expect(t.call).toHaveBeenCalledWith('notify.report', { event: 'denied' });
    t.call.mockClear();
    mock.supported = false;
    t.emit({ type: 'event', event: 'savesphere.notify.toast', toast });
    expect(mock.shown).toHaveLength(1);
    expect(t.call).toHaveBeenCalledWith('notify.report', { event: 'denied' });
  });

  it('ignores other frames and an invalid toast frame', () => {
    const t = install();
    t.emit({ type: 'event', event: 'hub.viewChanged', topic: 'devices' });
    t.emit({ type: 'event', event: 'savesphere.notify.toast', toast: { ...toast, text: SENTINEL } });
    expect(mock.shown).toEqual([]);
    expect(t.call).not.toHaveBeenCalled();
  });

  it('tells the Agent when the machine resumes or unlocks, and lets go of everything on unsubscribe', () => {
    const t = install();
    for (const event of ['resume', 'unlock-screen']) [...(mock.power.get(event) ?? [])].forEach((fn) => fn());
    expect(t.call).toHaveBeenCalledTimes(2);
    expect(t.call).toHaveBeenCalledWith('notify.report', { event: 'resume' });
    t.off();
    expect(t.hasListener()).toBe(false);
    expect([...mock.power.values()].every((set) => set.size === 0)).toBe(true);
  });
});
