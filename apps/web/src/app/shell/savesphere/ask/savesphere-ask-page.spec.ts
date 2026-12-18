import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { fakeHubAdmin, settle, typeInto } from '../../hub/fake-hub-admin.spec-helper';
import { SaveSphereAskPage } from './savesphere-ask-page';
import { ID_A, ID_B, ID_OTHER, THREAD_1, answer, cloudPreview, preview, thread } from './testing/ask-fixtures';
import { allById, byId, copilotAdmin, provideAsk } from './testing/ask-spec-setup';

async function setup(admin: ReturnType<typeof copilotAdmin> | ReturnType<typeof fakeHubAdmin>, options: { item?: string } = {}) {
  TestBed.resetTestingModule();
  const library = provideAsk(admin, options);
  const fixture = TestBed.createComponent(SaveSphereAskPage);
  await settle(fixture);
  const el = fixture.nativeElement as HTMLElement;
  const ask = async (question: string): Promise<void> => {
    typeInto(el, '[data-testid="ask-question"]', question);
    await settle(fixture);
    (byId(el, 'ask-send') as HTMLButtonElement).click();
    await settle(fixture);
  };
  return { fixture, el, admin, library, ask };
}

describe('SaveSphereAskPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('explains that the Copilot needs the Hub where the app has no Hub owner session, links to the AI settings and calls nothing', async () => {
    const admin = fakeHubAdmin(); // no Copilot members: the desktop adapter's shape
    const { el } = await setup(admin);
    expect(byId(el, 'ask-needs-hub')?.textContent).toContain('needs your Hub');
    expect(byId(el, 'ask-needs-hub')?.textContent).toContain('chat provider');
    expect(byId(el, 'ask-needs-hub-ai')?.getAttribute('href')).toBe('/savesphere/ai');
    expect(byId(el, 'ask-composer')).toBeNull();
    expect(byId(el, 'ask-threads')).toBeNull();
  });

  it('a local provider: previews, then answers on its own, showing only the passage count; the answer has citations, an Unsupported flag in words and a retrieved-item link', async () => {
    const admin = copilotAdmin({ askCopilot: vi.fn(async () => answer({ answer: `Tomatoes need **full sun**. See [Garden notes](savesphere:item/${ID_A}), [Seeds](savesphere:item/${ID_B}) and [Hidden](savesphere:item/${ID_OTHER}).` })) });
    const { el, ask } = await setup(admin);
    await ask('When do tomatoes fruit?');
    expect(admin.previewCopilot).toHaveBeenCalledExactlyOnceWith({ question: 'When do tomatoes fruit?' });
    expect(admin.askCopilot).toHaveBeenCalledExactlyOnceWith({ question: 'When do tomatoes fruit?' });
    expect(admin.previewCopilot.mock.invocationCallOrder[0]!).toBeLessThan(admin.askCopilot.mock.invocationCallOrder[0]!);
    expect(el.querySelector('[data-testid="ask-disclosure"]')).toBeNull(); // consumed by the answer
    const turn = byId(el, 'ask-turn') as HTMLElement;
    expect(turn.textContent).toContain('When do tomatoes fruit?');
    expect(byId(el, 'ask-origin')?.textContent).toBe('From your notes');
    expect(byId(el, 'ask-turn')?.querySelector('strong')?.textContent).toBe('full sun');
    const links = allById(el, 'ask-item-link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([`/savesphere/${ID_A}`, `/savesphere/${ID_B}`]); // the one not retrieved or cited is plain text
    expect(turn.textContent).toContain('Hidden');
    expect(allById(el, 'ask-citation').map((c) => c.textContent?.trim())).toEqual(['Garden notes']);
    expect(byId(el, 'ask-unsupported-flag')?.textContent).toBe('Unsupported: your notes do not back this claim');
    expect(byId(el, 'ask-unsupported-note')?.textContent).toContain('unsupported');
    expect(byId(el, 'ask-sent')?.textContent).toContain('local provider');
    expect((byId(el, 'ask-question') as HTMLTextAreaElement).value).toBe('');
  });

  it('a cloud provider: shows the items, cost and cap and does NOT send; only the Send click does, and only for that preview', async () => {
    const admin = copilotAdmin({ previewCopilot: vi.fn(async () => cloudPreview()), getAiSettings: vi.fn(async () => (await import('./testing/ask-fixtures')).aiSettings({ copilot: { enabled: true, providerId: 'claude' } })) });
    const { fixture, el, ask } = await setup(admin);
    await ask('Plan my beds');
    expect(admin.previewCopilot).toHaveBeenCalledTimes(1);
    expect(admin.askCopilot).not.toHaveBeenCalled();
    expect(byId(el, 'ask-disclosure-headline')?.textContent).toBe('3 passages from these 2 items will be sent to claude (claude-sonnet-5-5).');
    expect(byId(el, 'ask-disclosure-items')?.textContent).toContain('Garden notes');
    expect(byId(el, 'ask-disclosure-items')?.textContent).toContain('Seed list');
    expect(byId(el, 'ask-disclosure-cost')?.textContent).toBe('Estimated cost: $0.0042');
    expect(byId(el, 'ask-disclosure-cap')?.textContent).toContain('Within your monthly cap');
    expect(byId(el, 'ask-send')?.textContent?.trim()).toBe('Send to claude (claude-sonnet-5-5)');
    expect(byId(el, 'ask-status')?.textContent).toContain('press Send');

    // The keyboard shortcut never sends a cloud question: it moves focus to the Send button instead.
    const box = byId(el, 'ask-question') as HTMLTextAreaElement;
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    await settle(fixture);
    expect(admin.askCopilot).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(byId(el, 'ask-send'));

    (byId(el, 'ask-send') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.previewCopilot).toHaveBeenCalledTimes(1); // the click sent THE preview, it did not make a new one
    expect(admin.askCopilot).toHaveBeenCalledExactlyOnceWith({ question: 'Plan my beds' });
  });

  it('a cloud preview is void once the question or a filter changes: the button asks again instead of sending', async () => {
    const admin = copilotAdmin({ previewCopilot: vi.fn(async () => cloudPreview()) });
    const { fixture, el, ask } = await setup(admin);
    await ask('First question');
    expect(byId(el, 'ask-send')?.textContent).toContain('Send to claude');
    typeInto(el, '[data-testid="ask-question"]', 'A different question');
    await settle(fixture);
    expect(byId(el, 'ask-send')?.textContent?.trim()).toBe('Ask');
    (byId(el, 'ask-send') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.previewCopilot).toHaveBeenCalledTimes(2);
    expect(admin.askCopilot).not.toHaveBeenCalled();
    // A filter change voids it as well.
    const to = byId(el, 'ask-to') as HTMLInputElement;
    to.value = '2026-12-17';
    to.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect(byId(el, 'ask-send')?.textContent?.trim()).toBe('Ask');
    expect(admin.askCopilot).not.toHaveBeenCalled();
  });

  it('Ctrl+Enter asks a local question; the scope filters go into the request', async () => {
    const admin = copilotAdmin();
    const { fixture, el } = await setup(admin);
    const select = byId(el, 'ask-notebook') as HTMLSelectElement;
    select.value = ID_A;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const from = byId(el, 'ask-from') as HTMLInputElement;
    from.value = '2026-12-01';
    from.dispatchEvent(new Event('change', { bubbles: true }));
    typeInto(el, '[data-testid="ask-question"]', 'Scoped?');
    await settle(fixture);
    (byId(el, 'ask-question') as HTMLTextAreaElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    await settle(fixture);
    const sent = admin.askCopilot.mock.calls[0]![0] as { scope: { notebookId: string; dateFrom: string } };
    expect(sent.scope.notebookId).toBe(ID_A);
    expect(new Date(sent.scope.dateFrom).getDate()).toBe(1);
    expect((admin.previewCopilot.mock.calls[0]![0] as { scope: unknown }).scope).toEqual(sent.scope);
  });

  it('starts scoped to one item with ?item=<id>, and can widen to everything', async () => {
    const admin = copilotAdmin();
    const { fixture, el, ask } = await setup(admin, { item: ID_A });
    expect(byId(el, 'ask-only-item')?.textContent).toContain('Only this item and its links');
    await ask('About this?');
    expect(admin.askCopilot.mock.calls[0]![0]).toMatchObject({ scope: { onlyItemId: ID_A } });
    (byId(el, 'ask-only-item-clear') as HTMLButtonElement).click();
    await settle(fixture);
    expect(byId(el, 'ask-only-item')).toBeNull();
  });

  it('renders a hostile answer as text: no element, image or script is created and a javascript: link has no href', async () => {
    const hostile = '<img src=x onerror="window.__pwned=1"> <script>window.__pwned=2</script> [go](javascript:window.__pwned=3) ![p](https://evil.example/p.png) [site](https://evil.example/)';
    const admin = copilotAdmin({ askCopilot: vi.fn(async () => answer({ answer: hostile, claims: [], hasUnsupported: false, source: 'general-knowledge' })) });
    const { el, ask } = await setup(admin);
    await ask('Anything');
    const rendered = byId(el, 'ask-rendered') as HTMLElement;
    expect(rendered.querySelector('img, script, iframe, object')).toBeNull();
    expect(rendered.querySelectorAll('a')).toHaveLength(0);
    expect(rendered.textContent).toContain('<img src=x onerror="window.__pwned=1">');
    expect(rendered.textContent).toContain('[go](javascript:window.__pwned=3)');
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(byId(el, 'ask-origin')?.textContent).toBe('From general knowledge — not from your notes');
  });

  it('shows a refusal from the preview in words with a link to the AI settings and does not ask', async () => {
    const admin = copilotAdmin({ previewCopilot: vi.fn(async () => preview({ egress: null, providerId: null, model: null, refusal: 'no-provider', passageCount: 0, itemCount: 0, items: [] })) });
    const { el, ask } = await setup(admin);
    await ask('Hello?');
    expect(byId(el, 'ask-disclosure-refusal')?.textContent).toContain('No chat provider is chosen');
    expect(byId(el, 'ask-refusal')?.textContent).toContain('No chat provider is chosen');
    expect(byId(el, 'ask-refusal-link')?.getAttribute('href')).toBe('/savesphere/ai');
    expect(admin.askCopilot).not.toHaveBeenCalled();
  });

  it('words a refusal at send time (the cap) and a failure with fixed sentences, never the Hub text', async () => {
    const admin = copilotAdmin({ askCopilot: vi.fn(async () => { throw new HubAdminError('spend-cap', 'SERVER TEXT with $ details'); }) });
    const { fixture, el, ask } = await setup(admin);
    await ask('Too costly?');
    expect(byId(el, 'ask-refusal')?.textContent).toContain('monthly spend cap');
    expect(byId(el, 'ask-refusal')?.textContent).not.toContain('SERVER TEXT');
    expect(byId(el, 'ask-refusal-link')).not.toBeNull();
    admin.askCopilot.mockRejectedValueOnce(new HubAdminError('network', 'ECONNREFUSED 10.0.0.5'));
    (byId(el, 'ask-send') as HTMLButtonElement).click();
    await settle(fixture);
    await settle(fixture);
    expect(byId(el, 'ask-error')?.textContent).toContain('could not be reached');
    expect(byId(el, 'ask-error')?.textContent).not.toContain('10.0.0.5');
  });

  it('a no-sources refusal says to widen the filters or allow general knowledge, and the choice is sent when ticked', async () => {
    const admin = copilotAdmin({ askCopilot: vi.fn(async () => { throw new HubAdminError('no-sources', 'x'); }) });
    const { fixture, el, ask } = await setup(admin);
    await ask('Nothing here');
    expect(byId(el, 'ask-refusal')?.textContent).toContain('Widen the filters');
    const box = byId(el, 'ask-allow-general') as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    (byId(el, 'ask-send') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.askCopilot.mock.calls.at(-1)![0]).toMatchObject({ allowGeneralKnowledge: true });
  });

  it('a thread that is full (50 turns) disables the question box and offers a new thread; a server thread-full does the same', async () => {
    const admin = copilotAdmin({ getCopilotThread: vi.fn(async (id: string) => thread(id, 50)) });
    const { fixture, el } = await setup(admin);
    (allById(el, 'ask-thread-open')[0] as HTMLButtonElement).click();
    await settle(fixture);
    expect(allById(el, 'ask-turn')).toHaveLength(50);
    expect((byId(el, 'ask-question') as HTMLTextAreaElement).disabled).toBe(true);
    expect(byId(el, 'ask-thread-full')?.textContent).toContain('limit of 50 questions');
    expect((byId(el, 'ask-send') as HTMLButtonElement).disabled).toBe(true);
    (byId(el, 'ask-thread-full-new') as HTMLButtonElement).click();
    await settle(fixture);
    expect((byId(el, 'ask-question') as HTMLTextAreaElement).disabled).toBe(false);
    expect(allById(el, 'ask-turn')).toHaveLength(0);

    const full = copilotAdmin({ askCopilot: vi.fn(async () => { throw new HubAdminError('thread-full', 'x'); }) });
    const second = await setup(full);
    await second.ask('One more');
    expect(byId(second.el, 'ask-refusal')?.textContent).toContain('Start a new thread');
    expect(byId(second.el, 'ask-refusal-new')).not.toBeNull();
  });

  it('lists the threads with the limits note, opens one and continues it with its id', async () => {
    const admin = copilotAdmin();
    const { fixture, el, ask } = await setup(admin);
    expect(allById(el, 'ask-thread-row').map((r) => r.querySelector('button')?.textContent?.trim())).toEqual(['About tomatoes', 'Seeds']);
    expect(byId(el, 'ask-limits-note')?.textContent).toContain('50 questions');
    expect(byId(el, 'ask-limits-note')?.textContent).toContain('200 threads');
    (allById(el, 'ask-thread-open')[0] as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.getCopilotThread).toHaveBeenCalledWith(THREAD_1);
    expect(byId(el, 'ask-turn')?.textContent).toContain('Question 1?');
    expect(byId(el, 'ask-thread-title')?.textContent).toBe('About tomatoes');
    await ask('And then?');
    expect(admin.askCopilot.mock.calls[0]![0]).toMatchObject({ threadId: THREAD_1 });
    expect(allById(el, 'ask-turn')).toHaveLength(2); // the stored turn and the new one
  });

  it('deletes one thread with an inline two-step: the first press asks and deletes nothing, the second deletes', async () => {
    const admin = copilotAdmin();
    const { fixture, el } = await setup(admin);
    (allById(el, 'ask-thread-delete')[0] as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.deleteCopilotThread).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Delete this thread for good?');
    (byId(el, 'ask-thread-delete-cancel') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.deleteCopilotThread).not.toHaveBeenCalled();
    (allById(el, 'ask-thread-delete')[0] as HTMLButtonElement).click();
    await settle(fixture);
    (byId(el, 'ask-thread-delete-confirm') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.deleteCopilotThread).toHaveBeenCalledExactlyOnceWith(THREAD_1);
    expect(admin.listCopilotThreads).toHaveBeenCalledTimes(2);
  });

  it('deletes every thread with a two-step that names the count, and a cancelled one deletes nothing', async () => {
    const admin = copilotAdmin();
    const { fixture, el } = await setup(admin);
    expect(byId(el, 'ask-delete-all')?.textContent?.trim()).toBe('Delete all 2 threads…');
    (byId(el, 'ask-delete-all') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.deleteAllCopilotThreads).not.toHaveBeenCalled();
    (byId(el, 'ask-delete-all-cancel') as HTMLButtonElement).click();
    await settle(fixture);
    expect(byId(el, 'ask-delete-all-confirm')).toBeNull();
    (byId(el, 'ask-delete-all') as HTMLButtonElement).click();
    await settle(fixture);
    expect(byId(el, 'ask-delete-all-go')?.textContent?.trim()).toBe('Delete all 2 threads');
    (byId(el, 'ask-delete-all-go') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.deleteAllCopilotThreads).toHaveBeenCalledTimes(1);
  });

  it('says in the page how to set up a provider when the settings show none, and the labels and live regions are in place', async () => {
    const { aiSettings } = await import('./testing/ask-fixtures');
    const admin = copilotAdmin({ getAiSettings: vi.fn(async () => aiSettings({ copilot: { enabled: false } })) });
    const { el } = await setup(admin);
    expect(byId(el, 'ask-setup')?.textContent).toContain('turned off');
    expect(byId(el, 'ask-setup-link')?.getAttribute('href')).toBe('/savesphere/ai');
    expect(el.querySelector('label[for="ask-question"]')).not.toBeNull();
    expect(byId(el, 'ask-status')?.getAttribute('aria-live')).toBe('polite');
    expect(byId(el, 'ask-problem')?.getAttribute('role')).toBe('alert');
    expect(el.querySelector('nav[aria-label="Threads"]')).not.toBeNull();
  });

  it('copies the answer as plain text', async () => {
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
    const admin = copilotAdmin();
    const { fixture, el, ask } = await setup(admin);
    await ask('Copy me');
    (byId(el, 'ask-copy') as HTMLButtonElement).click();
    await settle(fixture);
    expect(write).toHaveBeenCalledTimes(1);
    expect((write.mock.calls as unknown as string[][])[0]![0]).toContain('Tomatoes need full sun.');
    expect(byId(el, 'ask-copy-status')?.textContent).toBe('Answer copied.');
  });
});
