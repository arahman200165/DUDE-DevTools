import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { HubAdminError } from '../../../../core/hub/hub-admin.port';
import { exportJob, exportPreview } from '../../../../core/savesphere/savesphere-import.spec-helper';
import { PLATFORM_BRIDGE } from '../../../../core/platform/platform-bridge.adapter';
import { SAVESPHERE_VAULT } from '../../../../core/savesphere/savesphere-vault.token';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { createFakeVaultPort, vaultStatus } from '../../../../core/savesphere/testing/fake-vault-port';
import { SaveSphereDudeExportPanel } from './savesphere-dude-export-panel';
import { allById, byId, provideImportAdmin, settle, sleep } from './savesphere-import.spec-helper';

const PASSPHRASE = 'correct horse battery staple';

async function setup(extra: Record<string, unknown> = {}) {
  const admin = provideImportAdmin(extra);
  const fixture = TestBed.createComponent(SaveSphereDudeExportPanel);
  const el = fixture.nativeElement as HTMLElement;
  await settle(fixture);
  return { fixture, el, admin };
}
type Fx = { whenStable(): Promise<unknown>; detectChanges(): void };
const click = async (fixture: Fx, el: HTMLElement, id: string): Promise<void> => { (byId(el, id) as HTMLButtonElement).click(); await settle(fixture); };
function typeInto(el: HTMLElement, id: string, value: string): void {
  const input = byId(el, id) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('DUDE-DevTools export panel', () => {
  it('renders nothing where the port has no export methods', async () => {
    const admin = provideImportAdmin();
    delete (admin as Partial<typeof admin>).previewDudeExport;
    const fixture = TestBed.createComponent(SaveSphereDudeExportPanel);
    await settle(fixture);
    expect(byId(fixture.nativeElement, 'dude-export')).toBeNull();
  });

  it('lists packages with state words and a download link to the route', async () => {
    const { el } = await setup();
    expect(el.textContent).toContain('or one notebook');
    const row = byId(el, 'dude-export-row')!;
    expect(row.querySelector('[data-testid="connection-state"]')?.textContent).toContain('Ready to download');
    const link = byId(row, 'dude-export-download') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/api/v1/savesphere/export/jobs/exp_1/download');
    expect(row.textContent).toContain('SHA-256');
  });

  it('shows no download link while a package is building, and follows it to ready', async () => {
    const running = exportJob({ status: 'running', finishedAt: null, sha256: null, fileName: null });
    const { fixture, el } = await setup({
      listDudeExports: vi.fn(async () => ({ jobs: [running], retainLimit: 5 })),
      getDudeExport: vi.fn(async () => exportJob()),
    });
    expect(byId(el, 'dude-export-download')).toBeNull();
    await sleep(30);
    await settle(fixture);
    expect(byId(el, 'dude-export-download')).not.toBeNull();
    expect(byId(el, 'dude-export-live')?.textContent).toContain('ready to download');
  });

  it('Review only previews: counts, size and "nothing has been written yet"; nothing starts', async () => {
    const { fixture, el, admin } = await setup();
    await click(fixture, el, 'dude-export-review');
    expect(admin.previewDudeExport).toHaveBeenCalledTimes(1);
    expect(admin.previewDudeExport).toHaveBeenCalledWith(undefined);
    expect(admin.startDudeExport).not.toHaveBeenCalled();
    expect(byId(el, 'dude-export-nothing')?.textContent).toContain('Nothing has been written yet');
    expect(byId(el, 'dude-export-count-items')?.textContent).toBe('10');
  });

  it('Build the package sends the preview token once and shows the new job', async () => {
    const { fixture, el, admin } = await setup();
    await click(fixture, el, 'dude-export-review');
    const start = byId(el, 'dude-export-start') as HTMLButtonElement;
    start.click();
    start.click();
    await settle(fixture);
    expect(admin.startDudeExport).toHaveBeenCalledTimes(1);
    expect(admin.startDudeExport).toHaveBeenCalledWith({ confirmToken: 'ctok' });
    expect(byId(el, 'dude-export-preview')).toBeNull();
    expect(allById(el, 'dude-export-row').length).toBeGreaterThanOrEqual(2);
  });

  it('cannot start while another export runs or the retained limit is reached', async () => {
    const { fixture, el } = await setup({ previewDudeExport: vi.fn(async () => exportPreview({ running: true })) });
    await click(fixture, el, 'dude-export-review');
    expect(byId(el, 'dude-export-blocked')?.textContent).toContain('already running');
    expect((byId(el, 'dude-export-start') as HTMLButtonElement).disabled).toBe(true);
  });

  it('with the vault: asks for the choice, a passphrase typed twice, sends it once, and keeps it nowhere', async () => {
    const { fixture, el, admin } = await setup();
    (byId(el, 'dude-export-vault') as HTMLInputElement).click();
    await settle(fixture);
    await click(fixture, el, 'dude-export-review');
    expect(admin.previewDudeExport).toHaveBeenCalledWith({ includeVault: true });
    expect((byId(el, 'dude-export-start') as HTMLButtonElement).disabled).toBe(true);
    typeInto(el, 'dude-export-pass', 'short');
    typeInto(el, 'dude-export-pass2', 'short');
    await settle(fixture);
    expect(byId(el, 'dude-export-pass-problem')?.textContent).toContain('at least 12');
    typeInto(el, 'dude-export-pass', PASSPHRASE);
    typeInto(el, 'dude-export-pass2', 'different passphrase');
    await settle(fixture);
    expect(byId(el, 'dude-export-pass-problem')?.textContent).toContain('not the same');
    typeInto(el, 'dude-export-pass2', PASSPHRASE);
    await settle(fixture);
    expect((byId(el, 'dude-export-start') as HTMLButtonElement).disabled).toBe(false);
    await click(fixture, el, 'dude-export-start');
    expect(admin.startDudeExport).toHaveBeenCalledTimes(1);
    expect(admin.startDudeExport).toHaveBeenCalledWith({ confirmToken: 'ctok', includeVault: true, exportPassphrase: PASSPHRASE });
    // Nowhere afterwards: not in the page, the storage, the console or any other port call.
    expect(el.innerHTML).not.toContain(PASSPHRASE);
    expect(JSON.stringify(Object.fromEntries(Object.entries(localStorage)))).not.toContain(PASSPHRASE);
    expect(JSON.stringify(Object.fromEntries(Object.entries(sessionStorage)))).not.toContain(PASSPHRASE);
    for (const [name, fn] of Object.entries(admin)) {
      if (name === 'startDudeExport' || !vi.isMockFunction(fn)) continue;
      expect(JSON.stringify((fn as ReturnType<typeof vi.fn>).mock.calls)).not.toContain(PASSPHRASE);
    }
  });

  it('refuses the vault choice when the vault is locked and says why', async () => {
    const { fixture, el } = await setup({ previewDudeExport: vi.fn(async () => exportPreview({ vault: { state: 'locked', items: 3, trashed: 0, unlocked: false, included: 0 } })) });
    (byId(el, 'dude-export-vault') as HTMLInputElement).click();
    await settle(fixture);
    await click(fixture, el, 'dude-export-review');
    expect(byId(el, 'dude-export-vault-unavailable')?.textContent).toContain('cannot be included');
    expect((byId(el, 'dude-export-start') as HTMLButtonElement).disabled).toBe(true);
  });

  it('words a refusal by its closed code and a cancelled password prompt as "nothing was exported"', async () => {
    const { fixture, el } = await setup({ startDudeExport: vi.fn(async () => { throw new HubAdminError('step-up-required', 'cancelled'); }) });
    await click(fixture, el, 'dude-export-review');
    await click(fixture, el, 'dude-export-start');
    expect(byId(el, 'dude-export-error')?.textContent).toContain('Nothing was exported');
  });

  it('deletes a package only through the preview', async () => {
    const { fixture, el, admin } = await setup();
    await click(fixture, el, 'dude-export-delete');
    expect(admin.deleteDudeExport).not.toHaveBeenCalled();
    expect(byId(el, 'dude-export-delete-preview')?.textContent).toContain('Nothing has been deleted yet');
    await click(fixture, el, 'dude-export-delete-apply');
    expect(admin.deleteDudeExport).toHaveBeenCalledTimes(1);
    expect(admin.deleteDudeExport).toHaveBeenCalledWith('exp_1');
    expect(allById(el, 'dude-export-row')).toHaveLength(0);
  });
});

describe('DUDE-DevTools export panel, desktop saving and notebooks', () => {
  it('saves through the port instead of a link where the port can', async () => {
    const saveDudeExport = vi.fn(async () => ({ fileName: 'x.tar.gz' }));
    const { el, fixture } = await setup({ saveDudeExport });
    expect(byId(el, 'dude-export-download')).toBeNull();
    await click(fixture, el, 'dude-export-save');
    expect(saveDudeExport).toHaveBeenCalledWith('exp_1', expect.anything());
    expect(el.textContent).toContain('The package was saved.');
  });

  it('offers notebooks once the desktop copy becomes ready after the panel opened', async () => {
    const available = signal(false);
    TestBed.overrideProvider(SAVESPHERE, { useValue: { get available() { return available(); }, listCollections: async () => ({ collections: [{ id: 'n1', kind: 'notebook', name: 'Work', trashedAt: null }] }) } });
    const { fixture, el } = await setup();
    expect(byId(el, 'dude-export-notebook')).toBeNull();
    available.set(true);
    await settle(fixture);
    expect(byId(el, 'dude-export-notebook')).not.toBeNull();
  });

  it('sends the chosen notebook with both the preview and the start, never with the vault', async () => {
    TestBed.overrideProvider(SAVESPHERE, { useValue: { available: true, listCollections: async () => ({ collections: [{ id: 'n1', kind: 'notebook', name: 'Work', trashedAt: null }] }) } });
    const { el, fixture, admin } = await setup();
    const select = byId(el, 'dude-export-notebook') as HTMLSelectElement;
    select.value = 'n1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect((byId(el, 'dude-export-vault') as HTMLInputElement).disabled).toBe(true);
    await click(fixture, el, 'dude-export-review');
    expect(admin.previewDudeExport).toHaveBeenCalledWith({ notebookId: 'n1' });
    await click(fixture, el, 'dude-export-start');
    expect(admin.startDudeExport).toHaveBeenCalledWith({ confirmToken: exportPreview().confirmToken, notebookId: 'n1' });
  });
});

describe('DUDE-DevTools export panel: unlocking the vault for the export', () => {
  const LOCKED = vaultStatus({ state: 'locked', autoLockAt: null });
  const withVault = (unlocked: boolean) => exportPreview({ vault: { state: unlocked ? 'unlocked' : 'locked', items: 3, trashed: 0, unlocked, included: unlocked ? 3 : 0 } });
  const running = () => exportJob({ id: 'exp_2', status: 'running', finishedAt: null, sha256: null, fileName: null });
  const wait = async (fixture: Fx): Promise<void> => { for (let i = 0; i < 3; i++) { await sleep(0); await settle(fixture); } };

  async function webSetup(extra: Record<string, unknown> = {}) {
    let open = false;
    const port = createFakeVaultPort({
      status: vi.fn(async () => (open ? vaultStatus() : LOCKED)),
      unlock: vi.fn(async () => { open = true; return vaultStatus(); }),
      lock: vi.fn(async () => { open = false; return { wasUnlocked: true, status: LOCKED }; }),
    });
    const admin = provideImportAdmin({ previewDudeExport: vi.fn(async () => withVault(open)), ...extra });
    TestBed.overrideProvider(SAVESPHERE_VAULT, { useValue: port });
    const fixture = TestBed.createComponent(SaveSphereDudeExportPanel);
    const el = fixture.nativeElement as HTMLElement;
    await wait(fixture);
    const press = async (id: string): Promise<void> => { await click(fixture, el, id); await wait(fixture); };
    const unlockAndReview = async (): Promise<void> => {
      await press('dude-export-vault');
      await press('vault-unlock-inline-button');
      await press('dude-export-review');
    };
    const build = async (): Promise<void> => {
      typeInto(el, 'dude-export-pass', PASSPHRASE);
      typeInto(el, 'dude-export-pass2', PASSPHRASE);
      await settle(fixture);
      await press('dude-export-start');
    };
    return { fixture, el, admin, port, press, unlockAndReview, build };
  }

  it('unlocks in place, keeps the vault open while the package is built, then locks it', async () => {
    let done = false;
    const { fixture, port, unlockAndReview, build, admin } = await webSetup({
      startDudeExport: vi.fn(async () => running()),
      getDudeExport: vi.fn(async () => (done ? exportJob({ id: 'exp_2' }) : running())),
    });
    await unlockAndReview();
    expect(admin.startDudeExport).not.toHaveBeenCalled();
    await build();
    expect(admin.startDudeExport).toHaveBeenCalledTimes(1);
    expect(port.lock).not.toHaveBeenCalled();
    done = true;
    await sleep(30);
    await wait(fixture);
    expect(port.lock).toHaveBeenCalledTimes(1);
  });

  it('locks on a dropped choice, on a refused start and on leaving', async () => {
    const { fixture, port, press, unlockAndReview, build } = await webSetup({ startDudeExport: vi.fn(async () => { throw new HubAdminError('step-up-required', 'cancelled'); }) });
    await unlockAndReview();
    await press('dude-export-change');
    expect(port.lock).toHaveBeenCalledTimes(1);

    await press('dude-export-review');
    await press('vault-unlock-inline-button');
    await build();
    expect(port.lock).toHaveBeenCalledTimes(2);

    await press('dude-export-review');
    await press('vault-unlock-inline-button');
    fixture.destroy();
    await sleep(0);
    expect(port.lock).toHaveBeenCalledTimes(3);
  });

  it('on a desktop: the password unlocks through the desktop vault, is emptied at once, and leaving locks', async () => {
    let open = false;
    const status = () => ({ state: open ? 'unlocked' : 'locked', unavailableReason: null, lastLock: null, idleTimeoutMs: 300_000, idleRemainingMs: null, tokenRemainingMs: null, retryAfterMs: null });
    const bridge = {
      unlock: vi.fn(async (_params: { password: string }) => { open = true; return { ok: true, result: status() }; }),
      lock: vi.fn(async () => { open = false; return { ok: true, result: status() }; }),
      list: vi.fn(),
    };
    provideImportAdmin({ previewDudeExport: vi.fn(async () => withVault(open)) });
    TestBed.overrideProvider(PLATFORM_BRIDGE, { useValue: { get: () => ({ platform: { isDesktop: true, wasRestoredAfterCrash: false }, savesphereVault: bridge }) } });
    const fixture = TestBed.createComponent(SaveSphereDudeExportPanel);
    const el = fixture.nativeElement as HTMLElement;
    await wait(fixture);
    await click(fixture, el, 'dude-export-vault');
    await wait(fixture);
    const password = byId(el, 'vault-unlock-inline-password') as HTMLInputElement;
    password.value = 'owner password';
    await click(fixture, el, 'vault-unlock-inline-button');
    await wait(fixture);
    expect(bridge.unlock).toHaveBeenCalledWith({ password: 'owner password' });
    expect(password.value).toBe('');
    expect(bridge.list).not.toHaveBeenCalled();
    fixture.destroy();
    await sleep(0);
    expect(bridge.lock).toHaveBeenCalledTimes(1);
  });
});
