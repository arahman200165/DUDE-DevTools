import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import {
  SAVESPHERE_RESURFACE_RULES, SaveSphereResurfaceActionRequest, SaveSphereResurfaceQuery, SaveSphereResurfaceResponse, SaveSphereResurfaceSettings, SaveSphereResurfaceSettingsUpdate,
} from './savesphere-resurface.schema.js';

const id = '01890000-0000-7000-8000-00000000000a';

describe('SaveSphere resurfacing contract (Milestone 1038)', () => {
  it('closes the mode and the action, and rejects unknown fields', () => {
    expect(Value.Check(SaveSphereResurfaceQuery, { mode: 'review' })).toBe(true);
    expect(Value.Check(SaveSphereResurfaceQuery, { mode: 'weekly' })).toBe(false);
    for (const action of ['dismiss', 'snooze', 'never']) expect(Value.Check(SaveSphereResurfaceActionRequest, { action }), action).toBe(true);
    expect(Value.Check(SaveSphereResurfaceActionRequest, { action: 'delete' })).toBe(false);
    expect(Value.Check(SaveSphereResurfaceActionRequest, { action: 'snooze', until: '2026-12-20T00:00:00.000Z', extra: 1 })).toBe(false);
  });

  it('bounds the settings and requires at least one in an update', () => {
    expect(Value.Check(SaveSphereResurfaceSettingsUpdate, { staleDays: 60 })).toBe(true);
    expect(Value.Check(SaveSphereResurfaceSettingsUpdate, {})).toBe(false);
    expect(Value.Check(SaveSphereResurfaceSettingsUpdate, { staleDays: 6 })).toBe(false);
    expect(Value.Check(SaveSphereResurfaceSettingsUpdate, { staleCap: 51 })).toBe(false);
    expect(Value.Check(SaveSphereResurfaceSettingsUpdate, { staleEnabled: 'yes' })).toBe(false);
    expect(Value.Check(SaveSphereResurfaceSettingsUpdate, { unknown: 1 })).toBe(false);
    expect(Value.Check(SaveSphereResurfaceSettings, { remindersEnabled: true })).toBe(false); // a full read has every setting
  });

  it('a response carries closed rules, empty reasons and a re-rank state; the audit event is in the closed list', () => {
    const counts = Object.fromEntries(SAVESPHERE_RESURFACE_RULES.map((rule) => [rule, { matched: 0, shown: 0, cut: 0 }]));
    const base = { mode: 'home', candidates: [{ itemId: id, title: 'T', type: 'note', rule: 'stale', reason: 'Not changed in 45 days', rank: 1 }], emptyReasons: [], counts, rerank: 'off', timeZone: 'UTC', generatedAt: '2026-12-17T00:00:00.000Z' };
    expect(Value.Check(SaveSphereResurfaceResponse, base)).toBe(true);
    expect(Value.Check(SaveSphereResurfaceResponse, { ...base, rerank: 'chat' })).toBe(false);
    expect(Value.Check(SaveSphereResurfaceResponse, { ...base, emptyReasons: ['because'] })).toBe(false);
    expect(Value.Check(SaveSphereResurfaceResponse, { ...base, candidates: [{ ...base.candidates[0], rule: 'invented' }] })).toBe(false);
    expect(HUB_AUDIT_EVENTS).toContain('savesphere.resurface-updated');
  });
});
