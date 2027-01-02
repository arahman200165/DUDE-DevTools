import { TestBed } from '@angular/core/testing';
import { setGuestTools } from '../platform/guest-tools-flag';
import { PlatformService } from '../platform/platform.service';
import { PwaInstallService } from './pwa-install.service';

function offered(hostKind: string): PwaInstallService {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [{ provide: PlatformService, useValue: { hostKind, isDesktop: () => false } }] });
  const pwa = TestBed.inject(PwaInstallService);
  pwa.hintDismissed.set(false);
  window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true }));
  return pwa;
}

describe('PwaInstallService install hint', () => {
  it('shows on the public site', () => {
    expect(offered('web-standalone').showHint()).toBe(true);
  });

  it('is hidden on the Hub web, where the install stays available from Settings', () => {
    const pwa = offered('hub-web');
    expect(pwa.showHint()).toBe(false);
    expect(pwa.canInstall()).toBe(true);
  });

  it('is hidden for a signed-in guest on the Hub', () => {
    setGuestTools(true);
    try {
      expect(offered('web-standalone').showHint()).toBe(false);
    } finally {
      setGuestTools(false);
    }
  });
});
