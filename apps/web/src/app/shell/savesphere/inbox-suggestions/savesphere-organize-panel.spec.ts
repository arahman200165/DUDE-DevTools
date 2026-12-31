import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { fakeHubAdmin, settle } from '../../hub/fake-hub-admin.spec-helper';
import { SaveSphereOrganizePanel } from './savesphere-organize-panel';

const byId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);

async function setup(extra: Record<string, unknown> = {}, inputs: Record<string, unknown> = {}) {
  const admin = Object.assign(fakeHubAdmin(), {
    getItemProposal: vi.fn(async () => ({ proposal: null })),
    getItemNearDuplicates: vi.fn(async (itemId: string) => ({ itemId, duplicates: [], mergeHint: { flow: 'merge-by-hand' as const, copy: 'c' } })),
    organizeItem: vi.fn(async (itemId: string) => ({ itemId, queued: true })),
    setItemPins: vi.fn(async (itemId: string, body: { pins: object }) => ({ itemId, pins: body.pins, revision: 3 })),
    removeItemPin: vi.fn(async (itemId: string) => ({ itemId, pins: { title: true as const }, revision: 4 })),
    ...extra,
  });
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: HUB_ADMIN, useValue: admin }] });
  const fixture = TestBed.createComponent(SaveSphereOrganizePanel);
  fixture.componentRef.setInput('itemId', 'item-1');
  for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
  await settle(fixture);
  return { fixture, el: fixture.nativeElement as HTMLElement, admin };
}

describe('SaveSphereOrganizePanel', () => {
  it('"Organize with AI" only queues a proposal and says so', async () => {
    const { el, fixture, admin } = await setup();
    byId(el, 'savesphere-organize-button')!.click();
    await settle(fixture);
    expect(admin.organizeItem).toHaveBeenCalledExactlyOnceWith('item-1');
    expect(byId(el, 'savesphere-organize-notice')?.textContent).toContain('nothing changes until you accept');
  });

  it.each([
    ['task-disabled', 'turned off', 'AI settings'],
    ['paused', 'paused', 'Processing'],
    ['engine-missing', 'No provider is configured', 'AI settings'],
  ] as const)('says why nothing was queued (%s) and links to where to fix it', async (reason, words, link) => {
    const { el, fixture } = await setup({ organizeItem: vi.fn(async (itemId: string) => ({ itemId, queued: false, reason })) });
    byId(el, 'savesphere-organize-button')!.click();
    await settle(fixture);
    expect(byId(el, 'savesphere-organize-notice')?.textContent).toContain(words);
    expect(byId(el, 'savesphere-organize-link')?.textContent).toContain(link);
  });

  it('pins one field at a time with the explanation, and takes one pin off', async () => {
    const { el, fixture, admin } = await setup({}, { pins: { tags: true } });
    expect(el.textContent).toContain('AI will not change this.');
    const tags = byId(el, 'savesphere-pin-tags') as HTMLInputElement;
    expect(tags.checked).toBe(true);
    expect(tags.disabled).toBe(false);
    const title = byId(el, 'savesphere-pin-title') as HTMLInputElement;
    title.click();
    await settle(fixture);
    expect(admin.setItemPins).toHaveBeenCalledExactlyOnceWith('item-1', { pins: { tags: true, title: true } });
    expect(title.checked).toBe(true);
    tags.click();
    await settle(fixture);
    expect(admin.removeItemPin).toHaveBeenCalledExactlyOnceWith('item-1', 'tags');
    expect(tags.checked).toBe(false);
  });

  it('a failed pin puts the toggle back off and says why', async () => {
    const { el, fixture } = await setup({ setItemPins: vi.fn(async () => { throw new Error('boom'); }) });
    const title = byId(el, 'savesphere-pin-title') as HTMLInputElement;
    title.click();
    await settle(fixture);
    expect(title.checked).toBe(false);
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('runs once for an open token (Ctrl+K) and not again for the same token', async () => {
    const { fixture, admin } = await setup({}, { openToken: 'abc' });
    expect(admin.organizeItem).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('openToken', 'abc');
    await settle(fixture);
    expect(admin.organizeItem).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('openToken', 'abd');
    await settle(fixture);
    expect(admin.organizeItem).toHaveBeenCalledTimes(2);
  });

  it('renders nothing where the host has no organization route', async () => {
    const admin = fakeHubAdmin();
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: HUB_ADMIN, useValue: admin }] });
    const fixture = TestBed.createComponent(SaveSphereOrganizePanel);
    fixture.componentRef.setInput('itemId', 'item-1');
    await settle(fixture);
    expect(byId(fixture.nativeElement, 'savesphere-organize')).toBeNull();
  });
});
