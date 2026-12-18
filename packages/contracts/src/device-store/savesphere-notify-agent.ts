/**
 * Desktop toasts for SaveSphere reminders, Device Agent side (32-SS5, Milestone 1040, PD-260, PD-264). The resident Agent computes what is due from the replica and decides (the owner's preferences, quiet hours,
 * the pause) whether a toast may be shown; **Electron main raises it** (the Agent has no window and no OS notification API). Everything that crosses the pipe is CONTENT-FREE: a toast request is the fixed title, one
 * of the closed sentences with a count, and a deep-link path built from constants (or a validated id). No item title, text, property or id of anything but a single linked item is ever in a frame.
 *
 * - **Push frame** `savesphere.notify.toast` (Agent to every connected desktop; main only): `SaveSphereToastRequest`, parsed by `parseToastRequest`.
 * - **`notify.report`** (main to Agent; main only, never forwarded from the renderer): what main did with a toast (`shown`, or `denied` when the operating system could not show it: notifications unsupported,
 *   disabled or blocked by Focus Assist) and `resume` (the machine woke from sleep, so the Agent recomputes at once).
 * - **`savesphere.notify.status`** (the renderer reads it through the generated `dude:savesphere:notify:status` channel): whether desktop toasts work, how many were refused, when one last went out.
 *
 * This module must not import the savesphere package (the contracts sit below it): the sentence and path grammars are repeated as closed patterns, and desktop main additionally checks the link with
 * `isNotifyDeepLink` from `@dude-devtools/savesphere` before it navigates anywhere.
 */

export const NOTIFY_TOAST_TITLE = 'DUDE-DevTools';
export const NOTIFY_TOAST_KINDS = ['reminder', 'task', 'cards', 'review', 'mixed'] as const;
export type SaveSphereToastKind = (typeof NOTIFY_TOAST_KINDS)[number];

/** The closed sentences `notifyTextFor` and `notifyMixedText` produce: a whole number in a fixed phrase. */
export const NOTIFY_TOAST_TEXT_RE = /^\d{1,5} (reminders? (is|are) due|tasks? (is|are) due today|cards? (is|are) due|items? to review|things need your attention)$/;
/** A path only: the Home panels, one of the four lists, or one item by UUID. */
/** The fixed segments are case-sensitive (as `isNotifyDeepLink` is); only the hex of the item id may be either case. */
export const NOTIFY_TOAST_LINK_RE = /^\/(app|savesphere\/(reminders|agenda|review|resurfaced|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}))$/;
export const NOTIFY_TOAST_COUNT_MAX = 39_996;

export interface SaveSphereToastRequest {
  kind: SaveSphereToastKind;
  /** The total across the kinds. */
  count: number;
  title: typeof NOTIFY_TOAST_TITLE;
  text: string;
  deepLink: string;
}

/** What `savesphere.notify.status` answers. `supported` is main's last word on the operating system (true until main says otherwise); `deniedCount` counts toasts the system refused since the Agent started. */
export interface SaveSphereNotifyStatus {
  desktopToast: { supported: boolean; deniedCount: number; lastFiredAt?: string };
}

export type NotifyReportEvent = 'shown' | 'denied' | 'resume';
export interface NotifyAgentMethodMap {
  'notify.report': { params: { event: NotifyReportEvent }; result: { ok: true } };
}
export type NotifyAgentMethod = keyof NotifyAgentMethodMap;

export type NotifyParsed<P> = { readonly ok: true; readonly params: P } | { readonly ok: false; readonly message: string };

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/** The strict shape of one toast request, or null: exactly these five keys, the fixed title, a closed sentence, a path-only link. Never throws. */
export function parseToastRequest(value: unknown): SaveSphereToastRequest | null {
  // A getter or a Proxy that throws is not a toast (a wire frame is plain JSON and has neither; the promise is that this never throws).
  try { return parseToastRequestUnchecked(value); } catch { return null; }
}

function parseToastRequestUnchecked(value: unknown): SaveSphereToastRequest | null {
  if (!isPlain(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 5 || !['kind', 'count', 'title', 'text', 'deepLink'].every((k) => keys.includes(k))) return null;
  const { kind, count, title, text, deepLink } = value;
  if (typeof kind !== 'string' || !(NOTIFY_TOAST_KINDS as readonly string[]).includes(kind)) return null;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > NOTIFY_TOAST_COUNT_MAX) return null;
  if (title !== NOTIFY_TOAST_TITLE) return null;
  if (typeof text !== 'string' || text.length > 80 || !NOTIFY_TOAST_TEXT_RE.test(text)) return null;
  if (typeof deepLink !== 'string' || deepLink.length > 82 || !NOTIFY_TOAST_LINK_RE.test(deepLink)) return null;
  return { kind: kind as SaveSphereToastKind, count, title: NOTIFY_TOAST_TITLE, text, deepLink };
}

export const NOTIFY_METHODS = {
  'notify.report': {
    parse: (v: unknown): NotifyParsed<{ event: NotifyReportEvent }> => {
      if (!isPlain(v) || Object.keys(v).length !== 1 || !('event' in v)) return { ok: false, message: 'Expected { event }.' };
      return v['event'] === 'shown' || v['event'] === 'denied' || v['event'] === 'resume' ? { ok: true, params: { event: v['event'] } } : { ok: false, message: 'event must be shown, denied or resume.' };
    },
  },
} as const satisfies { readonly [M in NotifyAgentMethod]: { readonly parse: (value: unknown) => NotifyParsed<NotifyAgentMethodMap[M]['params']> } };

export const NOTIFY_AGENT_METHODS = Object.keys(NOTIFY_METHODS) as NotifyAgentMethod[];
export const isNotifyAgentMethod = (value: unknown): value is NotifyAgentMethod => typeof value === 'string' && (NOTIFY_AGENT_METHODS as readonly string[]).includes(value);
