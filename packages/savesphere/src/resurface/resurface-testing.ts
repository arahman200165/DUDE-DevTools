import { defaultResurfaceSettings } from './model.js';
import type { ResurfaceInput, ResurfaceItem } from './engine.js';

/** Fixtures for the resurfacing specs (Milestone 1038): a fixed clock, a note builder and an input with every rule's data empty. */
export const NOW = '2026-12-17T15:00:00.000Z';
export const DAY = 86_400_000;
export const daysAgo = (days: number, from: string = NOW): string => new Date(Date.parse(from) - days * DAY).toISOString();

export function item(id: string, extra: Partial<ResurfaceItem> = {}): ResurfaceItem {
  return { id, type: 'note', title: `Title ${id}`, archived: false, trashedAt: null, createdAt: daysAgo(3), updatedAt: daysAgo(3), ...extra };
}

export function input(extra: Partial<ResurfaceInput> = {}): ResurfaceInput {
  return {
    now: NOW, tz: 'UTC', items: [], links: [], reminders: [], cardState: [], tasks: [], journalEntries: [], activity: [], settings: defaultResurfaceSettings(), ...extra,
  };
}

/** A small seeded generator (mulberry32) so a property-style spec is the same on every run. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
