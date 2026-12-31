import { TestBed } from '@angular/core/testing';
import { HubAdminError, type HubAdminPort } from '../../core/hub/hub-admin.port';
import type { FakeLocalHubScenario } from '../../core/platform/testing/fake-hub';
import { buttonWithText, configureHubTest, createTestPort, settle } from '../settings/sections/hub/testing/hub-test-port';
import { HubUpdateBanner } from './hub-update-banner';

async function mount(scenario: FakeLocalHubScenario, overrides: Partial<HubAdminPort> = {}) {
  const { port } = createTestPort(overrides, { localHub: scenario });
  configureHubTest(port);
  const fixture = TestBed.createComponent(HubUpdateBanner);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  await settle(fixture);
  return { fixture, el: fixture.nativeElement as HTMLElement, port };
}
const byId = (el: HTMLElement, id: string) => el.querySelector(`[data-testid="${id}"]`);

describe('Hub update notice', () => {
  afterEach(() => document.body.replaceChildren());

  it('shows nothing when the Hub is current or not installed', async () => {
    expect(byId((await mount('bootstrapped')).el, 'hub-update-banner')).toBeNull();
    document.body.replaceChildren();
    TestBed.resetTestingModule();
    expect(byId((await mount('not-installed')).el, 'hub-update-banner')).toBeNull();
  });

  it('warns about the disconnect and never updates without the button; one press updates once', async () => {
    const { fixture, el, port } = await mount('update-available');
    expect(byId(el, 'hub-update-banner')?.textContent).toContain('Your Hub is older than the app.');
    expect(byId(el, 'hub-update-banner')?.textContent).toContain('guests, devices and browsers are disconnected');
    expect(port.updateLocalHub).not.toHaveBeenCalled();
    buttonWithText(el, 'Update Hub').click();
    await settle(fixture);
    expect(port.updateLocalHub).toHaveBeenCalledExactlyOnceWith();
    expect(byId(el, 'hub-update-done')?.textContent).toContain('updated from 0.0.1 to 0.0.44');
  });

  it('Later hides it without updating', async () => {
    const { fixture, el, port } = await mount('update-available');
    buttonWithText(el, 'Later').click();
    await settle(fixture);
    expect(byId(el, 'hub-update-banner')).toBeNull();
    expect(port.updateLocalHub).not.toHaveBeenCalled();
  });

  it('keeps the message when the Hub was updated but SaveSphere could not be opened', async () => {
    let updated = false;
    const info = { installed: true, installDir: 'x', found: true, bootstrapped: true, hubVersion: '0.0.1', bundledHubVersion: '0.0.44', updateAvailable: true };
    const { fixture, el } = await mount('update-available', {
      localHubInfo: async () => (updated ? { ...info, hubVersion: '0.0.44', updateAvailable: false } : info),
      updateLocalHub: async () => {
        updated = true;
        throw new HubAdminError('update-storage-failed', 'raw');
      },
    });
    buttonWithText(el, 'Update Hub').click();
    await settle(fixture);
    expect(byId(el, 'hub-update-error')?.textContent).toContain('SaveSphere is unavailable');
    expect(byId(el, 'hub-update-error')?.textContent).toContain('pre-migration\\savesphere');
    expect(byId(el, 'hub-update-banner')?.textContent).not.toContain('older than the app');
  });

  it('reports a failure and keeps the button', async () => {
    const { fixture, el } = await mount('update-available', {
      updateLocalHub: async () => {
        throw new HubAdminError('elevation-cancelled', 'raw');
      },
    });
    buttonWithText(el, 'Update Hub').click();
    await settle(fixture);
    expect(byId(el, 'hub-update-error')?.textContent).toContain('declined');
    expect(buttonWithText(el, 'Update Hub').disabled).toBe(false);
  });
});
