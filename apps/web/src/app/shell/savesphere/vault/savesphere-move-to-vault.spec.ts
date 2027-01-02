import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { SaveSphereCacheService } from '../../../core/savesphere/savesphere-cache.service';
import { SAVESPHERE_VAULT } from '../../../core/savesphere/savesphere-vault.token';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { createFakeVaultPort, vaultStatus } from '../../../core/savesphere/testing/fake-vault-port';
import { SaveSphereMoveToVault } from './savesphere-move-to-vault';

describe('Move to vault: the confirmation boundary', () => {
  it('previews first, moves only after the acknowledgement and then clears the read cache', async () => {
    const port = createFakeVaultPort();
    const cache = { clearNow: vi.fn(async () => undefined) };
    const store = { forgetItem: vi.fn() };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_VAULT, useValue: port }, { provide: SaveSphereCacheService, useValue: cache }, { provide: SaveSphereStore, useValue: store }] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(SaveSphereMoveToVault);
    fixture.componentRef.setInput('itemId', 'item-1');
    const el = fixture.nativeElement as HTMLElement;
    const byId = (id: string): HTMLElement => el.querySelector(`[data-testid="${id}"]`) as HTMLElement;
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    expect(port.previewMove).not.toHaveBeenCalled();

    byId('savesphere-move-preview').click();
    await settle();
    expect(port.move).not.toHaveBeenCalled();
    // The file list starts collapsed; the summary and the warnings do not.
    expect(el.textContent).not.toContain('a.pdf');
    expect(el.textContent).toContain('Files that move into the vault (');
    (el.querySelector('app-disclosure button') as HTMLButtonElement).click();
    await settle();
    expect(el.textContent).toContain('a.pdf');
    expect(el.textContent).toContain('Older backups still hold the plain text.');
    expect((byId('savesphere-move-confirm') as HTMLButtonElement).disabled).toBe(true);

    byId('savesphere-move-ack').click();
    await settle();
    byId('savesphere-move-confirm').click();
    await settle();
    expect(port.move).toHaveBeenCalledExactlyOnceWith({ itemId: 'item-1', confirmToken: 'move-token-1', moveFiles: true });
    expect(cache.clearNow).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith(['/savesphere/vault']);
    expect(store.forgetItem).toHaveBeenCalledExactlyOnceWith('item-1');
  });

  const LOCKED = vaultStatus({ state: 'locked', autoLockAt: null });
  const tick = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve));

  /** A vault port whose status follows unlock and lock, with the dialog around it. */
  async function lockedSetup(options: { open?: boolean; overrides?: Record<string, unknown> } = {}) {
    let open = options.open ?? false;
    const port = createFakeVaultPort({
      status: vi.fn(async () => (open ? vaultStatus() : LOCKED)),
      unlock: vi.fn(async () => { open = true; return vaultStatus(); }),
      lock: vi.fn(async () => { open = false; return { wasUnlocked: true, status: LOCKED }; }),
      ...options.overrides,
    });
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_VAULT, useValue: port }, { provide: SaveSphereCacheService, useValue: { clearNow: vi.fn(async () => undefined) } }, { provide: SaveSphereStore, useValue: { forgetItem: vi.fn() } }] });
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(SaveSphereMoveToVault);
    fixture.componentRef.setInput('itemId', 'item-1');
    const el = fixture.nativeElement as HTMLElement;
    const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) { await tick(); await fixture.whenStable(); fixture.detectChanges(); } };
    const click = async (id: string): Promise<void> => { (el.querySelector(`[data-testid="${id}"]`) as HTMLElement).click(); await settle(); };
    await settle();
    return { port, fixture, el, click, settle };
  }

  it('a locked vault is unlocked in the dialog, nothing moves by unlocking, and the move locks it again', async () => {
    const { port, click } = await lockedSetup();
    await click('savesphere-move-preview');
    expect(port.previewMove).not.toHaveBeenCalled();
    expect(port.unlock).not.toHaveBeenCalled();

    await click('vault-unlock-inline-button');
    expect(port.unlock).toHaveBeenCalledOnce();
    expect(port.move).not.toHaveBeenCalled();
    expect(port.listItems).not.toHaveBeenCalled();
    expect(port.lock).not.toHaveBeenCalled();

    await click('savesphere-move-ack');
    await click('savesphere-move-confirm');
    expect(port.move).toHaveBeenCalledOnce();
    expect(port.lock).toHaveBeenCalledOnce();
  });

  it('Cancel, a failed move, a failed preview, another item and leaving each lock an unlock made here', async () => {
    const { port, fixture, click, settle } = await lockedSetup({ overrides: { move: vi.fn(async () => { throw new Error('no'); }) } });
    const openDialog = async (): Promise<void> => {
      await click('savesphere-move-preview');
      await click('vault-unlock-inline-button');
    };

    await openDialog();
    await click('savesphere-move-cancel');
    expect(port.lock).toHaveBeenCalledTimes(1);

    await openDialog();
    await click('savesphere-move-ack');
    await click('savesphere-move-confirm');
    expect(port.lock).toHaveBeenCalledTimes(2);

    vi.mocked(port.previewMove).mockRejectedValueOnce(new Error('no'));
    await openDialog();
    expect(port.lock).toHaveBeenCalledTimes(3);

    await openDialog();
    fixture.componentRef.setInput('itemId', 'item-2');
    await settle();
    expect(port.lock).toHaveBeenCalledTimes(4);

    await openDialog();
    fixture.destroy();
    await tick();
    expect(port.lock).toHaveBeenCalledTimes(5);
  });

  it('leaving while the unlock is still in flight locks it when it arrives', async () => {
    let finish!: () => void;
    let open = false;
    const { port, fixture, click } = await lockedSetup({ overrides: {
      status: vi.fn(async () => (open ? vaultStatus() : LOCKED)),
      unlock: vi.fn(() => new Promise((resolve) => { finish = () => { open = true; resolve(vaultStatus()); }; })),
    } });
    await click('savesphere-move-preview');
    await click('vault-unlock-inline-button');
    fixture.destroy();
    expect(port.lock).not.toHaveBeenCalled();
    finish();
    await tick();
    expect(port.lock).toHaveBeenCalledOnce();
  });

  it('a vault another view had unlocked is never locked here', async () => {
    const { port, fixture, el, click } = await lockedSetup({ open: true });
    await click('savesphere-move-preview');
    expect(el.querySelector('[data-testid="vault-unlock-inline"]')).toBeNull();
    await click('savesphere-move-cancel');
    await click('savesphere-move-preview');
    await click('savesphere-move-ack');
    await click('savesphere-move-confirm');
    fixture.destroy();
    await tick();
    expect(port.unlock).not.toHaveBeenCalled();
    expect(port.lock).not.toHaveBeenCalled();
  });
});
