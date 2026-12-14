import { describe, expect, it } from 'vitest';
import { QueryRefusedError, mapViewsError } from './views-errors';
import { DEFAULT_VIEW_KIND, VIEW_KIND_REGISTRY, effectiveKind, isRegisteredKind, selectableKinds } from './view-kinds';
import { rendererFor } from './view-renderers';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';

describe('the view-kind registry', () => {
  it('lists the five kinds the contract knows, each with its own renderer (Milestone 1012 registered board, calendar and gallery)', () => {
    expect(selectableKinds().map((kind) => kind.kind)).toEqual(['table', 'list', 'board', 'calendar', 'gallery']);
    expect(isRegisteredKind('board')).toBe(true);
    expect(isRegisteredKind('timeline')).toBe(false);
    expect(new Set(VIEW_KIND_REGISTRY.map((descriptor) => rendererFor(descriptor.kind))).size).toBe(5);
  });

  it('draws a kind it does not know as the default and says so', () => {
    expect(effectiveKind('timeline' as never)).toEqual({ kind: DEFAULT_VIEW_KIND, fallback: true });
    expect(effectiveKind('board')).toEqual({ kind: 'board', fallback: false });
    expect(effectiveKind('list')).toEqual({ kind: 'list', fallback: false });
    expect(rendererFor('timeline' as never)).toBe(rendererFor(DEFAULT_VIEW_KIND));
    expect(rendererFor('list')).not.toBe(rendererFor('table'));
  });
});

describe('views errors', () => {
  const hubError = (status: number, reason: string, issues?: unknown) => Object.assign(new Error('x'), { name: 'HubApiError', status, code: 'bad', reason, issues });

  it('a refused query carries its closed issues', () => {
    const error = mapViewsError(hubError(400, 'invalid-query', [{ code: 'unknown-property', path: 'group.propertyId', message: 'No such property.' }, { nonsense: true }]));
    expect(error).toBeInstanceOf(QueryRefusedError);
    expect((error as QueryRefusedError).issues).toEqual([{ code: 'unknown-property', path: 'group.propertyId', message: 'No such property.' }]);
    expect(error.reason).toBe('invalid-query');
    // A refusal with no issues is still a refusal.
    expect((mapViewsError(hubError(400, 'invalid-query')) as QueryRefusedError).issues).toEqual([]);
  });

  it('has fixed sentences for the view limits and falls back to the structure sentences', () => {
    expect(mapViewsError(hubError(409, 'limit-exceeded')).message).toContain('200 views');
    expect(mapViewsError(hubError(409, 'limit-exceeded')).kind).toBe('conflict');
    expect(mapViewsError(hubError(409, 'name-taken')).message).toContain('already in use');
    const same = new SaveSphereError('unreachable', 'down');
    expect(mapViewsError(same)).toBe(same);
    expect(mapViewsError(new Error('network')).kind).toBe('unreachable');
  });
});
