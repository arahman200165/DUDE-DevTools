import { instantToZonedWall, zonedDateTimeToInstant } from './task.js';

/**
 * Day comparisons of a query that names a `timeZone` (32-SS6, Milestone 1095). A stored date is a calendar date (its own day, in every zone) or a UTC instant (the day it falls on in the zone). The SQL compiler
 * cannot convert zones, so it compares instants with `startOfZonedDay`; the evaluator converts with `dayInZone`. Both agree across DST.
 */
export const dayInZone = (value: string, timeZone: string): string => (value.length <= 10 ? value : instantToZonedWall(value, timeZone)?.date ?? value.slice(0, 10));

/** The UTC instant at which `day` starts in the zone; `day` itself when it cannot be read. */
export const startOfZonedDay = (day: string, timeZone: string): string => zonedDateTimeToInstant(day, '00:00', timeZone) ?? day;

/** The `now` a relative date resolves against: the zone's calendar date when one is named. */
export const todayOf = (now: string, timeZone: string | undefined): string => (timeZone === undefined ? now : dayInZone(now, timeZone));
