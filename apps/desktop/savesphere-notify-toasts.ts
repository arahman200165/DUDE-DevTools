import { Notification, powerMonitor, type BrowserWindow } from 'electron';
import { parseToastRequest } from '@dude-devtools/contracts';
import type { NotifyReportEvent, SaveSphereToastRequest } from '@dude-devtools/contracts';
import { isNotifyDeepLink } from '@dude-devtools/savesphere';
import type { DeviceStoreHost } from './device-store/agent-host';

/**
 * OS toasts for SaveSphere reminders (32-SS5, Milestone 1040, PD-260, PD-264). The resident Device Agent computes what is due from the replica and decides (preferences, quiet hours, the pause); it pushes a
 * `savesphere.notify.toast` frame, which main alone raises through the same Electron `Notification` path the Hub toasts use (`hub-notification-toasts.ts`, PD-110), so it works while the window is hidden in the tray.
 *
 * **Content-free, and checked again here.** The frame is re-parsed with the strict `parseToastRequest` (the fixed title, one of the closed count sentences, a path-only link) and the link is checked with the portable
 * `isNotifyDeepLink` (one of the five fixed paths or `/savesphere/<uuid>`). Anything else is dropped before it reaches the operating system. The toast shows the title and that sentence and nothing else; no frame
 * field, replica row or preference ever becomes toast text. A click shows the window and sends the renderer the ALREADY VALIDATED path on `dude:savesphere:notify:open`; the renderer validates it once more before it
 * navigates, and the destination (a list, or one item) is read from the replica after whatever the app itself requires, so the link carries no content.
 *
 * Main tells the Agent what happened (`notify.report`): `shown`, or `denied` when the operating system cannot show it (`Notification.isSupported()` false, or Electron's `failed` event). Windows Focus Assist and Do Not
 * Disturb usually accept the toast and move it quietly to the Action Center, which Electron cannot tell apart from showing it, so they are not counted as denied. The Agent also hears `resume` when the machine wakes.
 */

export interface SaveSphereToastDeps {
  supported(): boolean;
  /** Shows the toast. `onShown` and `onFailed` report the system's answer; `onClick` runs when the owner clicks it. */
  show(toast: { title: string; body: string }, hooks: { onShown(): void; onFailed(): void; onClick(): void }): void;
  /** Brings the window forward and sends it the validated path. */
  openLink(path: string): void;
  report(event: NotifyReportEvent): void;
}

export type SaveSphereToastOutcome = 'raised' | 'denied' | 'invalid';

/** The handler for one pushed `savesphere.notify.toast` payload. Pure apart from its injected dependencies. */
export function createSaveSphereToastHandler(deps: SaveSphereToastDeps): (payload: unknown) => SaveSphereToastOutcome {
  return (payload) => {
    const toast: SaveSphereToastRequest | null = parseToastRequest(payload);
    if (toast === null || !isNotifyDeepLink(toast.deepLink)) return 'invalid';
    if (!deps.supported()) {
      deps.report('denied');
      return 'denied';
    }
    const link = toast.deepLink;
    deps.show({ title: toast.title, body: toast.text }, {
      onShown: () => deps.report('shown'),
      onFailed: () => deps.report('denied'),
      onClick: () => deps.openLink(link),
    });
    return 'raised';
  };
}

/** Subscribes to the Agent's push frames and to power resume. Returns the unsubscribe function. */
export function installSaveSphereNotifyToasts(window: BrowserWindow, host: () => DeviceStoreHost | null): () => void {
  // Electron drops a notification (and its handlers) when it is garbage collected, so hold each one until it is clicked, closed or failed.
  const live = new Set<Notification>();
  const tell = (event: NotifyReportEvent): void => { void host()?.call('notify.report', { event }).catch(() => undefined); };
  const handle = createSaveSphereToastHandler({
    supported: () => Notification.isSupported(),
    show: (toast, hooks) => {
      const notification = new Notification({ title: toast.title, body: toast.body });
      live.add(notification);
      const release = (): void => { live.delete(notification); };
      notification.on('show', hooks.onShown);
      notification.on('click', () => { release(); hooks.onClick(); });
      notification.on('close', release);
      notification.on('failed', () => { release(); hooks.onFailed(); });
      notification.show();
    },
    openLink: (path) => {
      if (window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      if (!window.webContents.isDestroyed()) window.webContents.send('dude:savesphere:notify:open', path);
    },
    report: tell,
  });
  const off = host()?.onEvent?.((frame) => {
    if (frame.event === 'savesphere.notify.toast') handle(frame.toast);
  }) ?? (() => undefined);
  const onResume = (): void => tell('resume');
  powerMonitor.on('resume', onResume);
  powerMonitor.on('unlock-screen', onResume);
  return () => {
    off();
    powerMonitor.removeListener('resume', onResume);
    powerMonitor.removeListener('unlock-screen', onResume);
  };
}
