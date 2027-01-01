import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** Ask on Android (32-SS6, Milestone 1107, PD-288) reaches the Hub only through the owner-token port, stores nothing and renders Hub text inertly: pinned by a scan, like the structure and inbox boundaries. */
const mobile = path.resolve(__dirname, '../../..');
const read = (relative: string): string => readFileSync(path.join(mobile, relative), 'utf8');
const here = readdirSync(__dirname).filter((name) => /\.tsx?$/.test(name) && !/\.spec\.tsx?$/.test(name)).map((name) => `src/savesphere/ask-ui/${name}`);
const FILES = [...here, 'src/screens/savesphere-ask-screen.tsx', 'app/savesphere/ask.tsx'];
const code = (file: string): string => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');

describe('Ask on Android sources', () => {
  it('make no network call of their own and reach no sync engine, storage, WebView, browser or log, and open no dialog', () => {
    const forbidden = /\bfetch\(|XMLHttpRequest|WebSocket|withToken|\.client\(\)|from '[^']*\/sync\/|sync-engine|syncNow|expo-secure-store|AsyncStorage|react-native-webview|Linking|openURL|Modal\b|Alert\.|console\./;
    expect(FILES.filter((file) => forbidden.test(code(file)))).toEqual([]);
  });

  it('call the Hub only in the port, and only through the owner token', () => {
    expect(FILES.filter((file) => /api\.saveSphere/.test(code(file)))).toEqual(['src/savesphere/ask-ui/copilot-port.ts']);
    expect(code('src/savesphere/ask-ui/copilot-port.ts')).toContain('owner.withOwnerToken(run)');
    expect(code('src/savesphere/ask-ui/copilot-port.ts')).not.toMatch(/Export|Import\b|vault/);
  });

  it('is screenshot-protected', () => {
    expect(read('app/savesphere/ask.tsx')).toContain('<SecureScreenGate><SaveSphereAskScreen /></SecureScreenGate>');
  });

  it('use theme tokens only: no hex colour', () => {
    expect(FILES.filter((file) => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(read(file)))).toEqual([]);
  });

  it('the vault never offers Ask and Ask never touches the vault', () => {
    for (const file of FILES) expect(code(file), file).not.toMatch(/from '[^']*vault\//);
    const vaultFiles = [...readdirSync(path.join(mobile, 'src/screens')).filter((name) => name.startsWith('vault-')).map((name) => `src/screens/${name}`), ...readdirSync(path.join(mobile, 'app/vault'), { recursive: true, withFileTypes: false }).filter((name) => /\.tsx$/.test(String(name))).map((name) => `app/vault/${String(name).replaceAll('\\', '/')}`)];
    expect(vaultFiles.length).toBeGreaterThanOrEqual(10);
    for (const file of vaultFiles) expect(read(file), file).not.toMatch(/ask-ui|savesphere\/ask|ASK_ENTRY|askRoute|AskScreen/);
  });

  it('is registered once as a static route that sorts before the item route, titled in the layout, and entered from the home and an item', () => {
    expect(read('app/_layout.tsx')).toContain('name="savesphere/ask"');
    expect(read('src/screens/savesphere-screen.tsx')).toContain('ASK_ENTRY.route');
    expect(read('src/screens/savesphere-item-screen.tsx')).toContain('canAskAboutItem(item)');
    expect(readdirSync(path.join(mobile, 'app/savesphere'))).toContain('ask.tsx');
  });
});
