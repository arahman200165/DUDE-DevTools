import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The Android half of the capture vault-leak guard (32-SS3, Milestone 904, PD-138, PD-184, PD-200): no capture source, on the JS or the Kotlin side, can reach the vault. The Hub half is
 * `apps/hub/src/server/savesphere-capture-vault-leak.spec.ts`; the desktop Agent half is the vault-leak case of `apps/device-agent/src/savesphere/capture/capture-runtime.spec.ts`. The
 * capture queue and runner build exactly one Hub call (`POST /api/v1/savesphere/captures`) and the upload calls, so they hold no vault client, vault token, replica store or secret store.
 */
const root = path.resolve(__dirname, '../../..');
const list = (dir: string, ext: RegExp): string[] => readdirSync(path.join(root, dir), { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? (entry.name === 'build' ? [] : list(path.join(dir, entry.name), ext)) : ext.test(entry.name) && !/\.(spec|testing)\.ts$/.test(entry.name) ? [path.join(dir, entry.name)] : []));
const read = (file: string): string => readFileSync(path.join(root, file), 'utf8');

describe('the Android capture sources have no road to the vault', () => {
  it('the TypeScript capture sources and the capture screen import no vault, replica, SecureStore or logging module', () => {
    const files = [...list('src/savesphere/capture', /\.tsx?$/), 'src/screens/savesphere-capture-screen.tsx'];
    expect(files.length).toBeGreaterThan(12);
    for (const file of files) {
      const imports = read(file).split('\n').filter((line) => /^\s*(import|export)\b.*\bfrom\b/.test(line));
      expect(imports.filter((line) => /vault|replica|secure-?store|logger|logging/i.test(line)), `${file} imports a forbidden module`).toEqual([]);
    }
  });

  /*
   * Milestone 1088 let the vault SCREENS carry their token through the hub module's JSON bridge, so that module is no longer vault-free as a whole. The capture and upload code still is: the vault route
   * policy lives in one file of its own, only the foreground `request` of the transport selects it, and the background run (`RunSession`, all the worker has) is built with the device-only policy.
   * `JsonBearerTest` proves the last point on the JVM; these scans keep the shape that makes it true.
   */
  const HUB = 'modules/dude-devtools-hub/android/src/main';
  const POLICY = 'VaultBridgePolicy.kt';
  const TRANSPORT = 'PinnedHubTransport.kt';
  const hubKotlin = (): string[] => list(HUB, /\.kt$/);
  const named = (name: string): string => read(hubKotlin().find((file) => path.basename(file) === name)!);

  it('the capture Kotlin (the intake module and the dude-devtools-hub upload worker) never mentions the vault, its endpoints or its token', () => {
    const files = [...list('modules/dude-devtools-savesphere-capture/android/src/main', /\.kt$/), ...hubKotlin()];
    expect(files.length).toBeGreaterThan(15);
    for (const file of files) {
      if (path.basename(file) === POLICY) continue;
      // The transport may name the policy object it hands to the screens' bridge, and nothing else of the vault.
      const source = path.basename(file) === TRANSPORT ? read(file).replace(/\bVaultBridgePolicy\b/g, '') : read(file);
      expect(/vault|\bdvt_|savesphere\/replica/i.test(source), file + ' names the vault or the replica').toBe(false);
    }
  });

  it('only the foreground bridge request selects the vault policy; the background run and the file ranges use the device-only one', () => {
    const users = hubKotlin().filter((file) => /\bVaultBridgePolicy\b/.test(read(file))).map((file) => path.basename(file)).sort();
    expect(users).toEqual([TRANSPORT, POLICY].sort());
    const code = named(TRANSPORT).split('\n').filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).join('\n');
    expect(code.match(/\bVaultBridgePolicy\b/g)).toHaveLength(1);
    const bridge = code.slice(code.indexOf('fun request(origin: String'), code.indexOf('fun putFileRange(origin: String'));
    expect(bridge).toContain('val policy = VaultBridgePolicy');
    const runSession = code.slice(code.indexOf('inner class RunSession'), code.indexOf('fun runSession('));
    expect(runSession).toContain('jsonRequest(DeviceJsonPolicy,');
    expect(runSession).toContain('execute(call, trust, DeviceJsonPolicy)');
    // The capture and upload sources build their calls on a run session, never on the bridge.
    for (const file of hubKotlin().filter((f) => /^(Capture|Uploader)/.test(path.basename(f)))) {
      expect(read(file), file + ' calls the foreground bridge').not.toMatch(/\btransport\.request\(|PinnedHubTransport\s*(\([^)]*\)|\{[^}]*\})\s*\.request\(/);
    }
  });

  it('the vault policy makes no call of its own', () => {
    expect(named(POLICY)).not.toMatch(/OkHttp|Request\.Builder|newCall|transport\./);
  });

  it('the worker reaches the Hub only through the uploads and capture routes (plus the device sign-in it needs for a token)', () => {
    const paths = new Set<string>();
    for (const file of hubKotlin()) {
      if (path.basename(file) === POLICY) continue; // route patterns that bound the screens' token; the test above shows it makes no call
      for (const match of read(file).matchAll(/"(\/api\/v1\/[A-Za-z0-9_/$.{}-]*)"/g)) paths.add(match[1]!.replace(/\$[A-Za-z]+/g, ':id'));
    }
    const forbidden = [...paths].filter((p) => /vault|replica|sync|savesphere\/(items|export|import|search)/.test(p));
    expect(forbidden).toEqual([]);
    expect([...paths].some((p) => p === '/api/v1/savesphere/captures')).toBe(true);
  });
});
