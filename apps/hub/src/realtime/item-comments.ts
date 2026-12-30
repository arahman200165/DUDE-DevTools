declare module 'fastify' {
  interface FastifyInstance { itemComments: ItemComments }
}

/** "This item's comments changed" (32-SS6, Milestone 1073), in memory only: the comment service says so and the realtime and guest presence sockets listen. It carries the item id and nothing else. */
export class ItemComments {
  private readonly listeners = new Set<(itemId: string) => void>();

  emit(itemId: string): void {
    for (const listener of [...this.listeners]) listener(itemId);
  }

  onChange(listener: (itemId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
