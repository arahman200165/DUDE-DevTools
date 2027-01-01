import { SAVESPHERE_COPILOT_REFUSAL_REASONS } from '@dude-devtools/contracts/hub';
import { COPILOT_REFUSAL_CODES } from '../../../core/hub/hub-web-admin.adapter';
import {
  EMPTY_SCOPE, GENERAL_KNOWLEDGE_LABEL, MIXED_LABEL, NOTES_LABEL, THREAD_LIMITS_NOTE, UNSUPPORTED_FLAG, answerView, askPayload, blocksToPlainText, capLine, copilotReadiness, dayEndIso, dayStartIso, deleteAllLabel,
  disclosureView, errorView, formatMicroUsd, isRefusalReason, liveTurnView, plural, previewPayload, questionProblem, refusalView, requestKey, scopeProblem, scopeToPayload, sentLine, storedTurnView, threadFileName, threadMarkdown, threadRows,
} from './ask-view';
import type { AskRequestInput, AskScopeFilters } from './ask-view';
import { ID_A, ID_B, ID_OTHER, aiSettings, answer, cloudPreview, preview, thread, threadSummary } from './testing/ask-fixtures';

const filters = (over: Partial<AskScopeFilters> = {}): AskScopeFilters => ({ ...EMPTY_SCOPE, ...over });
const input = (over: Partial<AskRequestInput> = {}): AskRequestInput => ({ question: '  What do I know?  ', threadId: null, filters: EMPTY_SCOPE, allowGeneralKnowledge: false, ...over });

describe('scope filters to the request', () => {
  it('sends no scope when nothing narrows, and only what is set when something does', () => {
    expect(scopeToPayload(EMPTY_SCOPE)).toBeUndefined();
    expect(previewPayload(input())).toEqual({ question: 'What do I know?' });
    const scope = scopeToPayload(filters({ notebookId: ID_A, collectionId: ID_B, typeId: 'builtin:task', onlyItemId: ID_OTHER }));
    expect(scope).toEqual({ notebookId: ID_A, collectionId: ID_B, typeId: 'builtin:task', onlyItemId: ID_OTHER });
  });

  it('turns the date inputs into the start of the first day and the END of the last day (local time)', () => {
    const from = dayStartIso('2026-12-01') as string;
    const to = dayEndIso('2026-12-17') as string;
    const f = new Date(from);
    const t = new Date(to);
    expect([f.getFullYear(), f.getMonth(), f.getDate(), f.getHours(), f.getMinutes()]).toEqual([2026, 11, 1, 0, 0]);
    expect([t.getFullYear(), t.getMonth(), t.getDate(), t.getHours(), t.getMinutes(), t.getSeconds()]).toEqual([2026, 11, 17, 23, 59, 59]);
    expect(scopeToPayload(filters({ dateFrom: '2026-12-01', dateTo: '2026-12-17' }))).toEqual({ dateFrom: from, dateTo: to });
    expect(scopeToPayload(filters({ dateTo: '2026-12-17' }))).toEqual({ dateTo: to });
  });

  it('drops anything that is not a real id or date instead of sending it, and reports date problems in words', () => {
    expect(scopeToPayload(filters({ notebookId: 'not-an-id', onlyItemId: '../x', dateFrom: '2026-02-31', typeId: 'x'.repeat(81) }))).toBeUndefined();
    expect(dayStartIso('2026-13-01')).toBeNull();
    expect(dayStartIso('12/01/2026')).toBeNull();
    expect(scopeProblem(filters({ dateFrom: '2026-02-31' }))).toContain('"from" date is not a valid');
    expect(scopeProblem(filters({ dateTo: 'soon' }))).toContain('"to" date is not a valid');
    expect(scopeProblem(filters({ dateFrom: '2026-12-17', dateTo: '2026-12-01' }))).toContain('after');
    expect(scopeProblem(filters({ dateFrom: '2026-12-01', dateTo: '2026-12-01' }))).toBeNull();
  });

  it('adds allowGeneralKnowledge to an ask only when chosen, and keys a preview by question, thread, scope and that choice', () => {
    expect(askPayload(input({ allowGeneralKnowledge: true, threadId: ID_A }))).toEqual({ question: 'What do I know?', threadId: ID_A, allowGeneralKnowledge: true });
    expect(askPayload(input())).toEqual({ question: 'What do I know?' });
    const base = requestKey(input());
    expect(requestKey(input({ question: 'What do I know?' }))).toBe(base); // whitespace is not part of the question
    expect(requestKey(input({ question: 'Another?' }))).not.toBe(base);
    expect(requestKey(input({ threadId: ID_A }))).not.toBe(base);
    expect(requestKey(input({ filters: filters({ typeId: 'builtin:note' }) }))).not.toBe(base);
    expect(requestKey(input({ allowGeneralKnowledge: true }))).not.toBe(base);
  });

  it('checks the question length', () => {
    expect(questionProblem('   ')).toBe('Type a question first.');
    expect(questionProblem('a'.repeat(2000))).toBeNull();
    expect(questionProblem('a'.repeat(2001))).toContain('at most 2,000');
  });
});

describe('refusals in plain language', () => {
  it('words every closed reason, and the adapter keeps exactly the contract reasons', () => {
    for (const reason of SAVESPHERE_COPILOT_REFUSAL_REASONS) {
      expect(isRefusalReason(reason), reason).toBe(true);
      expect(refusalView(reason).text.length, reason).toBeGreaterThan(20);
      expect(COPILOT_REFUSAL_CODES.has(reason), reason).toBe(true);
    }
    expect([...COPILOT_REFUSAL_CODES].sort()).toEqual([...SAVESPHERE_COPILOT_REFUSAL_REASONS].sort());
  });

  it('links to the AI settings when the task is off, there is no provider, AI is paused or the cap refuses', () => {
    for (const reason of ['task-disabled', 'no-provider', 'paused', 'spend-cap', 'unsupported-slot']) expect(refusalView(reason), reason).toMatchObject({ action: 'settings', actionLabel: 'Open the AI settings' });
    expect(refusalView('thread-full')).toMatchObject({ action: 'new-thread', actionLabel: 'New thread' });
    expect(refusalView('no-sources').action).toBeNull();
    expect(refusalView('spend-cap').text).toContain('$0.00');
  });

  it('never repeats unknown text from the Hub, and words transport failures with fixed sentences', () => {
    expect(refusalView('<b>boom</b>').text).toBe('The Copilot could not answer. Nothing was changed.');
    expect(errorView('network').text).toContain('could not be reached');
    expect(errorView('conflict').text).toContain('not available on this Hub');
    expect(errorView('weird-code').text).toBe(refusalView('x').text);
    expect(errorView('spend-cap').action).toBe('settings');
  });

  it('reads the AI settings for readiness: off, paused and no-provider each say so; unknown settings let the preview decide', () => {
    expect(copilotReadiness(null)).toEqual({ ready: true, view: null });
    expect(copilotReadiness(aiSettings()).ready).toBe(true);
    expect(copilotReadiness(aiSettings({ copilot: { enabled: false } })).view?.text).toContain('turned off');
    expect(copilotReadiness(aiSettings({ paused: true })).view?.text).toContain('paused');
    expect(copilotReadiness(aiSettings({ copilot: { enabled: true } })).view?.text).toContain('No chat provider');
    expect(copilotReadiness(aiSettings({ copilot: { enabled: true, providerId: 'gone' } })).view?.text).toContain('No chat provider');
  });
});

describe('cost formatting from integer micro-USD', () => {
  it.each([
    [0, '$0.00'], [1, '$0.000001'], [10, '$0.00001'], [4_200, '$0.0042'], [10_000, '$0.01'], [100_000, '$0.10'], [999_999, '$0.999999'], [1_000_000, '$1.00'], [1_500_000, '$1.50'], [12_345_678, '$12.345678'],
    [1_234_000_000, '$1,234.00'], [1_000_000_000_000, '$1,000,000.00'], [Number.MAX_SAFE_INTEGER, '$9,007,199,254.740991'],
  ])('%i micro-USD is %s', (micro, text) => expect(formatMicroUsd(micro)).toBe(text));

  it('reads null, a negative, a fraction, NaN and an unsafe integer as unknown (never a made-up figure)', () => {
    for (const bad of [null, undefined, -1, 0.5, 1.000001, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) expect(formatMicroUsd(bad), String(bad)).toBe('unknown');
  });

  it('says whether a question fits the cap, including the $0 cap', () => {
    expect(capLine({ monthlyCapMicroUsd: 5_000_000, spentMicroUsd: 1_250_000, remainingMicroUsd: 3_750_000, allowed: true })).toBe('Within your monthly cap: $1.25 spent of $5.00, $3.75 left.');
    expect(capLine({ monthlyCapMicroUsd: 5_000_000, spentMicroUsd: 4_999_000, remainingMicroUsd: 1_000, allowed: false })).toBe('This question would go over your monthly cap: $4.999 spent of $5.00, $0.001 left.');
    expect(capLine({ monthlyCapMicroUsd: 0, spentMicroUsd: 0, remainingMicroUsd: 0, allowed: false })).toContain('$0.00, so no cloud question can run');
  });

  it('counts with singular and plural words', () => {
    expect(plural(1, 'passage')).toBe('1 passage');
    expect(plural(1200, 'item')).toBe('1,200 items');
    expect(plural(0, 'more matching passage')).toBe('0 more matching passages');
  });
});

describe('the disclosure before sending', () => {
  it('for a cloud provider names the passages, the items, the provider, the cost and the cap, and needs an explicit send', () => {
    const view = disclosureView(cloudPreview());
    expect(view.headline).toBe('3 passages from these 2 items will be sent to claude (claude-sonnet-5-5).');
    expect(view.items).toEqual([{ itemId: ID_A, title: 'Garden notes', passages: 2 }, { itemId: ID_B, title: 'Seed list', passages: 1 }]);
    expect(view.cost).toBe('Estimated cost: $0.0042');
    expect(view.cap).toBe('Within your monthly cap: $1.00 spent of $5.00, $4.00 left.');
    expect(view).toMatchObject({ egress: 'cloud', canSend: true, needsExplicitSend: true, capOk: true, refusal: null });
  });

  it('for a local provider shows the passage count only: no items, no cost, no cap', () => {
    const view = disclosureView(preview());
    expect(view.headline).toBe('3 passages will go to your local provider ollama (llama3.2). Nothing leaves your machine.');
    expect(view).toMatchObject({ items: [], cost: null, cap: null, needsExplicitSend: false, canSend: true });
  });

  it('cannot be sent over the cap, with no provider or with a refusal, and says why', () => {
    const over = disclosureView(cloudPreview({ cap: { monthlyCapMicroUsd: 1_000, spentMicroUsd: 1_000, remainingMicroUsd: 0, allowed: false }, refusal: 'spend-cap' }));
    expect(over.canSend).toBe(false);
    expect(over.refusal?.action).toBe('settings');
    expect(disclosureView(cloudPreview({ cap: { monthlyCapMicroUsd: 1_000, spentMicroUsd: 1_000, remainingMicroUsd: 0, allowed: false } })).canSend).toBe(false);
    const none = disclosureView(preview({ egress: null, providerId: null, model: null, refusal: 'no-provider', passageCount: 0, itemCount: 0, items: [] }));
    expect(none.headline).toContain('No chat provider is chosen');
    expect(none.canSend).toBe(false);
    expect(disclosureView(preview({ passageCount: 0, itemCount: 0, items: [], refusal: 'no-sources' })).headline).toBe('No passage matches, so no notes will be sent.');
  });

  it('reports a model with no price, items left out and a keyword-only search', () => {
    const view = disclosureView(cloudPreview({ estimatedCostMicroUsd: null, excludedNeverCloud: 1, droppedPassages: 4, degraded: 'vectors-unavailable', retrievalMode: 'fts' }));
    expect(view.cost).toContain('unknown (this model has no price set)');
    expect(view.notes).toEqual([
      '1 item marked "never send to cloud" was left out.',
      '4 more matching passages did not fit and were left out.',
      'The search used keywords only (the meaning index was not usable), so related passages may be missing.',
    ]);
    expect(disclosureView(cloudPreview({ itemCount: 1, passageCount: 1, items: [{ itemId: ID_A, title: '', passages: 1 }] })).items[0]?.title).toBe('Untitled');
  });

  it('words the line under a live answer: local has no cost, cloud shows the actual figure and the estimate', () => {
    expect(sentLine(answer().disclosure)).toBe('3 passages from 2 items went to your local provider ollama (llama3.2).');
    expect(sentLine({ ...answer().disclosure, egress: 'cloud', providerId: 'claude', model: 'm', estimatedCostMicroUsd: 5_000, costMicroUsd: 4_100 })).toBe('3 passages from 2 items were sent to claude (m). Cost $0.0041 (estimated $0.005).');
  });
});

describe('the answer view', () => {
  it('keeps claims with their verified citations and flags an unsupported one with words, not color', () => {
    const view = answerView(answer());
    expect(view.claims).toHaveLength(2);
    expect(view.claims[0]).toMatchObject({ text: 'Tomatoes need full sun.', unsupported: false, flag: null, citations: [{ itemId: ID_A, blockId: 'b1', title: 'Garden notes' }] });
    expect(view.claims[1]).toMatchObject({ unsupported: true, flag: UNSUPPORTED_FLAG, citations: [] });
    expect(UNSUPPORTED_FLAG).toMatch(/^Unsupported:/);
    expect(view.hasUnsupported).toBe(true);
    expect(view.sources).toEqual([{ itemId: ID_A, title: 'Garden notes', claims: 1 }]);
    expect(view).toMatchObject({ origin: 'notes', originLabel: NOTES_LABEL, mixedLabel: null });
  });

  it('labels a general-knowledge answer as not from the notes, and a mixed one as partly so', () => {
    const general = answerView(answer({ source: 'general-knowledge', claims: [], hasUnsupported: false }));
    expect(general.originLabel).toBe('From general knowledge — not from your notes');
    expect(general.originLabel).toBe(GENERAL_KNOWLEDGE_LABEL);
    expect(general.sources).toEqual([]);
    expect(answerView(answer({ mixed: true })).mixedLabel).toBe(MIXED_LABEL);
    expect(answerView(answer({ source: 'general-knowledge', mixed: true, claims: [], hasUnsupported: false })).mixedLabel).toBeNull();
  });

  it('renders markdown as tokens: an item link only to an item the answer used or that was retrieved, other links as plain label text', () => {
    const text = `A [used](savesphere:item/${ID_A}) and [retrieved](savesphere:item/${ID_B}) and [sneaky](savesphere:item/${ID_OTHER}).`;
    const view = answerView(answer({ answer: text }), [ID_B]);
    const links = JSON.stringify(view.blocks).match(/"type":"item-link","itemId":"[0-9a-f-]+"/g);
    expect(links).toEqual([`"type":"item-link","itemId":"${ID_A}"`, `"type":"item-link","itemId":"${ID_B}"`]);
    expect(view.plain).toBe('A used and retrieved and sneaky.');
    // Without the preview's items, the retrieved-only link is demoted too.
    expect(JSON.stringify(answerView(answer({ answer: text })).blocks)).not.toContain(ID_B);
    // A bold or italic wrapper does not hide a demoted link.
    const nested = answerView(answer({ answer: `**[x](savesphere:item/${ID_OTHER})**`, claims: [], hasUnsupported: false }));
    expect(JSON.stringify(nested.blocks)).not.toContain(ID_OTHER);
    expect(nested.plain).toBe('x');
  });

  it('keeps hostile model text as inert text: HTML, an image, a javascript: link and an external URL are never tokens', () => {
    const hostile = '<img src=x onerror="alert(1)"> [click](javascript:alert(1)) ![pixel](https://evil.example/p.png) [site](https://evil.example/) <script>x()</script>';
    const view = answerView(answer({ answer: hostile, claims: [], hasUnsupported: false }));
    const tokens = JSON.stringify(view.blocks);
    expect(tokens).not.toContain('item-link');
    expect(tokens).not.toContain('"href"');
    expect(view.plain).toContain('<img src=x onerror="alert(1)">');
    expect(view.plain).toContain('[click](javascript:alert(1))');
    expect(view.plain).toContain('![pixel](https://evil.example/p.png)');
    expect(view.plain).toContain('<script>x()</script>');
    // Every token is one of the closed text-like kinds.
    const kinds = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === 'object') {
        const type = (value as { type?: string }).type;
        if (type !== undefined) kinds.add(type);
        Object.values(value).forEach(walk);
      }
    };
    walk(view.blocks);
    expect([...kinds].every((k) => ['paragraph', 'text', 'break', 'heading', 'bold', 'italic', 'code', 'list', 'code-block'].includes(k)), [...kinds].join()).toBe(true);
  });

  it('copies lists, headings and code blocks as plain text', () => {
    const view = answerView(answer({ answer: '# Plan\n\n- one\n- two **bold**\n\n3. three\n\n```js\nlet a = 1;\n```', claims: [], hasUnsupported: false }));
    expect(blocksToPlainText(view.blocks)).toBe('Plan\n\n- one\n- two bold\n\n3. three\n\nlet a = 1;');
  });

  it('builds a live turn (with what was sent) and a stored turn (with the count)', () => {
    const live = liveTurnView('Q?', answer(), [ID_B]);
    expect(live).toMatchObject({ id: answer().messageId, question: 'Q?', at: null });
    expect(live.sent).toContain('went to your local provider');
    const stored = storedTurnView(thread().messages[0]!);
    expect(stored).toMatchObject({ question: 'Question 1?', sent: '2 passages from 1 item were used.' });
    expect(stored.answer.claims[0]?.citations[0]?.title).toBe('Garden notes');
    expect(storedTurnView({ ...thread().messages[0]!, source: 'general-knowledge', passageCount: 0, itemCount: 0 }).sent).toBe('No notes were sent.');
  });
});

describe('threads', () => {
  it('lists a title (or a stand-in), the turn count and the date, and marks a full thread', () => {
    const rows = threadRows([threadSummary(ID_A, 'About tomatoes', 3), threadSummary(ID_B, '  ', 50)]);
    expect(rows[0]).toEqual({ id: ID_A, title: 'About tomatoes', meta: '3 questions · 2026-12-17', turns: 3, full: false });
    expect(rows[1]).toMatchObject({ title: 'Untitled thread', full: true });
    expect(threadRows([threadSummary(ID_A, 'x', 1)])[0]?.meta).toBe('1 question · 2026-12-17');
  });

  it('states the limits and names the count on the delete-all button', () => {
    expect(THREAD_LIMITS_NOTE).toContain('50 questions');
    expect(THREAD_LIMITS_NOTE).toContain('200 threads');
    expect(THREAD_LIMITS_NOTE).toContain('never synced or exported');
    expect(deleteAllLabel(1)).toBe('Delete all 1 thread');
    expect(deleteAllLabel(12)).toBe('Delete all 12 threads');
  });
});

describe('thread export', () => {
  it('writes questions, answers and cited titles, and a safe file name', () => {
    const text = threadMarkdown(thread(undefined, 2));
    expect(text).toContain('# About tomatoes');
    expect(text).toContain('## Question 2?');
    expect(text).toContain('Sources:\n\n- Garden notes');
    expect(text).not.toContain(ID_A);
    expect(threadFileName('What: about/tomatoes?')).toBe('thread-what-about-tomatoes.md');
    expect(threadFileName('***')).toBe('thread-untitled.md');
  });
});
