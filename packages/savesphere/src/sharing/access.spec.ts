import { describe, expect, it } from 'vitest';
import { ITEM_TYPES } from '../item.js';
import { SHARE_CAPABILITIES } from './capabilities.js';
import type { ShareCapability } from './capabilities.js';
import { can } from './access.js';
import type { ShareAccessContext, ShareAction, ShareGrant, ShareItemFacts } from './access.js';

const NOW = Date.parse('2026-12-29T12:00:00.000Z');
const context: ShareAccessContext = { now: NOW, sharing: { enabled: true, paused: false } };
const note: ShareItemFacts = { type: 'note', trashed: false, vault: false };
const grant = (capabilities: readonly ShareCapability[], over: Partial<ShareGrant> = {}): ShareGrant => ({ shareId: 's', capabilities, expiresAt: null, revokedAt: null, ...over });
const ACTIONS: readonly ShareAction[] = ['read', ...SHARE_CAPABILITIES];
const allowed = (grants: ShareGrant[], item = note, ctx = context): ShareAction[] => ACTIONS.filter((action) => can(grants, action, item, ctx));

describe('can', () => {
  it('denies everything without a grant', () => {
    expect(allowed([])).toEqual([]);
  });

  it('gives reading with any live share and each capability only when held', () => {
    expect(allowed([grant([])])).toEqual(['read']);
    expect(allowed([grant(['comment'])])).toEqual(['read', 'comment']);
    for (const capability of SHARE_CAPABILITIES) expect(allowed([grant([capability])])).toEqual(['read', capability]);
  });

  it('unions the capabilities of several shares and ignores the dead ones', () => {
    expect(allowed([grant(['comment']), grant(['search'])])).toEqual(['read', 'comment', 'search']);
    const dead = [grant(['edit'], { revokedAt: '2026-12-01T00:00:00.000Z' }), grant(['add'], { expiresAt: '2026-12-29T12:00:00.000Z' }), grant(['move'], { expiresAt: 'garbage' })];
    expect(allowed(dead)).toEqual([]);
    expect(allowed([...dead, grant(['comment'], { expiresAt: '2026-12-29T12:00:00.001Z' })])).toEqual(['read', 'comment']);
  });

  it('denies while sharing is off or paused', () => {
    for (const sharing of [{ enabled: false, paused: false }, { enabled: true, paused: true }, { enabled: false, paused: true }]) {
      expect(allowed([grant(SHARE_CAPABILITIES)], note, { now: NOW, sharing })).toEqual([]);
    }
  });

  it('never reaches the vault, journal entries, flashcards or an unknown type', () => {
    const full = [grant(SHARE_CAPABILITIES)];
    expect(allowed(full, { ...note, vault: true })).toEqual([]);
    for (const type of ['journal', 'flashcard', 'secure-note', 'credential', 'id-record', 'copilot-thread', '']) expect(allowed(full, { ...note, type }), type).toEqual([]);
    for (const type of ITEM_TYPES.filter((t) => !['journal', 'flashcard', 'secure-note', 'credential', 'id-record'].includes(t))) expect(allowed(full, { ...note, type }), type).toEqual(ACTIONS);
  });

  it('shows a trashed item only to a holder of trash, to read or restore it', () => {
    const trashed = { ...note, trashed: true };
    expect(allowed([grant(SHARE_CAPABILITIES.filter((c) => c !== 'trash'))], trashed)).toEqual([]);
    expect(allowed([grant(SHARE_CAPABILITIES)], trashed)).toEqual(['read', 'trash']);
    expect(allowed([grant(['edit']), grant(['trash'])], trashed)).toEqual(['read', 'trash']);
  });

  it('refuses an action outside the closed set and facts that do not say "no"', () => {
    expect(can([grant(SHARE_CAPABILITIES)], 'purge' as ShareAction, note, context)).toBe(false);
    expect(can([grant(['purge' as ShareCapability])], 'purge' as ShareAction, note, context)).toBe(false);
    expect(can([grant(SHARE_CAPABILITIES)], 'edit', { type: 'note' } as ShareItemFacts, context)).toBe(false);
  });
});
