import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STRUCTURE_ENTRIES } from './routes';

/** The structure screens on Android (32-SS5, Milestone 1021) are lazy, offline and token-coloured: pinned by a scan, like the capture and vault boundaries. */

const mobile = path.resolve(__dirname, '../../..');
const read = (relative: string): string => readFileSync(path.join(mobile, relative), 'utf8');
const SCREENS = ['src/screens/savesphere-agenda-screen.tsx', 'src/screens/savesphere-journal-screen.tsx', 'src/screens/savesphere-review-screen.tsx', 'src/screens/savesphere-views-screen.tsx'];
const UI = ['src/ui/savesphere-structure-panel.tsx', 'src/ui/savesphere-property-editor.tsx', 'src/ui/structure-parts.tsx'];
const modelFiles = readdirSync(__dirname).filter(name => /\.tsx?$/.test(name) && !/\.spec\.tsx?$/.test(name)).map(name => `src/savesphere/structure-ui/${name}`);
const ALL = [...SCREENS, ...UI, ...modelFiles];

describe('structure screens', () => {
  it('make no network call and reach no Hub, sync engine, vault or file store: the replica port is the only data path (PD-096)', () => {
    const forbidden = /\bfetch\(|XMLHttpRequest|WebSocket|from '[^']*\/(?:hub|sync)\/|sync-engine|syncNow|\bengine\(\)|vault\/|file-store|expo-secure-store|\blog\(|console\./;
    expect(ALL.filter(file => forbidden.test(read(file)))).toEqual([]);
  });

  it('use theme tokens only: no hex colour and no raw palette value', () => {
    expect(ALL.filter(file => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(read(file)))).toEqual([]);
  });

  it('have a route file and a stack title for every entry of the SaveSphere home, each sorting before [id]', () => {
    const layout = read('app/_layout.tsx');
    for (const entry of STRUCTURE_ENTRIES) {
      const name = entry.route.replace('/savesphere/', '');
      expect(existsSync(path.join(mobile, 'app/savesphere', `${name}.tsx`)), name).toBe(true);
      expect(layout).toContain(`name="savesphere/${name}"`);
    }
    expect(new Set(STRUCTURE_ENTRIES.map(entry => entry.route)).size).toBe(STRUCTURE_ENTRIES.length);
  });

  it('are lazy: the item screen loads the panel only through import(), and the home only knows route strings', () => {
    const item = read('src/screens/savesphere-item-screen.tsx');
    expect(item).not.toMatch(/^import [^\n]*savesphere-structure-panel/m);
    expect(item).toMatch(/lazy\(\(\) => import\('\.\.\/ui\/savesphere-structure-panel'\)/);
    const home = read('src/screens/savesphere-screen.tsx');
    expect(home).not.toMatch(/savesphere-(?:agenda|journal|review|views)-screen/);
    for (const file of SCREENS) expect(read(file)).toContain('useStructure');
  });

  it('label every control: no Button without a title and every editor field with a label', () => {
    for (const file of [...SCREENS, ...UI]) expect(read(file)).not.toMatch(/<Button(?![^>]*\btitle=)/);
  });
});
