import { SAVESPHERE_STRUCTURE_ID_PATTERN, SAVESPHERE_STRUCTURE_LIMITS, SAVESPHERE_VIEW_SOURCE_KINDS } from '@dude-devtools/contracts/hub';
import type { ViewQuery, ViewSource } from '@dude-devtools/savesphere';

/**
 * The closed shape of what a stored view or saved search hands to a route (32-SS5, Milestone 1014). The services always write the canonical form, so a read of a row they wrote changes nothing; a row damaged
 * behind them (a hand edit, a future writer, a restore from a damaged file) would otherwise fail the strict RESPONSE schema and turn every read of the whole list into a 500. These keep only what the contract
 * allows: a string text, at most 10 filter groups and 5 sorts that are plain objects, a structure-ID `groupBy`, a source of a known kind with a structure-ID, and at most 64 structure-ID property references.
 */
const ID = new RegExp(SAVESPHERE_STRUCTURE_ID_PATTERN);
const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

export function sanitizeStoredQuery(raw: unknown): ViewQuery {
  const out: ViewQuery = {};
  if (!isPlain(raw)) return out;
  if (typeof raw.text === 'string') out.text = raw.text.slice(0, 1000);
  if (Array.isArray(raw.filters)) out.filters = raw.filters.filter(isPlain).slice(0, SAVESPHERE_STRUCTURE_LIMITS.viewFilterGroupsMax);
  if (Array.isArray(raw.sorts)) out.sorts = raw.sorts.filter(isPlain).slice(0, SAVESPHERE_STRUCTURE_LIMITS.viewSortsMax);
  if (raw.groupBy === null || isId(raw.groupBy)) out.groupBy = raw.groupBy;
  return out;
}

export function sanitizeStoredSource(raw: unknown): ViewSource {
  if (!isPlain(raw) || !(SAVESPHERE_VIEW_SOURCE_KINDS as readonly unknown[]).includes(raw.kind)) return { kind: 'all' };
  return isId(raw.id) ? { kind: raw.kind as ViewSource['kind'], id: raw.id } : { kind: raw.kind as ViewSource['kind'] };
}

export function sanitizeStoredVisible(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter(isId).slice(0, SAVESPHERE_STRUCTURE_LIMITS.viewVisiblePropertiesMax) : [];
}
