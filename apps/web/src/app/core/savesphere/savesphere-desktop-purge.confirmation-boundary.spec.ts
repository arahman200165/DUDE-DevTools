/// <reference types="node" />

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SAVESPHERE_PURGE_CONSEQUENCE_CLASS } from '@dude-devtools/contracts/hub';
import type { SaveSpherePurgePreview, SaveSpherePurgeResponse, SaveSphereTrashSummary } from '@dude-devtools/contracts/hub';
import type { DesktopHubBridge, DesktopHubResult } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMAND_SOURCE } from '../../shared/models/command-source.model';
import { fakeSaveSphereBridge } from '../platform/testing/fake-savesphere-bridge';
import { createDesktopSaveSphere } from './desktop-savesphere.adapter';
import { DESKTOP_PURGE_CONSEQUENCE_CLASS, SIGN_IN_TO_PURGE_MESSAGE } from './desktop-purge';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS } from './savesphere-command-source';
import { BACKUP_SENTENCE, PURGE_TOKEN_TTL_MS, previewRows, purgePhrase, typedConfirmationMatches } from './savesphere-purge';
import { formatBytes } from './savesphere-view-model';
import { SAVESPHERE_REASON_MESSAGES } from './savesphere-errors';
import { SaveSphereTrashStore, VAULT_PURGE_REFUSED } from './savesphere-trash.store';
import { SAVESPHERE } from './savesphere.token';
import { createFakeSaveSpherePort, item } from './testing/fake-savesphere-port';

/**
 * Destructive-Action Contract for the DESKTOP permanent purge (32-SS5, Milestone 1044, PD-261). The renderer holds no credential: the purge goes through
 * `window.dude.hub.saveSphere*` (the Device Agent's owner session) to the Hub purge routes. This spec drives the REAL desktop adapter and the REAL trash store over a
 * fake Hub that follows the Hub's rules (a single-use token bound to the exact selection, spent on every attempt, 409 `stale-preview` when the selection moved) and proves:
 * nothing is sent without a valid preview token; a token cannot be reused or used for another selection; the typed confirmation (`PURGE <count>`, more than one item) and
 * the explicit one-item path; a vault item never reaches a preview; the count and bytes the owner confirms are what the Hub deletes; the replica is asked to sync; and
 * nothing reachable by a keyboard shortcut, the command palette, a deep link or a notification can start a purge.
 */
interface TrashRow { id: string; eligible: boolean; attachments: number; docBytes: number; blobBytes: number }
const row = (id: string, over: Partial<TrashRow> = {}): TrashRow => ({ id, eligible: true, attachments: 1, docBytes: 100, blobBytes: 1000, ...over });

const ok = <T>(result: T): DesktopHubResult<T> => ({ ok: true, result });
const refusal = (code: string): DesktopHubResult<never> => ({ ok: false, error: { code, message: `agent text for ${code}` } });

function fakeHub(rows: TrashRow[], options: { signedIn?: boolean } = {}) {
  const trash = new Map(rows.map((r) => [r.id, r]));
  const tokens = new Map<string, string>();
  let signedIn = options.signedIn ?? true;
  let issued = 0;
  const pick = (ids?: readonly string[]): TrashRow[] | undefined => {
    if (ids === undefined) return [...trash.values()].filter((r) => r.eligible);
    const picked = ids.map((id) => trash.get(id));
    return picked.some((r) => r === undefined) ? undefined : (picked as TrashRow[]);
  };
  const digestOf = (selection: TrashRow[]): string => selection.map((r) => r.id).join(',');
  const eligibleTotal = (): number => [...trash.values()].filter((r) => r.eligible).length;
  const hub = {
    saveSphereTrashSummary: vi.fn(async (): Promise<DesktopHubResult<SaveSphereTrashSummary>> => (signedIn
      ? ok({ trashed: trash.size, purgeEligible: eligibleTotal(), oldestTrashedAt: null, retentionDays: 30 }) : refusal('owner-not-signed-in'))),
    saveSpherePurgePreview: vi.fn(async (ids?: readonly string[]): Promise<DesktopHubResult<SaveSpherePurgePreview>> => {
      if (!signedIn) return refusal('owner-not-signed-in');
      const selection = pick(ids);
      if (selection === undefined) return refusal('hub-bad-request');
      const confirmToken = `token-${++issued}-${'x'.repeat(30)}`;
      tokens.set(confirmToken, digestOf(selection));
      return ok({
        confirmToken, expiresAt: new Date(Date.now() + PURGE_TOKEN_TTL_MS).toISOString(), consequenceClass: ['database-write', 'filesystem-write'],
        summary: {
          action: 'savesphere.purge', mode: ids === undefined ? 'eligible' : 'items', items: selection.length, attachments: selection.reduce((n, r) => n + r.attachments, 0),
          docBytes: selection.reduce((n, r) => n + r.docBytes, 0), blobCount: selection.length, blobBytes: selection.reduce((n, r) => n + r.blobBytes, 0), blobs: [],
          linksDemoted: 0, linksRemoved: 0, eligibleTotal: eligibleTotal(), truncated: false,
        },
      });
    }),
    saveSpherePurge: vi.fn(async (confirmToken: string, ids?: readonly string[]): Promise<DesktopHubResult<SaveSpherePurgeResponse>> => {
      if (!signedIn) return refusal('owner-not-signed-in');
      const expected = tokens.get(confirmToken);
      tokens.delete(confirmToken); // spent on every attempt, like the Hub's ConfirmationStore
      if (expected === undefined) return refusal('hub-forbidden');
      const selection = pick(ids);
      if (selection === undefined || digestOf(selection) !== expected) return refusal('stale-preview');
      for (const r of selection) trash.delete(r.id);
      return ok({
        purged: selection.length, attachments: selection.reduce((n, r) => n + r.attachments, 0), linksDemoted: 0, linksRemoved: 0, blobsDeleted: selection.length,
        bytesFreed: selection.reduce((n, r) => n + r.blobBytes, 0), blobsDeferred: 0,
      });
    }),
  };
  return { hub, bridge: hub as unknown as DesktopHubBridge, trash, tokens, signOut: () => { signedIn = false; } };
}

function setup(rows: TrashRow[], options: { signedIn?: boolean; withHubBridge?: boolean } = {}) {
  TestBed.resetTestingModule();
  const fake = fakeHub(rows, options);
  const replica = fakeSaveSphereBridge();
  const syncSpy = vi.spyOn(replica, 'syncNow');
  const port = createDesktopSaveSphere({
    bridge: () => replica, ...(options.withHubBridge === false ? {} : { hubBridge: () => fake.bridge }), loadApplier: async () => ({ refreshStaleDerived: vi.fn(async () => 0) }),
  });
  TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE, useValue: port }] });
  return { ...fake, port, replica, syncSpy, store: TestBed.inject(SaveSphereTrashStore) };
}

const three = (): TrashRow[] => [row('a'), row('b'), row('c')];

describe('Desktop purge confirmation boundary (Milestone 1044)', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('is tagged database-write and filesystem-write, the same class the Hub tags its purge preview with', () => {
    expect([...DESKTOP_PURGE_CONSEQUENCE_CLASS]).toEqual(['database-write', 'filesystem-write']);
    expect([...DESKTOP_PURGE_CONSEQUENCE_CLASS]).toEqual([...SAVESPHERE_PURGE_CONSEQUENCE_CLASS]);
  });

  describe('the capability and the sign-in', () => {
    it('is offered only when the preload carries the owner-session purge methods, with the typed confirmation', () => {
      const withBridge = setup(three());
      expect(withBridge.port.capabilities).toMatchObject({ purge: true, purgeConfirmation: 'typed' });
      expect(withBridge.store.purgeAvailable).toBe(true);
      expect(withBridge.store.confirmation).toBe('typed');
      const without = setup(three(), { withHubBridge: false });
      expect(without.port.capabilities.purge).toBe(false);
      expect(without.port.capabilities.purgeConfirmation).toBeUndefined();
      expect(without.store.purgeAvailable).toBe(false);
    });

    it('an older preload (some purge methods missing) stays "needs the Hub" and calls nothing', async () => {
      TestBed.resetTestingModule();
      const partial = { saveSphereTrashSummary: vi.fn(), saveSpherePurgePreview: vi.fn() } as unknown as DesktopHubBridge;
      const port = createDesktopSaveSphere({ bridge: () => fakeSaveSphereBridge(), hubBridge: () => partial, loadApplier: async () => ({ refreshStaleDerived: vi.fn(async () => 0) }) });
      expect(port.capabilities.purge).toBe(false);
      await expect(port.previewPurge(['a'])).rejects.toMatchObject({ kind: 'unavailable' });
      expect(vi.mocked((partial as unknown as { saveSpherePurgePreview: () => void }).saveSpherePurgePreview)).not.toHaveBeenCalled();
    });

    it('without a signed-in owner the summary and the preview say "Sign in to the Hub to purge" and nothing is deleted', async () => {
      const { store, hub, trash } = setup(three(), { signedIn: false });
      await store.loadSummary();
      expect(store.summary()).toMatchObject({ status: 'error', error: { kind: 'unauthorized', message: SIGN_IN_TO_PURGE_MESSAGE } });
      await store.startPurge({ mode: 'eligible' });
      expect(store.flow()).toMatchObject({ phase: 'failed', error: { message: SIGN_IN_TO_PURGE_MESSAGE } });
      expect(store.canConfirm()).toBe(false);
      expect(hub.saveSpherePurge).not.toHaveBeenCalled();
      expect(trash.size).toBe(3);
    });
  });

  describe('step one: the preview', () => {
    it('deletes nothing, and the counts and the token come from the Hub', async () => {
      const { store, hub, trash } = setup(three());
      await store.startPurge({ mode: 'eligible' });
      expect(store.flow().phase).toBe('ready');
      expect(store.flow().preview?.summary).toMatchObject({ items: 3, attachments: 3, blobBytes: 3000, docBytes: 300 });
      expect(hub.saveSpherePurgePreview).toHaveBeenCalledTimes(1);
      expect(hub.saveSpherePurge).not.toHaveBeenCalled();
      expect(trash.size).toBe(3);
    });

    it('nothing is sent without a valid preview token: no preview, a preview in flight and a closed flow all send nothing', async () => {
      const { store, hub, port, trash } = setup(three());
      await store.confirmPurge();
      expect(hub.saveSpherePurge).not.toHaveBeenCalled();
      let release!: () => void;
      hub.saveSpherePurgePreview.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(ok({
        confirmToken: 'late-token', expiresAt: '2026-12-18T10:00:00.000Z', consequenceClass: [],
        summary: { action: 'savesphere.purge', mode: 'eligible', items: 3, attachments: 3, docBytes: 300, blobCount: 3, blobBytes: 3000, blobs: [], linksDemoted: 0, linksRemoved: 0, eligibleTotal: 3, truncated: false },
      } as SaveSpherePurgePreview)); }));
      const pending = store.startPurge({ mode: 'eligible' });
      expect(store.flow().phase).toBe('previewing');
      await vi.waitFor(() => expect(hub.saveSpherePurgePreview).toHaveBeenCalledTimes(1));
      store.setTyped('PURGE 3');
      await store.confirmPurge();
      expect(hub.saveSpherePurge).not.toHaveBeenCalled();
      release();
      await pending;
      store.closePurge();
      await store.confirmPurge();
      expect(hub.saveSpherePurge).not.toHaveBeenCalled();
      // A made-up token never reaches a deletion: the Hub refuses it and the trash is untouched.
      await expect(port.purge({ itemIds: ['a'], confirmToken: 'made-up-token' })).rejects.toMatchObject({ reason: 'confirmation-expired' });
      expect(trash.size).toBe(3);
    });

    it('a preview older than 60 seconds is not sent (it would only spend the token): the owner previews again', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-18T10:00:00.000Z'));
      const { store, hub, trash } = setup(three());
      await store.startPurge({ mode: 'eligible' });
      store.setTyped('PURGE 3');
      vi.setSystemTime(new Date('2026-12-18T10:01:01.000Z'));
      await store.confirmPurge();
      expect(hub.saveSpherePurge).not.toHaveBeenCalled();
      expect(store.flow()).toMatchObject({ phase: 'failed', error: { reason: 'confirmation-expired' } });
      expect(trash.size).toBe(3);
    });
  });

  describe('step two: the typed confirmation', () => {
    it('more than one item needs `PURGE <count>` exactly: a wrong number, case, extra words and an empty box all block, and nothing is sent', async () => {
      const { store, hub, trash } = setup(three());
      await store.startPurge({ mode: 'eligible' });
      expect(purgePhrase(3)).toBe('PURGE 3');
      expect(store.canConfirm()).toBe(false);
      for (const typed of ['', 'PURGE', 'PURGE 2', 'PURGE 4', 'purge 3', 'Purge 3', 'PURGE  3', 'PURGE 3 now', '3', 'PURGE3']) {
        store.setTyped(typed);
        expect(store.canConfirm(), typed).toBe(false);
        await store.confirmPurge();
      }
      expect(hub.saveSpherePurge).not.toHaveBeenCalled();
      expect(trash.size).toBe(3);
      // The acknowledgement tick of Hub web is NOT a confirmation on the desktop.
      store.setAcknowledged(true);
      store.setTyped('');
      expect(store.canConfirm()).toBe(false);
      store.setTyped(' PURGE 3 ');
      expect(store.canConfirm()).toBe(true);
    });

    it('the phrase names the count the PREVIEW showed: it cannot confirm a purge of a different size', () => {
      expect(typedConfirmationMatches('PURGE 14', 14)).toBe(true);
      expect(typedConfirmationMatches('PURGE 14', 15)).toBe(false);
      expect(typedConfirmationMatches('PURGE 1', 14)).toBe(false);
      expect(typedConfirmationMatches('', 0)).toBe(false);
    });

    it('the right phrase sends the frozen selection with the preview token exactly once, and the flow ends in done', async () => {
      const { store, hub, trash, syncSpy } = setup(three());
      await store.startPurge({ mode: 'eligible' });
      const token = store.flow().preview!.confirmToken;
      store.setTyped('PURGE 3');
      await store.confirmPurge();
      expect(hub.saveSpherePurge).toHaveBeenCalledTimes(1);
      expect(hub.saveSpherePurge).toHaveBeenCalledWith(token, undefined);
      expect(trash.size).toBe(0);
      expect(store.flow()).toMatchObject({ phase: 'done', typed: '', result: { purged: 3 } });
      // The replica is asked to sync so the Hub's tombstones reach it now.
      expect(syncSpy).toHaveBeenCalledTimes(1);
      // A second confirm in the done state sends nothing.
      await store.confirmPurge();
      expect(hub.saveSpherePurge).toHaveBeenCalledTimes(1);
    });

    it('exactly one item needs no phrase, only the explicit button, and only after its own preview', async () => {
      const { store, hub, trash } = setup(three());
      const pending = store.startPurgeOf(item('b'));
      expect(store.canConfirm()).toBe(false);
      await pending;
      expect(store.flow().preview?.summary).toMatchObject({ mode: 'items', items: 1 });
      expect(store.canConfirm()).toBe(true);
      expect(hub.saveSpherePurge).not.toHaveBeenCalled();
      await store.confirmPurge();
      expect(hub.saveSpherePurge).toHaveBeenCalledTimes(1);
      expect(hub.saveSpherePurge).toHaveBeenCalledWith(expect.any(String), ['b']);
      expect([...trash.keys()]).toEqual(['a', 'c']);
    });
  });

  describe('single use, one selection, a moved trash', () => {
    it('a spent token is refused and a token cannot be used for another selection (the Hub deletes nothing for either)', async () => {
      const { hub, port, trash, tokens } = setup(three());
      const a = await port.previewPurge(['a']);
      // Another selection: 409 stale-preview, and the token is spent by the attempt.
      await expect(port.purge({ itemIds: ['b'], confirmToken: a.confirmToken })).rejects.toMatchObject({ kind: 'conflict', reason: 'selection-changed', message: SAVESPHERE_REASON_MESSAGES['selection-changed'] });
      expect(trash.size).toBe(3);
      expect(tokens.size).toBe(0);
      await expect(port.purge({ itemIds: ['a'], confirmToken: a.confirmToken })).rejects.toMatchObject({ reason: 'confirmation-expired' });
      expect(trash.size).toBe(3);
      // The eligible-set token is not a token for an explicit list of the same items.
      const eligible = await port.previewPurge();
      await expect(port.purge({ itemIds: ['a', 'b', 'c'], confirmToken: eligible.confirmToken })).resolves.toMatchObject({ purged: 3 });
      expect(trash.size).toBe(0);
      expect(hub.saveSpherePurge).toHaveBeenCalledTimes(3);
    });

    it('the trash changing between the preview and the confirm deletes nothing, ends in failed, and a fresh preview is needed', async () => {
      const { store, trash } = setup(three());
      await store.startPurge({ mode: 'eligible' });
      trash.delete('c'); // restored on another device after the preview
      store.setTyped('PURGE 3');
      await store.confirmPurge();
      expect(store.flow()).toMatchObject({ phase: 'failed', typed: '', error: { kind: 'conflict', reason: 'selection-changed' } });
      expect(trash.size).toBe(2);
      expect(store.canConfirm()).toBe(false);
      await store.repreview();
      expect(store.flow().preview?.summary.items).toBe(2);
      expect(store.canConfirm()).toBe(false); // the phrase is typed again for the new count
      store.setTyped('PURGE 2');
      expect(store.canConfirm()).toBe(true);
    });
  });

  describe('the vault is never part of a purge', () => {
    it('a vault item offered to the purge is refused before any call, for every vault type', async () => {
      const { store, hub } = setup(three());
      for (const type of ['secure-note', 'credential', 'id-record'] as const) {
        await store.startPurgeOf(item('v1', { type }));
        expect(store.flow()).toMatchObject({ phase: 'failed', error: { message: VAULT_PURGE_REFUSED } });
        expect(store.canConfirm()).toBe(false);
      }
      expect(hub.saveSpherePurgePreview).not.toHaveBeenCalled();
      expect(hub.saveSpherePurge).not.toHaveBeenCalled();
    });

    it('the Hub refuses an id that is not in the trash (a live or vault id) and the owner sees the fixed sentence', async () => {
      const { store, hub } = setup(three());
      await store.startPurge({ mode: 'items', itemIds: ['live-item'] });
      expect(store.flow()).toMatchObject({ phase: 'failed', error: { kind: 'rejected', reason: 'invalid' } });
      expect(hub.saveSpherePurge).not.toHaveBeenCalled();
    });
  });

  describe('what is confirmed is what is deleted', () => {
    it('the count and the bytes of the preview equal what the Hub deleted and freed', async () => {
      const rows = [row('a', { blobBytes: 1_048_576, docBytes: 2048, attachments: 2 }), row('b', { blobBytes: 524_288, attachments: 0 }), row('c', { eligible: false }), row('d', { blobBytes: 4096 })];
      const { store } = setup(rows);
      await store.loadSummary();
      expect(store.summary().data).toMatchObject({ trashed: 4, purgeEligible: 3 });
      await store.startPurge({ mode: 'eligible' });
      const summary = store.flow().preview!.summary;
      const shown = Object.fromEntries(previewRows(summary).map((r) => [r.label, r.value]));
      store.setTyped(purgePhrase(summary.items));
      await store.confirmPurge();
      const result = store.flow().result!;
      expect(shown['Items deleted']).toBe(String(result.purged));
      expect(summary.items).toBe(result.purged);
      expect(summary.attachments).toBe(result.attachments);
      expect(summary.blobBytes).toBe(result.bytesFreed);
      expect(summary.blobCount).toBe(result.blobsDeleted);
      expect(shown['Files freed from the Hub disk']).toBe(`${result.blobsDeleted} (${formatBytes(result.bytesFreed)})`);
      expect(BACKUP_SENTENCE).toMatch(/Backups keep/);
    });
  });
});

describe('Desktop purge is not reachable except from the trash view (Milestone 1044)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('no Ctrl+K command, searched or static, starts a purge', async () => {
    TestBed.resetTestingModule();
    const purgeCapable = { history: true, purge: true, purgeConfirmation: 'typed' as const, markReviewed: true, vault: true, inbox: true, structure: true };
    const port = createFakeSaveSpherePort({ capabilities: purgeCapable });
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE, useValue: port }, ...SAVESPHERE_COMMAND_SOURCE_PROVIDERS] });
    const commands = TestBed.inject(COMMAND_SOURCE).flatMap((source) => [...source.commands()]);
    for (const source of TestBed.inject(COMMAND_SOURCE)) {
      const found = await source.searchCommands?.('purge', new AbortController().signal).catch(() => []);
      commands.push(...(found ?? []));
    }
    expect(commands.length).toBeGreaterThan(5);
    expect(commands.some((c) => /^savesphere:(purge|delete)/.test(c.id))).toBe(false);
    // Running every one (the trash command only opens the trash view) never reaches the purge port methods.
    await Promise.allSettled(commands.map((c) => Promise.resolve(c.execute())));
    expect(port.previewPurge).not.toHaveBeenCalled();
    expect(port.purge).not.toHaveBeenCalled();
  });

  /** All non-spec source files under a directory (relative to the repository root, forward slashes). */
  const sourceFiles = (dir: string): string[] => {
    const root = resolve(process.cwd());
    const out: string[] = [];
    const walk = (current: string): void => {
      for (const name of readdirSync(current)) {
        const full = join(current, name);
        if (statSync(full).isDirectory()) { if (name !== 'node_modules' && name !== 'dist') walk(full); continue; }
        if (/\.(ts|html)$/.test(name) && !/\.spec\.ts$/.test(name)) out.push(relative(root, full).replaceAll('\\', '/'));
      }
    };
    walk(resolve(root, dir));
    return out;
  };
  const text = (file: string): string => readFileSync(resolve(process.cwd(), file), 'utf8');
  /** The calls that start or confirm a purge (not the word "purge" in a keyword or a comment). */
  const PURGE_CALL = /\b(startPurge|startPurgeOf|confirmPurge|purgeSelected|previewPurge|saveSpherePurge|saveSpherePurgePreview|SaveSphereTrashStore)\b|\.purge\(/;

  it('no keyboard shortcut, palette source, deep link, route, notification or toast file contains a call that starts a purge', () => {
    const entryPoints = [
      ...sourceFiles('apps/web/src/app'), ...sourceFiles('apps/desktop'), ...sourceFiles('apps/device-agent/src/savesphere/notify'),
    ].filter((file) => /command-source|command-palette|shortcut|hotkey|keybinding|deep-link|\.routes\.|app\.routes|native-menu|notification|notify|toast|navigator/i.test(file));
    expect(entryPoints.length).toBeGreaterThan(20);
    const offenders = entryPoints.filter((file) => PURGE_CALL.test(text(file)));
    expect(offenders).toEqual([]);
  });

  it('only the trash view (store, list, panel) and the adapters start or confirm a purge in the web app, and no route or deep link names a purge', () => {
    const callers = sourceFiles('apps/web/src/app').filter((file) => /\b(startPurge|startPurgeOf|confirmPurge|purgeSelected)\b/.test(text(file))).sort();
    expect(callers).toEqual([
      'apps/web/src/app/core/savesphere/savesphere-trash.store.ts',
      'apps/web/src/app/shell/savesphere/savesphere-list/savesphere-list.html',
      'apps/web/src/app/shell/savesphere/savesphere-list/savesphere-list.ts',
      'apps/web/src/app/shell/savesphere/savesphere-purge-panel/savesphere-purge-panel.html',
      'apps/web/src/app/shell/savesphere/savesphere-purge-panel/savesphere-purge-panel.ts',
    ]);
    // (`testing/` holds the fake bridges that stand in for the preload.)
    const bridgeCallers = sourceFiles('apps/web/src/app').filter((file) => !file.includes('/testing/') && /\bsaveSpherePurge(Preview)?\b/.test(text(file))).sort();
    // The desktop reaches the route only in desktop-purge.ts (the Agent's owner session); the other caller is the Hub-web adapter over its own cookie session. desktop-purge-bridge.ts
    // only names the methods to test that the preload has them (`typeof ... === 'function'`, Milestone 1045: split out so the adapter does not import the purge flow eagerly); it never calls one.
    expect(bridgeCallers).toEqual(['apps/web/src/app/core/savesphere/desktop-purge-bridge.ts', 'apps/web/src/app/core/savesphere/desktop-purge.ts', 'apps/web/src/app/core/savesphere/hub-web-savesphere.adapter.ts']);
    expect(text('apps/web/src/app/core/savesphere/desktop-purge-bridge.ts').replace(/typeof [\w.?]+ === 'function'/g, '')).not.toMatch(/saveSpherePurge|saveSphereTrashSummary/);
    for (const file of sourceFiles('apps/web/src/app/core/routing')) expect(text(file), file).not.toMatch(/purge/i);
  });

  it('the purge buttons exist only in the trash view, are never focused by default and the trash view opening starts no purge', () => {
    const list = text('apps/web/src/app/shell/savesphere/savesphere-list/savesphere-list.html');
    const panelHtml = text('apps/web/src/app/shell/savesphere/savesphere-purge-panel/savesphere-purge-panel.html');
    const panelTs = text('apps/web/src/app/shell/savesphere/savesphere-purge-panel/savesphere-purge-panel.ts');
    const listTs = text('apps/web/src/app/shell/savesphere/savesphere-list/savesphere-list.ts');
    expect(list).toMatch(/@if \(store\.filters\(\)\.view === 'trash'\) \{\s*<app-savesphere-purge-panel \/>/);
    expect(panelHtml).not.toMatch(/autofocus/);
    // Opening the panel focuses its heading, never a button or the confirmation box.
    expect(panelTs).toMatch(/this\.heading\(\)\?\.nativeElement\.focus\(\)/);
    expect(panelTs.match(/\.focus\(/g)).toHaveLength(1);
    // The list's view effect only reads the summary (or closes an open preview); a purge starts from two click handlers.
    expect(listTs).toMatch(/inTrash \? void this\.trashStore\.loadSummary\(\) : this\.trashStore\.closePurge\(\)/);
    expect(listTs.match(/startPurge/g)).toHaveLength(1);
    // Select all and the row ticks only choose; the selected rows are deleted through the same preview, from one button.
    expect(list.match(/purgeSelected\(\)/g)).toHaveLength(1);
    expect(list).toMatch(/\(click\)="purgeSelected\(\)"/);
    expect(list).toMatch(/\(change\)="toggleAll\(\$event\)"/);
  });
});
