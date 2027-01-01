import { ipcMain } from 'electron';
import type { BrowserWindow } from 'electron';
import { OWNER_BRIDGE_OPS, OWNER_CALL_TIMEOUT_MS, OWNER_FAILURE_MESSAGES, OWNER_PASSWORD_MAX, ownerFailureOfRpcCode, ownerResultProblem, parseOwnerCall, OWNER_DECK_EXPORT_TIMEOUT_MS, isDeckExportRequest } from '@dude-devtools/contracts';
import type { OwnerFailureCode } from '@dude-devtools/contracts';
import type { DesktopHubResult } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { DeviceStoreError } from './agent-host';
import type { DeviceStoreHost } from './agent-host';
import { getDeviceStoreHost } from './store-client';
import { saveDeckFile } from '../savesphere-deck-save';

/**
 * The desktop owner bridge for the renderer (32-SS6, Milestone 1081, PD-279): `dude:owner:call` (an op of the closed table `OWNER_BRIDGE_OPS` and its parameters) and `dude:owner:stepUp` (the password).
 * Main is the trust boundary: this window's own `webContents` only, exact arity, the op's closed schema and size limit on the way in, the op's result schema and size limit on the way out. The owner bearer
 * lives on the Device Agent. Failures are closed codes with fixed sentences, and nothing here logs a payload.
 */

const fail = (code: OwnerFailureCode | 'bad-request', message: string = code === 'bad-request' ? 'Invalid request.' : OWNER_FAILURE_MESSAGES[code]): DesktopHubResult<never> => ({ ok: false, error: { code, message } });

const failureOf = (error: unknown): DesktopHubResult<never> => fail((error instanceof DeviceStoreError ? ownerFailureOfRpcCode(error.code) : null) ?? 'unavailable');

export function registerOwnerBridgeHandlers(window: BrowserWindow, host: () => DeviceStoreHost | null = getDeviceStoreHost, saveFile: typeof saveDeckFile = saveDeckFile): void {
  const own = (sender: unknown): boolean => sender === window.webContents;

  ipcMain.handle('dude:owner:call', async (event, ...args: unknown[]): Promise<DesktopHubResult<unknown>> => {
    if (!own(event.sender)) return { ok: false, error: { code: 'forbidden', message: 'forbidden' } };
    if (args.length !== 2) return fail('bad-request');
    const parsed = parseOwnerCall(args[0], args[1]);
    if (!parsed.ok) return fail(parsed.code === 'too-large' ? 'too-large' : 'bad-request');
    const h = host();
    if (!h) return fail('unavailable');
    try {
      const result = await h.call('hub.owner.call', { op: parsed.op, params: parsed.params }, { timeoutMs: OWNER_BRIDGE_OPS[parsed.op].timeoutMs ?? OWNER_CALL_TIMEOUT_MS });
      const problem = ownerResultProblem(parsed.op, result);
      return problem === null ? { ok: true, result } : fail(problem);
    } catch (error) {
      return failureOf(error);
    }
  });

  ipcMain.handle('dude:owner:saveDeck', async (event, ...args: unknown[]): Promise<DesktopHubResult<{ readonly saved: boolean }>> => {
    if (!own(event.sender)) return { ok: false, error: { code: 'forbidden', message: 'forbidden' } };
    const { format, deckId, name } = (args[0] ?? {}) as { format?: unknown; deckId?: unknown; name?: unknown };
    if (args.length !== 1 || !isDeckExportRequest(format, deckId) || typeof name !== 'string' || name.length > 500) return fail('bad-request');
    const h = host();
    if (!h) return fail('unavailable');
    try {
      const saved = await saveFile(name, format, async (path) => {
        await h.call('hub.owner.deckExport', { format, deckId: deckId as string | null, path }, { timeoutMs: OWNER_DECK_EXPORT_TIMEOUT_MS });
      });
      return { ok: true, result: { saved } };
    } catch (error) {
      return failureOf(error);
    }
  });

  ipcMain.handle('dude:owner:stepUp', async (event, ...args: unknown[]): Promise<DesktopHubResult<{ readonly ok: true; readonly until: string }>> => {
    if (!own(event.sender)) return { ok: false, error: { code: 'forbidden', message: 'forbidden' } };
    const [password] = args;
    if (args.length !== 1 || typeof password !== 'string' || password.length < 1 || password.length > OWNER_PASSWORD_MAX) return fail('bad-request');
    const h = host();
    if (!h) return fail('unavailable');
    try {
      const answer = await h.call('hub.owner.stepUp', { password }, { timeoutMs: OWNER_CALL_TIMEOUT_MS });
      return { ok: true, result: { ok: true, until: answer.until } };
    } catch (error) {
      return failureOf(error);
    }
  });
}
