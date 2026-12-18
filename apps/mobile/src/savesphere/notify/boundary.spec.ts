import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** The Android reminder alarms are foreground planning plus a native module that reads local data (32-SS5, Milestone 1040, PD-096, PD-260): pinned by a scan, like the structure and capture boundaries. */
const mobile = path.resolve(__dirname, '../../..');
const read = (relative: string): string => readFileSync(path.join(mobile, relative), 'utf8');
const here = readdirSync(__dirname).filter(name => /\.tsx?$/.test(name) && !/\.spec\.tsx?$/.test(name) && name !== 'alarm-golden.ts').map(name => `src/savesphere/notify/${name}`);
const FILES = [...here, 'src/ui/savesphere-reminder-notifications.tsx'];

describe('reminder alarm sources', () => {
  it('make no network call and reach no Hub, sync engine, vault or file store (the alarms read the local replica only)', () => {
    const forbidden = /\bfetch\(|XMLHttpRequest|WebSocket|from '[^']*\/(?:hub|sync)\/|sync-engine|syncNow|\bengine\(\)|vault\/|file-store|expo-secure-store|\blog\(|console\./;
    expect(FILES.filter(file => forbidden.test(read(file)))).toEqual([]);
  });

  it('use theme tokens only: no hex colour', () => {
    expect(FILES.filter(file => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(read(file)))).toEqual([]);
  });

  it('never read an item title or text: the plan, the native bridge and the settings words have no such field', () => {
    for (const file of ['alarm-plan.ts', 'alarm-native.ts', 'alarm-runtime.ts', 'reminder-notify-model.ts', 'notify-open.ts']) expect(read(`src/savesphere/notify/${file}`), file).not.toMatch(/\btitle\b\s*[:=]|\.title\b|\bbody\b|\bdoc\b/);
  });

  it('are hooked in once from the root layout and the settings screen, and the notification permission is asked only from the settings button', () => {
    expect(read('app/_layout.tsx')).toContain('useReminderAlarms();');
    expect(read('src/screens/savesphere-settings-screen.tsx')).toContain('<SaveSphereReminderNotifications />');
    const requests = [...FILES, 'app/_layout.tsx'].filter(file => /PermissionsAndroid\.request/.test(read(file)));
    expect(requests).toEqual(['src/ui/savesphere-reminder-notifications.tsx']);
  });

  it('the module is autolinked and present', () => {
    expect(existsSync(path.join(mobile, 'modules/dude-devtools-alarms/expo-module.config.json'))).toBe(true);
  });
});
