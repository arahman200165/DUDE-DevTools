import { describe, expect, it } from 'vitest';
import { COMMENT_ANCHOR_KINDS, COMMENT_ANCHOR_LIMITS, DEFAULT_SHARING_SETTINGS, GUEST_AI_POLICIES, SHARE_CAPABILITIES, SHARE_TARGET_KINDS, SHARING_LIMITS, TASK_LIST_SOURCES } from '@dude-devtools/savesphere';
import {
  SAVESPHERE_COMMENT_LIMITS, SaveSphereCommentAnchor, SAVESPHERE_GUEST_AI_POLICIES, SAVESPHERE_PUBLIC_LINK_LIMITS, SAVESPHERE_SHARE_CAPABILITIES, SAVESPHERE_SHARE_TARGET_KINDS, SAVESPHERE_SHARING_LIMITS, SAVESPHERE_TASK_LIST_SOURCES,
} from '@dude-devtools/contracts/hub';
import { SETTING_DEFINITIONS, isSyncableSettingKey } from '@dude-devtools/persistence';

/** The contracts and the setting definitions copy the portable sharing rules (neither may import them); a drift fails here. */
describe('sharing contract parity', () => {
  it('has the same closed sets and limits', () => {
    expect([...SAVESPHERE_SHARE_CAPABILITIES]).toEqual([...SHARE_CAPABILITIES]);
    expect([...SAVESPHERE_SHARE_TARGET_KINDS]).toEqual([...SHARE_TARGET_KINDS]);
    expect([...SAVESPHERE_TASK_LIST_SOURCES]).toEqual([...TASK_LIST_SOURCES]);
    expect([...SAVESPHERE_GUEST_AI_POLICIES]).toEqual([...GUEST_AI_POLICIES]);
    for (const [name, value] of Object.entries(SAVESPHERE_SHARING_LIMITS)) expect(SHARING_LIMITS[name as keyof typeof SHARING_LIMITS], name).toBe(value);
  });

  it('has the same public-link bounds', () => {
    for (const [name, value] of Object.entries(SAVESPHERE_PUBLIC_LINK_LIMITS)) expect(SHARING_LIMITS[name as keyof typeof SHARING_LIMITS], name).toBe(value);
  });

  it('has the same comment bounds and anchor kinds', () => {
    expect(SAVESPHERE_COMMENT_LIMITS).toEqual({
      bodyMax: SHARING_LIMITS.commentMaxLength, commentsPerItem: SHARING_LIMITS.commentsPerItem, quoteMax: COMMENT_ANCHOR_LIMITS.quoteMaxChars, positionMax: COMMENT_ANCHOR_LIMITS.positionMaxChars,
      maxQuads: COMMENT_ANCHOR_LIMITS.maxQuads, maxPageIndex: COMMENT_ANCHOR_LIMITS.maxPageIndex, maxCoordinate: COMMENT_ANCHOR_LIMITS.maxCoordinate,
    });
    const kinds = SaveSphereCommentAnchor.anyOf.map((member) => (member.properties.kind as { const: string }).const);
    expect([...new Set(kinds)].sort()).toEqual([...COMMENT_ANCHOR_KINDS].sort());
  });

  it('declares the sharing settings with the portable defaults: sharing is off', () => {
    const defined = Object.fromEntries(SETTING_DEFINITIONS.filter((d) => d.namespace === 'savesphere.sharing').map((d) => [d.name, d.defaultValue]));
    expect(defined).toEqual(DEFAULT_SHARING_SETTINGS);
    expect(defined['enabled']).toBe(false);
  });

  it('keeps the Hub row as the only stored value: the switch is never journaled or synced', () => {
    for (const d of SETTING_DEFINITIONS.filter((d) => d.namespace === 'savesphere.sharing')) {
      expect(d.journal, d.key).toBe(false);
      expect(isSyncableSettingKey(d.namespace, d.name, []), d.key).toBe(false);
    }
  });
});
