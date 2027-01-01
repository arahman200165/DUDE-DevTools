import { HubApiError } from '@dude-devtools/api-client';
import { describe, expect, it, vi } from 'vitest';
import { createAskController } from './ask-controller';
import type { CopilotPort } from './copilot-port';
import { createPanelsController } from './item-panels-controller';

const preview = (egress: 'local' | 'cloud', extra: Record<string, unknown> = {}) => ({
  items: [{ itemId: 'i1', title: 'Note', passages: 1 }], passageCount: 1, itemCount: 1, droppedPassages: 0, excludedNeverCloud: 0, egress, providerId: 'p', model: 'm',
  estimatedCostMicroUsd: 4200, cap: { monthlyCapMicroUsd: 1_000_000, spentMicroUsd: 0, remainingMicroUsd: 1_000_000, allowed: true }, refusal: null, ...extra,
});
const answer = { threadId: 't1', messageId: 'm1', answer: '<b>x</b>', claims: [], source: 'notes', mixed: false, disclosure: { providerId: 'p', passageCount: 1, itemCount: 1, egress: 'cloud' } };

const port = (overrides: Record<string, unknown>): CopilotPort => ({
  preview: vi.fn(async () => preview('cloud')), ask: vi.fn(async () => answer), threads: vi.fn(async () => []), deleteThread: vi.fn(async () => undefined), deleteAllThreads: vi.fn(async () => undefined),
  previewSummary: vi.fn(async () => preview('cloud')), summarize: vi.fn(async () => ({ summary: { id: 's1' } })), deleteSummary: vi.fn(async () => undefined), ...overrides,
}) as unknown as CopilotPort;

describe('the Android Ask send rule', () => {
  it('a cloud question waits for a second press of the same request', async () => {
    const p = port({});
    const c = createAskController(p, { onlyItemId: 'i1' });
    c.setQuestion(' why? ');
    await c.submit();
    expect(p.ask).not.toHaveBeenCalled();
    expect(c.state().preview).toMatchObject({ needsExplicitSend: true, items: ['Note'] });
    c.setQuestion('why not?');
    await c.submit(); // the edit voided the preview: this only previews
    expect(p.ask).not.toHaveBeenCalled();
    await c.submit();
    expect(p.ask).toHaveBeenCalledWith({ question: 'why not?', scope: { onlyItemId: 'i1' } });
    expect(c.state()).toMatchObject({ threadId: 't1', question: '', turns: [{ answer: '<b>x</b>' }] });
  });

  it('a local provider answers at once; a refused preview sends nothing', async () => {
    const local = port({ preview: vi.fn(async () => preview('local')) });
    const a = createAskController(local);
    a.setQuestion('q');
    await a.submit();
    expect(local.ask).toHaveBeenCalledTimes(1);
    const refused = port({ preview: vi.fn(async () => preview('local', { refusal: 'paused' })) });
    const b = createAskController(refused);
    b.setQuestion('q');
    await b.submit();
    await b.submit();
    expect(refused.ask).not.toHaveBeenCalled();
    expect(b.state().preview?.refusal).toContain('paused');
  });

  it('a Hub error becomes a fixed sentence', async () => {
    const c = createAskController(port({ preview: vi.fn(async () => { throw new HubApiError(409, 'conflict', 'secret hub text', 'no-sources'); }) }));
    c.setQuestion('q');
    await c.submit();
    expect(c.state().error).toContain('Nothing in this scope');
    expect(c.state().error).not.toContain('secret');
  });
});

describe('confirmation boundaries', () => {
  it('a thread, and all threads, are deleted only on the second press of the same target', async () => {
    const p = port({});
    const c = createAskController(p);
    await c.remove('t1');
    await c.remove('all');
    c.keep();
    await c.remove('all');
    expect(p.deleteThread).not.toHaveBeenCalled();
    expect(p.deleteAllThreads).not.toHaveBeenCalled();
    await c.remove('all');
    expect(p.deleteAllThreads).toHaveBeenCalledTimes(1);
    await c.remove('t1');
    await c.remove('t1');
    expect(p.deleteThread).toHaveBeenCalledWith('t1');
  });

  it('a summary is sent and deleted only on a second press', async () => {
    const p = port({});
    const c = createPanelsController(p, { kind: 'item', id: 'i1' });
    await c.generate();
    expect(p.summarize).not.toHaveBeenCalled();
    await c.generate();
    expect(c.state().summary).toMatchObject({ id: 's1' });
    await c.remove();
    expect(p.deleteSummary).not.toHaveBeenCalled();
    await c.remove();
    expect(p.deleteSummary).toHaveBeenCalledWith('s1');
    expect(c.state().summary).toBeNull();
  });
});
