import { describe, expect, it, vi } from 'vitest';
import { createDesktopSaveSphereCopilot } from './desktop-savesphere-copilot';

const setup = (answer: unknown) => {
  const owner = { call: vi.fn(async () => answer as never), stepUp: vi.fn() };
  const changed = vi.fn(async () => undefined);
  return { owner, changed, port: createDesktopSaveSphereCopilot({ owner: () => owner as never, changed }) };
};

describe('the desktop Copilot and suggestions over the owner bridge', () => {
  it('names the op and its parameters, and syncs only after a change to an item', async () => {
    const { port, owner, changed } = setup({ ok: true, result: {} });
    await port.deleteAllCopilotThreads!();
    await port.getItemProposal!('i1');
    expect(changed).not.toHaveBeenCalled();
    await port.acceptProposal!('p1');
    await port.removeItemPin!('i1', 'title');
    expect(changed).toHaveBeenCalledTimes(2);
    expect(owner.call.mock.calls).toEqual([
      ['copilot.deleteAllThreads', { confirm: true }], ['suggestions.get', { id: 'i1' }], ['suggestions.accept', { id: 'p1', body: {} }], ['pins.remove', { itemId: 'i1', field: 'title' }],
    ]);
  });

  it('turns a refusal into its closed code and a bridge failure into the code the panels word', async () => {
    await expect(setup({ ok: true, result: { refused: 'spend-cap' } }).port.askCopilot!({ question: 'q' })).rejects.toMatchObject({ code: 'spend-cap' });
    const stale = setup({ ok: true, result: { refused: 'stale-proposal' } });
    await expect(stale.port.acceptProposal!('p1')).rejects.toMatchObject({ code: 'stale-proposal' });
    expect(stale.changed).not.toHaveBeenCalled();
    for (const [code, expected] of [['signed-out', 'unauthorized'], ['session-expired', 'unauthorized'], ['offline', 'network'], ['rate-limited', 'rate-limited']]) {
      await expect(setup({ ok: false, error: { code, message: 'fixed' } }).port.listCopilotThreads!()).rejects.toMatchObject({ code: expected, message: 'fixed' });
    }
  });
});
