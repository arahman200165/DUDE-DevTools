import { afterEach, describe, expect, it } from 'vitest';
import { SaveSphereError } from '../context.js';
import { OWNER } from '../notes-fixture.js';
import { openFrameworkFixture } from './framework-fixture.js';
import type { FrameworkFixture } from './framework-fixture.js';
import { DEFAULT_RECOGNITION_SETTINGS, RECOGNITION_SETTINGS_ROW, readRecognitionSettings } from './recognition-settings.js';

const open: FrameworkFixture[] = [];
const start = (): FrameworkFixture => { const h = openFrameworkFixture(); open.push(h); return h; };
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

describe('the owner recognition settings (Milestone 983, PD-235)', () => {
  it('read as the documented defaults until the owner changes something', () => {
    const h = start();
    expect(h.framework.settings()).toEqual({ language: 'en', confidenceThreshold: 0.6, cloudProvider: 'none', cloudMonthlyPageCap: 0 });
    expect(DEFAULT_RECOGNITION_SETTINGS).toEqual(h.framework.settings());
  });

  it('a partial update changes only the named settings, persists them and audits settings-changed with names and values only', () => {
    const h = start();
    const next = h.framework.updateSettings({ confidenceThreshold: 0.75, cloudMonthlyPageCap: 40 }, OWNER);
    expect(next).toEqual({ language: 'en', confidenceThreshold: 0.75, cloudProvider: 'none', cloudMonthlyPageCap: 40 });
    expect(readRecognitionSettings(h.fx.db)).toEqual(next);
    const rows = h.auditEvents().filter((e) => e.event === 'savesphere.settings-changed');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toEqual({ setting: 'recognition', confidenceThreshold: 0.75, cloudMonthlyPageCap: 40 });
  });

  it('refuses an unknown setting, an empty body, an out-of-range value and a cloud provider that does not exist, changing nothing', () => {
    const h = start();
    for (const bad of [null, [], 'x', {}, { nope: 1 }, { confidenceThreshold: 0.99 }, { confidenceThreshold: '0.5' }, { language: 'fr' }, { cloudProvider: 'openai' }, { cloudMonthlyPageCap: -1 }, { cloudMonthlyPageCap: 1.5 }, { cloudMonthlyPageCap: 1_000_000 }]) {
      expect(() => h.framework.updateSettings(bad, OWNER), JSON.stringify(bad)).toThrow(SaveSphereError);
    }
    expect(h.framework.settings()).toEqual(DEFAULT_RECOGNITION_SETTINGS);
    expect(h.auditEvents().filter((e) => e.event === 'savesphere.settings-changed')).toEqual([]);
  });

  it('reads a damaged stored row as the defaults and a permissive-looking stored provider as none', () => {
    const h = start();
    h.fx.db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?)').run(RECOGNITION_SETTINGS_ROW, '{"cloudProvider":"openai","confidenceThreshold":9,"cloudMonthlyPageCap":"lots"}', 't');
    expect(h.framework.settings()).toEqual(DEFAULT_RECOGNITION_SETTINGS);
    h.fx.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('[1,2]', RECOGNITION_SETTINGS_ROW);
    expect(h.framework.settings()).toEqual(DEFAULT_RECOGNITION_SETTINGS);
  });
});
