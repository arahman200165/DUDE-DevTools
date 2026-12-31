import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { SaveSphereCacheService } from '../../../core/savesphere/savesphere-cache.service';
import { SAVESPHERE_VAULT } from '../../../core/savesphere/savesphere-vault.token';
import { createFakeVaultPort } from '../../../core/savesphere/testing/fake-vault-port';
import { SaveSphereMoveToVault } from './savesphere-move-to-vault';

describe('Move to vault: the confirmation boundary', () => {
  it('previews first, moves only after the acknowledgement and then clears the read cache', async () => {
    const port = createFakeVaultPort();
    const cache = { clearNow: vi.fn(async () => undefined) };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_VAULT, useValue: port }, { provide: SaveSphereCacheService, useValue: cache }] });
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
    expect(el.textContent).toContain('a.pdf');
    expect(el.textContent).toContain('Older backups still hold the plain text.');
    expect((byId('savesphere-move-confirm') as HTMLButtonElement).disabled).toBe(true);

    byId('savesphere-move-ack').click();
    await settle();
    byId('savesphere-move-confirm').click();
    await settle();
    expect(port.move).toHaveBeenCalledExactlyOnceWith({ itemId: 'item-1', confirmToken: 'move-token-1', deleteFiles: true });
    expect(cache.clearNow).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith(['/savesphere/vault']);
  });
});
