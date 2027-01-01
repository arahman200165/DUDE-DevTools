import { describe, expect, it, vi } from 'vitest';
import type { DesktopStructureHost } from '../desktop-structure';
import { createDesktopReview } from './desktop-review.adapter';

/** Reset scheduling and "Make flashcards" on a desktop (32-SS6, Milestone 1102; Destructive-Action Contract): a preview changes nothing, and an apply carries the preview's token. */
describe('desktop flashcard confirmation boundary', () => {
  function setup() {
    const call = vi.fn(async (op: string, _params: unknown) => (op === 'cards.reset' ? { ok: true, result: { refused: 'stale-plan' } } : { ok: true, result: { confirmToken: 'tok' } }));
    const host: DesktopStructureHost = { available: true, bridge: () => ({ syncNow: vi.fn(async () => undefined) }) as never, owner: () => ({ call }) as never };
    return { call, port: createDesktopReview(host, () => 'UTC') };
  }

  it('a preview only ever asks for a preview', async () => {
    const { call, port } = setup();
    await port.previewReset({ deckId: 'd1' });
    await port.previewMake({ noteId: 'n1', deckId: 'd1' });
    expect(call.mock.calls.map(([op]) => op)).toEqual(['cards.resetPreview', 'cards.makePreview']);
  });

  it('an apply sends the token and a changed plan is refused with its sentence', async () => {
    const { call, port } = setup();
    await expect(port.confirmReset({ deckId: 'd1', confirmToken: 'tok' })).rejects.toMatchObject({ kind: 'conflict', message: expect.stringContaining('nothing was changed') });
    expect(call).toHaveBeenCalledWith('cards.reset', { body: { deckId: 'd1', confirmToken: 'tok' } });
  });
});
