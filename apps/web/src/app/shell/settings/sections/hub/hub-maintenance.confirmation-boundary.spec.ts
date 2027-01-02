import { TestBed } from '@angular/core/testing';
import type { DesktopProvisionRequest } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { PLATFORM_BRIDGE } from '../../../../core/platform/platform-bridge.adapter';
import { HubMaintenance } from './hub-maintenance';
import { MAINTENANCE_CONFIRMATION_MS } from './hub-maintenance-state';
import { buttonWithText, configureHubTest, createTestPort, settle, typeInto } from './testing/hub-test-port';

/**
 * Destructive-Action Contract for the Hub maintenance screen (Milestone 1118): removing a backup folder, removing old backups, changing the passphrase,
 * deleting unused files and stopping the Hub are a preview, then a click on the confirm button of the panel that is showing. Nothing else applies them, and
 * an expired confirmation only shows a fresh one.
 */
const APPLIES = ['maint-remove', 'maint-prune', 'maint-passphrase', 'maint-cleanup', 'maint-stop'];
const PHRASE = 'correct horse battery staple';

async function mount() {
  const { port } = createTestPort({}, { localHub: 'bootstrapped' });
  configureHubTest(port);
  TestBed.overrideProvider(PLATFORM_BRIDGE, { useValue: { get: () => undefined } });
  const fixture = TestBed.createComponent(HubMaintenance);
  document.body.appendChild(fixture.nativeElement);
  await settle(fixture);
  const el = fixture.nativeElement as HTMLElement;
  const byId = (id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);
  const click = async (id: string): Promise<void> => {
    (byId(id) ?? buttonWithText(el, id))!.click();
    await settle(fixture);
  };
  const type = async (id: string, value: string): Promise<void> => {
    typeInto(el.querySelector(`#${id}`) as HTMLInputElement, value);
    await settle(fixture);
  };
  const steps = (): DesktopProvisionRequest[] => (port.provisionStep as unknown as { mock: { calls: [DesktopProvisionRequest][] } }).mock.calls.map((c) => c[0]);
  const applied = (): string[] => steps().map((s) => s.step).filter((s) => APPLIES.includes(s));
  return { fixture, el, port, byId, click, type, steps, applied };
}

const CASES = [
  { preview: 'destination-remove', confirm: 'remove-confirm', step: 'maint-remove' },
  { preview: 'destination-prune', confirm: 'prune-confirm', step: 'maint-prune' },
  { preview: 'passphrase-review', confirm: 'passphrase-confirm', step: 'maint-passphrase' },
  { preview: 'cleanup-preview', confirm: 'cleanup-confirm', step: 'maint-cleanup' },
  { preview: 'service-stop', confirm: 'stop-confirm', step: 'maint-stop' },
] as const;

async function opened() {
  const m = await mount();
  await m.click('maintenance-open');
  await m.type('new-passphrase', PHRASE);
  await m.type('new-confirm', PHRASE);
  return m;
}

describe('Hub maintenance confirmation boundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    TestBed.resetTestingModule();
  });

  it('rendering elevates nothing', async () => {
    const m = await mount();
    expect(m.port.provisionOpen).not.toHaveBeenCalled();
    expect(m.steps()).toEqual([]);
  });

  for (const c of CASES) {
    it(`${c.step}: the preview applies nothing, Escape drops it, and only the confirm button applies it, with its own token`, async () => {
      const m = await opened();
      await m.click(c.preview);
      expect(m.applied()).toEqual([]);
      expect(m.byId(c.confirm)).not.toBeNull();
      m.byId('hub-maintenance')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle(m.fixture);
      expect(m.byId(c.confirm)).toBeNull();
      expect(m.applied()).toEqual([]);
      if (c.step === 'maint-passphrase') {
        await m.type('new-passphrase', PHRASE);
        await m.type('new-confirm', PHRASE);
      }
      await m.click(c.preview);
      await m.click(c.confirm);
      expect(m.applied()).toEqual([c.step]);
      expect(m.steps().find((s) => s.step === c.step)).toHaveProperty('confirmToken');
    });

    it(`${c.step}: a confirmation older than 60 seconds is not sent; a fresh preview waits for another click`, async () => {
      const m = await opened();
      await m.click(c.preview);
      const later = Date.now() + MAINTENANCE_CONFIRMATION_MS + 1;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      await m.click(c.confirm);
      expect(m.applied()).toEqual([]);
      expect(m.byId(c.confirm)).not.toBeNull();
      expect(m.byId('maintenance-notice')!.textContent).toContain('nothing changed');
    });
  }

  it('clears the passphrase once it is sent', async () => {
    const m = await opened();
    await m.click('passphrase-review');
    await m.click('passphrase-confirm');
    expect((m.el.querySelector('#new-passphrase') as HTMLInputElement).value).toBe('');
    expect(m.el.textContent).not.toContain(PHRASE);
  });
});
