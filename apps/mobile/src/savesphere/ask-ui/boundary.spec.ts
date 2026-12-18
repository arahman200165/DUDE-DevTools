import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** Ask on Android opens the Hub's web interface in the browser and calls no Hub route itself (32-SS5, Milestone 1042, PD-258, PD-264): pinned by a scan, like the structure and inbox boundaries. */
const mobile = path.resolve(__dirname, '../../..');
const read = (relative: string): string => readFileSync(path.join(mobile, relative), 'utf8');
const here = readdirSync(__dirname).filter((name) => /\.tsx?$/.test(name) && !/\.spec\.tsx?$/.test(name)).map((name) => `src/savesphere/ask-ui/${name}`);
const FILES = [...here, 'src/screens/savesphere-ask-screen.tsx', 'app/savesphere/ask.tsx'];
const code = (file: string): string => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');

describe('Ask on Android sources', () => {
  it('make no network call and reach no Hub client, sync engine, replica, storage or WebView (the Hub does all AI work; this app has only a device token)', () => {
    const forbidden = /\bfetch\(|XMLHttpRequest|WebSocket|api-client|HubClient|withToken|saveSphereCopilot|from '[^']*\/(?:hub|sync)\/|sync-engine|syncNow|\bengine\(\)|runtime\b|replica|expo-secure-store|AsyncStorage|react-native-webview|console\./;
    expect(FILES.filter((file) => forbidden.test(code(file)))).toEqual([]);
  });

  it('use theme tokens only: no hex colour', () => {
    expect(FILES.filter((file) => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(read(file)))).toEqual([]);
  });

  it('only the screen opens a URL, and only through handOff', () => {
    const openers = FILES.filter((file) => /Linking\.openURL|openURL\(/.test(code(file)));
    expect(openers).toEqual(['src/screens/savesphere-ask-screen.tsx']);
    expect(code('src/screens/savesphere-ask-screen.tsx')).toMatch(/handOff\(plan, url, \(target\) => Linking\.openURL\(target\)\)/);
    expect(code('src/screens/savesphere-ask-screen.tsx').match(/openURL/g)).toHaveLength(1);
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
