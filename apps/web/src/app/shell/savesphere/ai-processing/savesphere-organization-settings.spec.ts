import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import type { SaveSphereAiSettings } from '@dude-devtools/contracts/hub';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { fakeHubAdmin, settle } from '../../hub/fake-hub-admin.spec-helper';
import { SaveSphereOrganizationSettings } from './savesphere-organization-settings';

const byId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);

const SETTINGS = { tasks: {}, providers: [], monthlyCapMicroUsd: 0, autoApplyThreshold: 0.85, paused: false, organizeAutoFields: [], warnings: [] } as unknown as SaveSphereAiSettings;

async function setup(extra: Record<string, unknown> = {}) {
  const admin = Object.assign(fakeHubAdmin(), {
    getAiSettings: vi.fn(async () => SETTINGS),
    updateAiSettings: vi.fn(async (update: Partial<SaveSphereAiSettings>) => ({ ...SETTINGS, ...update }) as SaveSphereAiSettings),
    ...extra,
  });
  TestBed.configureTestingModule({ providers: [{ provide: HUB_ADMIN, useValue: admin }] });
  const fixture = TestBed.createComponent(SaveSphereOrganizationSettings);
  await settle(fixture);
  return { fixture, el: fixture.nativeElement as HTMLElement, admin };
}

describe('SaveSphereOrganizationSettings', () => {
  it('shows every automatic field off by default with the warning, no links choice and the default threshold', async () => {
    const { el } = await setup();
    for (const kind of ['title', 'type_id', 'tags', 'notebook', 'properties']) expect((byId(el, `ai-organization-auto-${kind}`) as HTMLInputElement).checked).toBe(false);
    expect(byId(el, 'ai-organization-auto-links')).toBeNull();
    expect(byId(el, 'ai-organization-warning')?.textContent).toBe('Applied only to inbox items you have not edited, above the threshold.');
    expect(byId(el, 'ai-organization-threshold-value')?.textContent).toBe('85%');
    expect((byId(el, 'ai-organization-threshold') as HTMLInputElement).min).toBe('0.5');
    expect((byId(el, 'ai-organization-threshold') as HTMLInputElement).max).toBe('0.99');
  });

  it('saves the whole set of automatic fields through the settings update when one is ticked', async () => {
    const { el, fixture, admin } = await setup();
    byId(el, 'ai-organization-auto-tags')!.click();
    await settle(fixture);
    expect(admin.updateAiSettings).toHaveBeenCalledExactlyOnceWith({ organizeAutoFields: ['tags'] });
    byId(el, 'ai-organization-auto-title')!.click();
    await settle(fixture);
    expect(admin.updateAiSettings).toHaveBeenLastCalledWith({ organizeAutoFields: ['title', 'tags'] });
  });

  it('saves the threshold when the slider is released, clamped to the Hub\'s range', async () => {
    const { el, fixture, admin } = await setup();
    const slider = byId(el, 'ai-organization-threshold') as HTMLInputElement;
    slider.value = '0.9';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(fixture);
    expect(admin.updateAiSettings).not.toHaveBeenCalled();
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect(admin.updateAiSettings).toHaveBeenCalledExactlyOnceWith({ autoApplyThreshold: 0.9 });
    expect(byId(el, 'ai-organization-threshold-value')?.textContent).toBe('90%');
  });

  it('shows a failed save in words and renders nothing where the host cannot reach the settings', async () => {
    const { el, fixture } = await setup({ updateAiSettings: vi.fn(async () => { throw new Error('no'); }) });
    byId(el, 'ai-organization-auto-tags')!.click();
    await settle(fixture);
    expect(byId(el, 'ai-organization-error')).not.toBeNull();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: HUB_ADMIN, useValue: fakeHubAdmin() }] });
    const none = TestBed.createComponent(SaveSphereOrganizationSettings);
    await settle(none);
    expect(byId(none.nativeElement, 'ai-organization-settings')).toBeNull();
  });
});
