import { describe, expect, it } from 'vitest';
import { ItemPresence, presenceName } from './item-presence.js';

const OWNER = { kind: 'owner' as const, id: 'owner', name: 'Sam' };
const ANA = { kind: 'guest' as const, id: 'g1', name: 'Ana' };

describe('ItemPresence', () => {
  it('counts a person once, tells of arrivals and departures only, and never sends the viewer or an id', () => {
    const presence = new ItemPresence();
    const changes: string[] = [];
    presence.onChange((itemId) => changes.push(itemId));
    const leaveAna = presence.join('i1', ANA);
    const leaveAgain = presence.join('i1', ANA);
    presence.join('i1', OWNER);
    expect(changes).toEqual(['i1', 'i1']);
    expect(presence.others('i1', OWNER)).toEqual([{ kind: 'guest', name: 'Ana' }]);
    expect(presence.others('i1', ANA)).toEqual([{ kind: 'owner', name: 'Sam' }]);
    expect(presence.others('i1', { kind: 'guest', id: 'g2' }).map((p) => p.name)).toEqual(['Sam', 'Ana']);
    expect(presence.others('i2', OWNER)).toEqual([]);
    leaveAna();
    leaveAna();
    expect(changes).toHaveLength(2);
    leaveAgain();
    expect(changes).toHaveLength(3);
    expect(presence.others('i1', OWNER)).toEqual([]);
    expect(presence.occupied()).toEqual(['i1']);
  });

  it('never gives an email address as a name', () => {
    expect(presenceName('ana@example.com', 'Guest')).toBe('Guest');
    expect(presenceName('  ', 'Guest')).toBe('Guest');
    expect(presenceName(undefined, 'Owner')).toBe('Owner');
    expect(presenceName(' Ana\n', 'Guest')).toBe('Ana');
  });
});
