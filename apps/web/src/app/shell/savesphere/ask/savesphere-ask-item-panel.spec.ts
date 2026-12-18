import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeHubAdmin, settle, typeInto } from '../../hub/fake-hub-admin.spec-helper';
import { SaveSphereAskItemPanel } from './savesphere-ask-item-panel';
import { ID_A, ID_B, answer } from './testing/ask-fixtures';
import { allById, byId, copilotAdmin, provideAsk } from './testing/ask-spec-setup';

@Component({
  selector: 'app-ask-item-host',
  imports: [SaveSphereAskItemPanel],
  template: `<app-savesphere-ask-item-panel [itemId]="itemId()" [openToken]="token()" />`,
})
class Host {
  readonly itemId = signal(ID_A);
  readonly token = signal<string | null>(null);
}

async function setup(admin: ReturnType<typeof copilotAdmin> | ReturnType<typeof fakeHubAdmin>) {
  TestBed.resetTestingModule();
  provideAsk(admin);
  const fixture = TestBed.createComponent(Host);
  await settle(fixture);
  return { fixture, el: fixture.nativeElement as HTMLElement, host: fixture.componentInstance };
}

describe('SaveSphereAskItemPanel', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is closed and reads nothing until opened; opening reads only the AI settings (not the thread list)', async () => {
    const admin = copilotAdmin();
    const { fixture, el } = await setup(admin);
    expect(byId(el, 'savesphere-ask-item-body')).toBeNull();
    expect(admin.getAiSettings).not.toHaveBeenCalled();
    expect(admin.listCopilotThreads).not.toHaveBeenCalled();
    (byId(el, 'savesphere-ask-item-toggle') as HTMLButtonElement).click();
    await settle(fixture);
    expect(byId(el, 'savesphere-ask-item-body')).not.toBeNull();
    expect(byId(el, 'savesphere-ask-item-toggle')?.getAttribute('aria-expanded')).toBe('true');
    expect(admin.getAiSettings).toHaveBeenCalledTimes(1);
    expect(admin.listCopilotThreads).not.toHaveBeenCalled();
    expect(byId(el, 'ask-only-item')?.textContent).toContain('Only this item and its links');
    expect(byId(el, 'ask-notebook')).toBeNull(); // the filters are fixed in the item panel
  });

  it('asks about the item with the scope "only this item and its links", previews first, and shows the answer with its sources', async () => {
    const admin = copilotAdmin();
    const { fixture, el } = await setup(admin);
    (byId(el, 'savesphere-ask-item-toggle') as HTMLButtonElement).click();
    await settle(fixture);
    typeInto(el, '[data-testid="ask-question"]', 'What is this about?');
    await settle(fixture);
    (byId(el, 'ask-send') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.previewCopilot).toHaveBeenCalledExactlyOnceWith({ question: 'What is this about?', scope: { onlyItemId: ID_A } });
    expect(admin.askCopilot).toHaveBeenCalledExactlyOnceWith({ question: 'What is this about?', scope: { onlyItemId: ID_A } });
    expect(allById(el, 'ask-turn')).toHaveLength(1);
    expect(byId(el, 'savesphere-ask-item-open-page')?.getAttribute('href')).toContain(`item=${ID_A}`);
  });

  it('opens once for a token (Ctrl+K), removes the token from the address and focuses the question', async () => {
    const admin = copilotAdmin();
    const { fixture, el, host } = await setup(admin);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    host.token.set('abc1');
    await settle(fixture);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await settle(fixture);
    expect(byId(el, 'savesphere-ask-item-body')).not.toBeNull();
    expect(navigate).toHaveBeenCalledExactlyOnceWith([], { queryParams: { ask: null }, queryParamsHandling: 'merge', replaceUrl: true });
    expect(document.activeElement).toBe(byId(el, 'ask-question'));
    // Closing and re-rendering with the same token does not reopen it.
    (byId(el, 'savesphere-ask-item-toggle') as HTMLButtonElement).click();
    await settle(fixture);
    host.token.set('abc1');
    await settle(fixture);
    expect(byId(el, 'savesphere-ask-item-body')).toBeNull();
  });

  it('follows the item the page shows: another item starts a fresh scope and an empty thread', async () => {
    const admin = copilotAdmin({ askCopilot: vi.fn(async () => answer()) });
    const { fixture, el, host } = await setup(admin);
    (byId(el, 'savesphere-ask-item-toggle') as HTMLButtonElement).click();
    await settle(fixture);
    typeInto(el, '[data-testid="ask-question"]', 'First?');
    await settle(fixture);
    (byId(el, 'ask-send') as HTMLButtonElement).click();
    await settle(fixture);
    expect(allById(el, 'ask-turn')).toHaveLength(1);
    host.itemId.set(ID_B);
    await settle(fixture);
    expect(allById(el, 'ask-turn')).toHaveLength(0);
    typeInto(el, '[data-testid="ask-question"]', 'Second?');
    await settle(fixture);
    (byId(el, 'ask-send') as HTMLButtonElement).click();
    await settle(fixture);
    expect(admin.askCopilot.mock.calls.at(-1)![0]).toEqual({ question: 'Second?', scope: { onlyItemId: ID_B } });
  });

  it('renders nothing where the app has no Hub owner session (no Copilot members)', async () => {
    const { el } = await setup(fakeHubAdmin());
    expect(byId(el, 'savesphere-ask-item')).toBeNull();
  });
});
