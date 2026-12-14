import { describe, expect, it } from 'vitest';
import { coverUrlOf, firstImageAttachment, needsAttachments, selectCover } from './gallery-model';
import { boardGroupChoices, boardGroupOf, calendarSettingsOf, cardProperties, coverPropertyOf, dateChoices, urlChoices, withBoardGroup, withCalendarSettings, withCoverProperty } from './kind-settings';
import { emptyDraft } from './query-builder-model';
import { KIND_CHOICES as choices } from './testing/kind-fixtures';
import { hasKindSettings, selectableKinds } from './view-kinds';
import { applyOverlay, dateRangeGroup, overlaysEqual, unscheduledGroups } from './view-overlay';

describe('where each kind keeps its settings', () => {
  it('lists the properties each kind can use: stored select and checkbox, date and url, never a computed one', () => {
    expect(boardGroupChoices(choices).map((c) => c.id)).toEqual(['status', 'done']);
    expect(dateChoices(choices).map((c) => c.id)).toEqual(['due']);
    expect(urlChoices(choices).map((c) => c.id)).toEqual(['cover', 'link']);
  });

  it('a board keeps its property in the view groupBy, and only a select or checkbox counts', () => {
    const draft = withBoardGroup(emptyDraft(), 'status');
    expect(draft.group).toEqual({ propertyId: 'status' });
    expect(boardGroupOf(draft.group, choices)?.id).toBe('status');
    expect(boardGroupOf({ propertyId: 'due', bucket: 'month' }, choices)).toBeNull();
    expect(boardGroupOf({ propertyId: 'gone' }, choices)).toBeNull();
    expect(boardGroupOf(null, choices)).toBeNull();
    expect(withBoardGroup(draft, '').group).toBeNull();
  });

  it('a calendar keeps its date property and layout in the view groupBy as a date bucket', () => {
    expect(withCalendarSettings(emptyDraft(), 'due', 'week').group).toEqual({ propertyId: 'due', bucket: 'week' });
    expect(withCalendarSettings(emptyDraft(), 'due', 'month').group).toEqual({ propertyId: 'due', bucket: 'month' });
    expect(withCalendarSettings(emptyDraft(), null, 'month').group).toBeNull();
    expect(calendarSettingsOf({ propertyId: 'due', bucket: 'week' }, choices)).toMatchObject({ mode: 'week', property: { id: 'due' } });
    // A day or year bucket is read as a month; a property that is not a date is no calendar property.
    expect(calendarSettingsOf({ propertyId: 'due', bucket: 'year' }, choices).mode).toBe('month');
    expect(calendarSettingsOf({ propertyId: 'status' }, choices).property).toBeNull();
    expect(calendarSettingsOf(null, choices)).toEqual({ property: null, mode: 'month' });
  });

  it('a gallery keeps its cover as the first visible URL property, moved to the front when chosen', () => {
    expect(coverPropertyOf(['points', 'cover', 'link'], choices)?.id).toBe('cover');
    expect(coverPropertyOf(['points'], choices)).toBeNull();
    expect(withCoverProperty(['points', 'link'], choices, 'cover')).toEqual(['cover', 'points', 'link']);
    expect(withCoverProperty(['points', 'cover', 'link'], choices, 'link')).toEqual(['link', 'points', 'cover']);
    expect(withCoverProperty(['cover', 'points'], choices, null)).toEqual(['points']);
    expect(withCoverProperty(['points'], choices, null)).toEqual(['points']);
  });

  it('shows at most three chosen properties on a card, without the one the view is drawn by', () => {
    expect(cardProperties(['status', 'points', 'due', 'cover', 'link'], choices, ['status'], 3).map((c) => c.id)).toEqual(['points', 'due', 'cover']);
    expect(cardProperties(['gone', 'points'], choices, [null, undefined]).map((c) => c.id)).toEqual(['points']);
  });

  it('registers all five kinds, and the three with settings are the ones the builder gives their own control', () => {
    expect(selectableKinds().map((kind) => kind.kind)).toEqual(['table', 'list', 'board', 'calendar', 'gallery']);
    expect((['table', 'list', 'board', 'calendar', 'gallery'] as const).map((kind) => hasKindSettings(kind))).toEqual([false, false, true, true, true]);
  });
});

describe('the overlay on an evaluated query', () => {
  it('ANDs a range onto the view filters, adds the properties the kind needs and can read ungrouped, without changing the draft', () => {
    const draft = { ...emptyDraft(), visibleProperties: ['points'], group: { propertyId: 'due', bucket: 'month' as const }, filters: [{ mode: 'or' as const, conditions: [] }] };
    const overlaid = applyOverlay(draft, { filters: [dateRangeGroup('due', '2026-12-01', '2026-12-31')], alsoVisible: ['due', 'points'], ungrouped: true });
    expect(overlaid.filters).toHaveLength(2);
    expect(overlaid.filters[1]).toEqual({ mode: 'and', conditions: [{ field: 'property', propertyId: 'due', op: 'between', from: '2026-12-01', to: '2026-12-31' }] });
    expect(overlaid.visibleProperties).toEqual(['points', 'due']);
    expect(overlaid.group).toBeNull();
    // The saved shape is untouched.
    expect(draft.filters).toHaveLength(1);
    expect(draft.group).toEqual({ propertyId: 'due', bucket: 'month' });
    expect(draft.visibleProperties).toEqual(['points']);
    expect(applyOverlay(draft, null)).toBe(draft);
  });

  it('the unscheduled query is the items of the property type with no value', () => {
    expect(unscheduledGroups('due', 'builtin:task')).toEqual([
      { mode: 'and', conditions: [{ field: 'property', propertyId: 'due', op: 'empty' }] },
      { mode: 'and', conditions: [{ field: 'type', op: 'type-is', values: ['builtin:task'] }] },
    ]);
    const a = { filters: [dateRangeGroup('due', '2026-12-01', '2026-12-31')], alsoVisible: ['due'], ungrouped: true };
    expect(overlaysEqual(a, structuredClone(a))).toBe(true);
    expect(overlaysEqual(a, { ...a, filters: [dateRangeGroup('due', '2026-12-08', '2027-01-04')] })).toBe(false);
    expect(overlaysEqual(null, a)).toBe(false);
  });
});

describe('the gallery cover', () => {
  const attachment = (name: string, mediaType: string, extra: Record<string, unknown> = {}) => ({ name, mediaType, sha256: name.padEnd(64, '0'), trashedAt: null, ...extra }) as never;

  it('picks the first live raster image and ignores removed ones, SVG and documents', () => {
    const list = [attachment('a.pdf', 'application/pdf'), attachment('b.svg', 'image/svg+xml'), attachment('c.png', 'image/png', { trashedAt: '2026-12-01T00:00:00.000Z' }), attachment('d.jpg', 'image/jpeg'), attachment('e.png', 'image/png')];
    expect(firstImageAttachment(list)?.name).toBe('d.jpg');
    expect(firstImageAttachment([attachment('a.pdf', 'application/pdf')])).toBeNull();
    expect(firstImageAttachment([])).toBeNull();
  });

  it('draws a cover property only when its value is an http or https address', () => {
    expect(coverUrlOf('https://example.com/a.png')).toBe('https://example.com/a.png');
    expect(coverUrlOf(' http://example.com/a.png ')).toBe('http://example.com/a.png');
    expect(coverUrlOf('mailto:a@example.com')).toBeNull();
    expect(coverUrlOf('javascript:alert(1)')).toBeNull();
    expect(coverUrlOf('data:image/png;base64,AAAA')).toBeNull();
    expect(coverUrlOf('not a url')).toBeNull();
    expect(coverUrlOf(null)).toBeNull();
  });

  it('prefers the chosen cover property, then the first image attachment, then nothing', () => {
    const images = [attachment('d.jpg', 'image/jpeg')];
    expect(selectCover({ coverValue: 'https://example.com/a.png', attachments: images })).toEqual({ kind: 'url', url: 'https://example.com/a.png' });
    expect(selectCover({ coverValue: null, attachments: images })).toMatchObject({ kind: 'attachment', name: 'd.jpg' });
    expect(selectCover({ coverValue: 'mailto:x@y.z', attachments: images })).toMatchObject({ kind: 'attachment' });
    expect(selectCover({ coverValue: null, attachments: [] })).toEqual({ kind: 'none' });
    expect(selectCover({ coverValue: null, attachments: null })).toEqual({ kind: 'none' });
    expect(needsAttachments(null)).toBe(true);
    expect(needsAttachments('https://example.com/a.png')).toBe(false);
  });
});
