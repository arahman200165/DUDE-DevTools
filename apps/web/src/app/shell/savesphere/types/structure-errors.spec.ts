import { describe, expect, it } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { STRUCTURE_REASON_MESSAGES, mapStructureError } from './structure-errors';

const hub = (status: number, reason?: string, code = 'conflict') => ({ name: 'HubApiError', status, code, reason, message: 'Hub says something with a Secret Name' });

describe('mapStructureError', () => {
  it('gives a fixed sentence for the structure reasons and keeps the kind', () => {
    const taken = mapStructureError(hub(409, 'name-taken'));
    expect(taken).toBeInstanceOf(SaveSphereError);
    expect(taken.kind).toBe('conflict');
    expect(taken.reason).toBe('name-taken');
    expect(taken.message).toBe(STRUCTURE_REASON_MESSAGES['name-taken']);
    expect(mapStructureError(hub(409, 'type-has-items')).message).toMatch(/Move them to another type first/);
    expect(mapStructureError(hub(400, 'invalid-formula', 'bad-request')).kind).toBe('rejected');
  });

  it('never repeats Hub text in a sentence', () => {
    for (const reason of Object.keys(STRUCTURE_REASON_MESSAGES)) expect(mapStructureError(hub(409, reason)).message).not.toContain('Secret Name');
  });

  it('reads a spent or expired confirmation on the apply step only', () => {
    const forbidden = { name: 'HubApiError', status: 403, code: 'forbidden', message: 'no' };
    expect(mapStructureError(forbidden, 'apply').reason).toBe('confirmation-required');
    expect(mapStructureError(forbidden, 'read').reason).toBeUndefined();
  });

  it('keeps an outage an outage', () => {
    expect(mapStructureError(new TypeError('failed to fetch')).kind).toBe('unreachable');
  });
});
