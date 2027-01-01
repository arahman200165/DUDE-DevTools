import { ipcMain } from 'electron';
import type { BrowserWindow } from 'electron';
import { SAVESPHERE_AGENT_METHODS, SAVESPHERE_METHODS } from '@dude-devtools/contracts';
import type { SaveSphereAgentMethod, SaveSphereAgentMethodMap } from '@dude-devtools/contracts';
import type { DesktopHubResult } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { DeviceStoreError } from './agent-host';
import type { DeviceStoreHost } from './agent-host';
import { getDeviceStoreHost } from './store-client';

/**
 * The desktop SaveSphere replica for the renderer (32-SS2, Milestone 878, PD-169, PD-171): one `dude:savesphere:<method>` channel per `DesktopSaveSphereBridge`
 * method, generated from the single `SAVESPHERE_METHODS` table in `@dude-devtools/contracts` (channel, arity, strict parser), plus the pushes `dude:savesphere:statusChanged`
 * and `dude:savesphere:changed`. The Device Agent owns `savesphere-replica.db` and stores Yjs updates as opaque bytes; the renderer builds the document.
 *
 * Main is the trust boundary: every call is accepted only from this window's own `webContents`, takes exactly the arity the table says (zero, or one plain
 * object), is parsed by the same closed grammar the Agent applies again (exact keys, bounded strings and numbers, Hub-shaped ids, base64 updates of at most 256 KiB,
 * derived data bounded in count and size) and only then reaches the Agent. Nothing here accepts a path, a URL or a credential; a vault item cannot be named (the type
 * filters are `note | file`, and the replica refuses a vault type in the database itself). Failures become `{ ok: false, error: { code, message } }`, never a stack.
 * Content (titles, passages, update bytes) passes through verbatim for the renderer and is never logged.
 */

const FORBIDDEN = 'forbidden';

const fail = (code: string, message: string): DesktopHubResult<never> => ({ ok: false, error: { code, message } });

/** The default 10 s call timeout is too short for the methods that talk to the Hub or move files. */
const TIMEOUT_MS: Partial<Record<SaveSphereAgentMethod, number>> = {
  'savesphere.enable': 60_000,
  'savesphere.confirm': 60_000,
  'savesphere.disable': 30_000,
  'savesphere.wipe': 60_000,
  'savesphere.budget.set': 30_000,
  'savesphere.syncNow': 130_000,
  'savesphere.attachments.read': 10 * 60_000,
  'savesphere.doc.read': 30_000,
  'savesphere.attachments.add': 130_000,
  'savesphere.annotations.ensure': 60_000,
};

export function registerSaveSphereHandlers(window: BrowserWindow, host: () => DeviceStoreHost | null = getDeviceStoreHost): void {
  const own = (sender: unknown): boolean => sender === window.webContents;

  const define = <M extends SaveSphereAgentMethod>(method: M): void => {
    const definition = SAVESPHERE_METHODS[method];
    ipcMain.handle(definition.channel, async (event, ...args: unknown[]): Promise<DesktopHubResult<SaveSphereAgentMethodMap[M]['result']>> => {
      if (!own(event.sender)) return fail(FORBIDDEN, FORBIDDEN);
      if (args.length !== definition.arity) return fail('bad-request', 'Invalid request.');
      const parsed = (definition.parse as (value: unknown) => { ok: true; params: SaveSphereAgentMethodMap[M]['params'] } | { ok: false; message: string })(definition.arity === 0 ? {} : args[0]);
      if (!parsed.ok) return fail('bad-request', parsed.message);
      const h = host();
      if (!h) return fail('unavailable', 'The device agent is not running.');
      try {
        return { ok: true, result: await h.call(method, parsed.params, { timeoutMs: TIMEOUT_MS[method] }) };
      } catch (error) {
        if (error instanceof DeviceStoreError) return fail(error.code, error.message);
        return fail('internal', 'The SaveSphere request failed.');
      }
    });
  };
  for (const method of SAVESPHERE_AGENT_METHODS) define(method);

  // Pushes: the Agent reports every status change and every batch of changed rows (ids only).
  host()?.onEvent?.((frame) => {
    if (frame.event !== 'savesphere.status' && frame.event !== 'savesphere.changed') return;
    if (window.isDestroyed() || window.webContents.isDestroyed()) return;
    if (frame.event === 'savesphere.status') window.webContents.send('dude:savesphere:statusChanged', frame.status);
    else window.webContents.send('dude:savesphere:changed', frame.change);
  });
}
