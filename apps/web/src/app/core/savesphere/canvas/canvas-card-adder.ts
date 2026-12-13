import { Injectable, signal } from '@angular/core';

/** What the palette command and the canvas page agree on: the open canvas offers to add item cards. */
export interface CardAdder {
  /** Opens the "Add item card" picker over the canvas. */
  openPicker(): void;
}

/**
 * Which canvas page, if any, can take item cards right now (32-SS4, Milestone 993, PD-234): the command palette's "Add item card to canvas" is offered only while one has registered. Deliberately tiny and
 * free of the SaveSphere store, so the palette's eager source can inject it without pulling the destination into the main chunk.
 */
@Injectable({ providedIn: 'root' })
export class CanvasCardAdderRegistry {
  private readonly state = signal<CardAdder | null>(null);
  /** The open canvas that can take item cards, or null. */
  readonly adder = this.state.asReadonly();

  /** A canvas page registers itself while it is on screen; returns what to call when it goes. */
  register(adder: CardAdder): () => void {
    this.state.set(adder);
    return () => {
      if (this.state() === adder) this.state.set(null);
    };
  }
}
