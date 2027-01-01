import type { ReplicaItem } from '../types';

/** The fields the owner's own AI choices pinned on an item (32-SS6, Milestone 1108; PD-287): AI does not change a pinned field. Removing a pin is queued like any edit; pins are set on the Hub. */
export type PinField = 'title' | 'type' | 'tags' | 'destination';
const FIELDS: ReadonlyArray<readonly [PinField, string]> = [['title', 'Title'], ['type', 'Type'], ['tags', 'Tags'], ['destination', 'Notebook']];

export const pinRows = (pins: ReplicaItem['pins']): ReadonlyArray<{ readonly field: PinField; readonly label: string }> =>
  FIELDS.filter(([field]) => pins?.[field] === true).map(([field, label]) => ({ field, label }));
