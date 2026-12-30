import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SaveSphereShareDialog } from './savesphere-share-dialog';
import { SAVESPHERE_SHARING } from './sharing.token';
import { fakeShare, fakeSharing } from './testing/fake-sharing';

async function render(fake = fakeSharing()) {
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_SHARING, useValue: fake.gateway }] });
  const fixture = TestBed.createComponent(SaveSphereShareDialog);
  fixture.componentRef.setInput('subject', { name: 'Plan', options: [{ label: 'This item', target: { kind: 'item', id: 'i1' } }] });
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  };
  fixture.detectChanges();
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const find = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  return { el, find, settle, fake };
}

describe('SaveSphereShareDialog', () => {
  it('states what history and downloads give away, and links to the switch when sharing is off', async () => {
    const fake = fakeSharing({ state: async () => ({ enabled: false, paused: false, aiGuestDefault: 'full' }) });
    const view = await render(fake);
    expect(view.find('share-history-note')?.textContent).toContain('deleted before sharing');
    expect(view.find('share-download-note')?.textContent).toContain('location');
    expect(view.find<HTMLAnchorElement>('share-off-link')?.getAttribute('href')).toBe('/settings/savesphere');
  });

  it('ends a share only on the second press', async () => {
    const fake = fakeSharing();
    fake.setShares([fakeShare()]);
    const view = await render(fake);
    view.find<HTMLButtonElement>('share-confirm-arm')!.click();
    await view.settle();
    expect(fake.calls).toEqual([]);
    view.find<HTMLButtonElement>('share-confirm-yes')!.click();
    await view.settle();
    expect(fake.calls).toEqual([['revokeShare', 's1']]);
  });

  it('flags a never-expiring public link and keeps metadata removal on by default', async () => {
    const view = await render();
    view.find<HTMLButtonElement>('share-tab-link')!.click();
    await view.settle();
    expect(view.find<HTMLInputElement>('share-strip')!.checked).toBe(true);
    const select = view.find<HTMLSelectElement>('share-link-expiry')!;
    select.value = 'never';
    select.dispatchEvent(new Event('change'));
    await view.settle();
    expect(view.find('share-never-warning')).not.toBeNull();
  });
});
