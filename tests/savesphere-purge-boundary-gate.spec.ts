import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Milestone 1045 gate (32-SS5, item 6): the whole-repository PURGE BOUNDARY. The three confirmation-boundary specs (web, Agent, Hub) prove the flow; this one proves nothing ELSE can reach it:
 * an exact allowlist of the non-spec files that name the purge routes, the Agent RPCs and the desktop channels, in every workspace, plus the Hub's own callers of the purge service. A new file that
 * names the purge fails here until a person reads it and adds it to the list below (and, when it starts a purge, to a `*.confirmation-boundary.spec.ts` in `scripts/check-high-consequence-gate.mjs`).
 */

const ROOT = resolve(__dirname, '..');
const SKIP_DIR = new Set(['node_modules', 'dist', 'build', '.gradle', '.expo', '.angular', 'coverage', 'android', 'ios']);
const SOURCE = /\.(ts|tsx|mts|mjs|js|html|kt)$/;

/** Every non-spec source file under `dir` (repository-relative, forward slashes). */
function sources(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) { if (!SKIP_DIR.has(entry.name)) walk(join(current, entry.name)); continue; }
      if (!SOURCE.test(entry.name) || /\.(spec|test)\.[a-z]+$/.test(entry.name) || /\.d\.ts$/.test(entry.name)) continue;
      out.push(relative(ROOT, join(current, entry.name)).replaceAll('\\', '/'));
    }
  };
  walk(resolve(ROOT, dir));
  return out.sort();
}
const text = (file: string): string => readFileSync(resolve(ROOT, file), 'utf8');
const matching = (files: readonly string[], pattern: RegExp): string[] => files.filter((file) => pattern.test(text(file))).sort();

/** Anything that NAMES a purge route, Agent RPC, desktop channel, api-client method or the Hub's purge contract (word-bounded, so `savesphere.purge-desktop` audit labels do not count). */
const PURGE_NAME = /\b(saveSpherePurge|saveSpherePurgePreview|saveSphereTrashSummary|SaveSpherePurge\w*|HUB_SAVESPHERE_PURGE(_PREVIEW)?_PATH|SAVESPHERE_PURGE_ACTION|SAVESPHERE_PURGE_CONSEQUENCE_CLASS)\b|dude:hub:owner:saveSphere(Purge|TrashSummary)|hub\.owner\.saveSphere(Purge|TrashSummary)|savesphere\/purge/;

describe('the purge is named only by the pinned files', () => {
  it('apps/mobile: no file at all (the phone has no purge, Trash is the soft delete)', () => {
    expect(matching(sources('apps/mobile'), PURGE_NAME)).toEqual([]);
  });

  it('apps/desktop: only the owner bridge and the preload (no tray, menu, hotkey, deep link, toast, protocol handler, capture, mirror, editor or vault module)', () => {
    expect(matching(sources('apps/desktop'), PURGE_NAME)).toEqual(['apps/desktop/device-store/hub-bridge.ts', 'apps/desktop/preload.ts']);
  });

  it('apps/device-agent: only the RPC table (the sweeper, capture queue, replica and vault proxy never start a purge)', () => {
    expect(matching(sources('apps/device-agent'), PURGE_NAME)).toEqual(['apps/device-agent/src/rpc/server.ts']);
  });

  it('apps/web: the contract-facing core adapters, the trash store, the two trash-view components and the fake bridges, never a route, command source, shortcut or deep link', () => {
    const found = matching(sources('apps/web/src'), PURGE_NAME);
    expect(found).toEqual([
      'apps/web/src/app/core/platform/testing/fake-hub.ts',
      'apps/web/src/app/core/savesphere/desktop-purge-bridge.ts',
      'apps/web/src/app/core/savesphere/desktop-purge.ts',
      'apps/web/src/app/core/savesphere/hub-web-savesphere.adapter.ts',
      'apps/web/src/app/core/savesphere/savesphere-purge.ts',
      'apps/web/src/app/core/savesphere/savesphere-trash.store.ts',
      'apps/web/src/app/core/savesphere/savesphere.port.ts',
      'apps/web/src/app/core/savesphere/testing/fake-savesphere-port.ts',
      'apps/web/src/app/shell/savesphere/savesphere-list/savesphere-list.ts',
      'apps/web/src/app/shell/savesphere/savesphere-purge-panel/savesphere-purge-panel.ts',
    ]);
    for (const file of found) expect(file, file).not.toMatch(/routes?|command|shortcut|hotkey|keybinding|deep-link|notification|notify|toast|navigator|menu/i);
    const bridgeSource = text('apps/web/src/app/core/savesphere/desktop-purge-bridge.ts');
    const capabilityChecks = /typeof hub\??\.(saveSphereTrashSummary|saveSpherePurgePreview|saveSpherePurge) === 'function'/g;
    expect([...bridgeSource.matchAll(capabilityChecks)].map(([, method]) => method)).toEqual(['saveSphereTrashSummary', 'saveSpherePurgePreview', 'saveSpherePurge']);
    expect(bridgeSource.replace(capabilityChecks, '')).not.toMatch(PURGE_NAME);
  });

  it('packages: the contract, the typed api-client method and the Agent protocol and bridge types, nothing else (no engine or portable package calls a purge)', () => {
    expect(matching(sources('packages'), PURGE_NAME)).toEqual([
      'packages/api-client/src/client.ts',
      'packages/contracts/src/device-store/agent-protocol.ts',
      'packages/contracts/src/hub/savesphere-purge.schema.ts',
      'packages/contracts/src/shared/models/platform-bridge.model.ts',
    ]);
  });

  it('apps/hub: the service, the owner routes and their wiring (plus the shared test helpers), and no other module names the purge contract', () => {
    expect(matching(sources('apps/hub'), PURGE_NAME)).toEqual([
      'apps/hub/src/cli/run.ts',
      'apps/hub/src/savesphere/purge-service.ts',
      'apps/hub/src/server/auth-test-helpers.ts',
      'apps/hub/src/server/create-server.ts',
      'apps/hub/src/server/routes/savesphere.ts',
      'apps/hub/src/server/savesphere-structure-test-helpers.ts',
      'apps/hub/src/server/test-helpers.ts',
      'apps/hub/src/server/uploads-test-helpers.ts',
    ]);
  });
});

describe('the Hub purge service has exactly two destructive callers: the owner purge and the move into the vault', () => {
  const hub = sources('apps/hub');

  it('only the move into the vault removes an item without a purge plan, and only behind step-up and a single-use token (Milestone 1088, PD-287)', () => {
    expect(matching(hub, /\.removeForMove\(/)).toEqual(['apps/hub/src/savesphere/vault/move-service.ts']);
    const move = text('apps/hub/src/savesphere/vault/move-service.ts');
    const apply = move.slice(move.indexOf('async apply('));
    const confirmed = apply.indexOf('confirmations.consumeDetailed(');
    expect(confirmed).toBeGreaterThan(-1);
    expect(apply.indexOf('.removeForMove(')).toBeGreaterThan(confirmed);
    expect(apply).toMatch(/bindingId: \(caller\.stepUp as/);
    expect(apply).toMatch(/if \(outcome === 'invalid'\) throw/);
    expect(apply).toMatch(/if \(outcome === 'digest-mismatch'\) throw/);
  });

  it('only the owner route applies a plan (PurgeService.apply), only the wiring builds the service, only the daily job marks', () => {
    expect(matching(hub, /\bpurge\.apply\(/)).toEqual(['apps/hub/src/server/routes/savesphere.ts']);
    expect(matching(hub, /\bcreatePurgeService\(/).filter((file) => !/purge-service\.ts$/.test(file))).toEqual(['apps/hub/src/savesphere/docs/wire.ts']);
    expect(matching(hub, /\.markExpired\(/)).toEqual(['apps/hub/src/savesphere/trash-job.ts']);
    // The job only marks (PD-167): its module never mentions the destructive verb.
    expect(text('apps/hub/src/savesphere/trash-job.ts').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/\.apply\(|\.plan\(|\.trashSummary\(/);
    expect(text('apps/hub/src/savesphere/trash-job.ts')).toMatch(/Pick<PurgeService, 'markExpired'>/);
  });

  it('every importer of the purge service module is a known wiring file, and the service reaches the routes only through the createServer option', () => {
    const importers = matching(hub, /from '(\.\.?\/)+(savesphere\/)?(docs\/)?purge-service\.js'/).filter((file) => !/purge-service\.ts$/.test(file));
    expect(importers).toEqual([
      'apps/hub/src/savesphere/docs/wire.ts',
      'apps/hub/src/savesphere/trash-job.ts',
      'apps/hub/src/savesphere/vault/move-service.ts',
      'apps/hub/src/server/create-server.ts',
      'apps/hub/src/server/routes/savesphere.ts',
    ]);
    // The move takes the two removal methods and nothing else from the service.
    expect(text('apps/hub/src/savesphere/vault/move-service.ts')).toMatch(/Pick<PurgeService, 'removeForMove' \| 'sweepBlobs'>/);
    expect(matching(hub, /\bsaveSpherePurge\??:/).filter((file) => !/test-helpers\.ts$/.test(file))).toEqual(['apps/hub/src/cli/run.ts', 'apps/hub/src/server/create-server.ts']);
  });

  it('both purge routes (and the trash summary) sit behind the owner preHandler and step-up, declared in the one routes file', () => {
    const routes = text('apps/hub/src/server/routes/savesphere.ts');
    expect(routes).toMatch(/HUB_SAVESPHERE_PURGE_PREVIEW_PATH,\s*\{ preHandler: \[preHandler, requireStepUp\]/);
    expect(routes).toMatch(/HUB_SAVESPHERE_PURGE_PATH,\s*\{ preHandler: \[preHandler, requireStepUp\]/);
    expect(matching(hub, /typed\.(post|get|put|delete)\(\s*HUB_SAVESPHERE_PURGE/)).toEqual(['apps/hub/src/server/routes/savesphere.ts']);
  });
});

describe('the desktop calls the purge only through the owner-bearer path', () => {
  it('the preload names the three channels and nothing opens them but window.dude.hub; the Agent adds client desktop and uses the owner bearer only', () => {
    const agent = text('apps/device-agent/src/rpc/server.ts');
    for (const method of ['saveSphereTrashSummary', 'saveSpherePurgePreview', 'saveSpherePurge']) expect(agent).toMatch(new RegExp(`'hub\\.owner\\.${method}': \\(p?\\) => owner\\(`));
    expect(agent).toMatch(/client: 'desktop'/);
    // No device-token path to a purge anywhere in the Agent.
    expect(agent).not.toMatch(/deviceCall\([^)]*saveSpherePurge/);
    const preload = text('apps/desktop/preload.ts');
    expect([...preload.matchAll(/'(dude:hub:owner:saveSphere\w+)'/g)].map((m) => m[1]).sort()).toEqual(['dude:hub:owner:saveSpherePurge', 'dude:hub:owner:saveSpherePurgePreview', 'dude:hub:owner:saveSphereTrashSummary']);
  });

  it('the desktop vault modules are imported by main.ts alone, and no vault, notify, capture, mirror or editor module in main names a purge', () => {
    const desktop = sources('apps/desktop');
    const importers = matching(desktop, /savesphere-vault-(session|ipc)/).filter((file) => !/savesphere-vault-/.test(file));
    expect(importers).toEqual(['apps/desktop/main.ts']);
    const guarded = desktop.filter((file) => /savesphere-vault-|savesphere-notify|quick-capture|capture-bridge|savesphere-mirror|savesphere-editor|tray|menu|hotkey|protocol|navigation-guard|external-link/i.test(file));
    expect(guarded.length).toBeGreaterThan(8);
    expect(matching(guarded, /purge/i)).toEqual([]);
  });
});
