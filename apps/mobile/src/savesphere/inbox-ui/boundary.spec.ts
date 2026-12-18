import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { INBOX_ENTRY, INBOX_ROUTE } from './routes';

/** The inbox on Android (32-SS5, Milestone 1022, PD-261) is lazy, offline, background-free and token-coloured: pinned by a scan, like the structure, capture and vault boundaries. */

const mobile = path.resolve(__dirname, '../../..');
const read = (relative: string): string => readFileSync(path.join(mobile, relative), 'utf8');
const SCREEN = 'src/screens/savesphere-inbox-screen.tsx';
const modelFiles = readdirSync(__dirname).filter(name => /\.tsx?$/.test(name) && !/\.spec\.tsx?$/.test(name)).map(name => `src/savesphere/inbox-ui/${name}`);
const REPLICA_SIDE = ['src/savesphere/inbox-reads.ts', 'src/savesphere/inbox-triage.ts'];
const ALL = [SCREEN, ...modelFiles, ...REPLICA_SIDE];

describe('the inbox screen', () => {
  it('makes no network call and reaches no Hub, engine, vault or file store: the replica port is the only data path, and the one sync is the foreground trigger (PD-096)', () => {
    const forbidden = /\bfetch\(|XMLHttpRequest|WebSocket|from '[^']*\/(?:hub|sync)\/|sync-engine|\bengine\(\)|vault\/|file-store|expo-secure-store|\blog\(|console\.|BackgroundFetch|expo-background|expo-task-manager|setInterval|AppState/;
    expect(ALL.filter(file => forbidden.test(read(file)))).toEqual([]);
    const screen = read(SCREEN);
    expect(screen.match(/syncNow/g)).toHaveLength(1);
    expect(screen).toMatch(/actions\.syncNow\(\)/);
    for (const file of modelFiles) expect(read(file), file).not.toMatch(/syncNow/);
  });

  it('uses theme tokens only: no hex colour and no raw palette value', () => {
    expect(ALL.filter(file => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(read(file)))).toEqual([]);
  });

  it('has a static route file that sorts before [id] and a stack title, and is entered from the SaveSphere home', () => {
    expect(INBOX_ROUTE).toBe('/savesphere/inbox');
    expect(INBOX_ENTRY.route).toBe(INBOX_ROUTE);
    expect(existsSync(path.join(mobile, 'app/savesphere/inbox.tsx'))).toBe(true);
    expect(read('app/_layout.tsx')).toContain('name="savesphere/inbox"');
    const home = read('src/screens/savesphere-screen.tsx');
    expect(home).toContain('INBOX_ENTRY');
    expect(home).not.toMatch(/savesphere-inbox-screen/);
  });

  it('is lazy: only its route file imports the screen', () => {
    const importers = readdirSync(path.join(mobile, 'app'), { recursive: true }).map(String).filter(file => /\.tsx?$/.test(file) && /savesphere-inbox-screen/.test(read(`app/${file.replace(/\\/g, '/')}`)));
    expect(importers.map(file => file.replace(/\\/g, '/'))).toEqual(['savesphere/inbox.tsx']);
  });

  it('labels every control: no Button without a title, a labelled field for every input, and the suggestions slot is the Hub-only note', () => {
    const screen = read(SCREEN);
    expect(screen).not.toMatch(/<Button(?![^>]*\btitle=)/);
    expect(screen).not.toMatch(/<Field(?![^>]*\blabel=)/);
    expect(screen).toContain('suggestionsSlotView');
    expect(screen).toContain('RefreshControl');
  });

  it('never purges: no purge call anywhere in the inbox files', () => {
    expect(ALL.filter(file => /purge/i.test(read(file).replace(/never purges?|nothing here purges|a purge is the Hub|no purge|Nothing is ever purged/gi, '')))).toEqual([]);
  });
});

describe('the suggestions slot (Milestone 1042)', () => {
  const code = (file: string): string => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');
  it('opens a URL only through the Ask handOff (one openURL, behind handOff), and reaches no Hub client, replica proposals or vault', () => {
    expect(ALL.filter(file => /Linking\.openURL|openURL\(/.test(code(file)))).toEqual([SCREEN]);
    expect(code(SCREEN).match(/openURL/g)).toHaveLength(1);
    expect(code(SCREEN)).toMatch(/handOff\(slot\.plan, url, target => Linking\.openURL\(target\)\)/);
    expect(ALL.filter(file => /api-client|HubClient|saveSphereAiProposals|saveSphereItemProposal|proposal/i.test(code(file)))).toEqual([]);
  });
});

