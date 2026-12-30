import { SAVESPHERE_PRESENCE_MAX_PEOPLE, SAVESPHERE_PRESENCE_NAME_MAX_LENGTH } from '@dude-devtools/contracts/hub';
import type { SaveSpherePresencePerson } from '@dude-devtools/contracts/hub';

declare module 'fastify' {
  interface FastifyInstance { itemPresence: ItemPresence }
}

/** Someone who can have an item open. `id` only tells people apart inside the Hub: it is never sent. */
export interface PresenceWho {
  readonly kind: 'owner' | 'guest';
  readonly id: string;
  readonly name: string;
}

/** The name others see: what the Hub holds for the person, never an email address (a name that looks like one is replaced). */
export function presenceName(name: string | null | undefined, fallback: string): string {
  const clean = (name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, SAVESPHERE_PRESENCE_NAME_MAX_LENGTH).trim();
  return clean === '' || clean.includes('@') ? fallback : clean;
}

/**
 * Who has each item open (32-SS6, Milestone 1072, PD-275), in memory only. The document sockets and a guest's presence socket `join` for as long as they hold the item; a person counts once however many
 * of those they hold, and listeners hear of an item only when a person appears on it or leaves it.
 */
export class ItemPresence {
  private readonly items = new Map<string, Map<string, { who: PresenceWho; holds: number }>>();
  private readonly listeners = new Set<(itemId: string) => void>();

  /** Returns the leave, safe to call more than once. */
  join(itemId: string, who: PresenceWho): () => void {
    const key = `${who.kind}:${who.id}`;
    let people = this.items.get(itemId);
    if (people === undefined) this.items.set(itemId, (people = new Map()));
    const held = people.get(key);
    if (held === undefined) {
      people.set(key, { who, holds: 1 });
      this.changed(itemId);
    } else held.holds += 1;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      const room = this.items.get(itemId);
      const entry = room?.get(key);
      if (room === undefined || entry === undefined || --entry.holds > 0) return;
      room.delete(key);
      if (room.size === 0) this.items.delete(itemId);
      this.changed(itemId);
    };
  }

  /** Everyone on the item except `viewer`, the owner first. */
  others(itemId: string, viewer: Pick<PresenceWho, 'kind' | 'id'>): SaveSpherePresencePerson[] {
    return [...(this.items.get(itemId)?.values() ?? [])]
      .map((entry) => entry.who)
      .filter((who) => who.kind !== viewer.kind || who.id !== viewer.id)
      .sort((a, b) => Number(b.kind === 'owner') - Number(a.kind === 'owner'))
      .slice(0, SAVESPHERE_PRESENCE_MAX_PEOPLE)
      .map(({ kind, name }) => ({ kind, name }));
  }

  /** Every item somebody has open. */
  occupied(): string[] {
    return [...this.items.keys()];
  }

  onChange(listener: (itemId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(itemId: string): void {
    for (const listener of [...this.listeners]) listener(itemId);
  }
}

/** The one owner: all their sockets are one person. */
export const OWNER_PRESENCE_ID = 'owner';
