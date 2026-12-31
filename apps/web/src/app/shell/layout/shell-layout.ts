import { Component, HostListener, inject } from '@angular/core';
import { PwaInstallService } from '../../core/pwa/pwa-install.service';
import { PwaLaunchService } from '../../core/pwa/pwa-launch.service';
import { RouterOutlet } from '@angular/router';
import { Sidebar } from '../sidebar/sidebar';
import { TopBar } from '../top-bar/top-bar';
import { CommandPaletteService } from '../command-palette/command-palette.service';
import { Onboarding } from '../onboarding/onboarding';
import { OnboardingService } from '../../core/platform/onboarding.service';
import { DesktopOpenService } from '../../core/platform/desktop-open.service';
import { DeepLinkService } from '../../core/deep-link/deep-link.service';
import { NativeMenuService } from '../../core/platform/native-menu.service';
import { QuickLauncherService } from '../../core/platform/quick-launcher.service';
import { AmbientPasteChip } from '../../shared/components/ambient-paste-chip/ambient-paste-chip';
import { GlobalDropRouter } from '../../shared/components/global-drop-router/global-drop-router';
import { DeviceStoreBanner } from '../device-store-banner/device-store-banner';
import { HubUpdateBanner } from '../hub-update-banner/hub-update-banner';
import { CrashRecoveryNotice } from '../../shared/components/crash-recovery-notice/crash-recovery-notice';
import { SAMPLE_CONTEXT } from '../../core/sample-data/sample-context';

@Component({
  selector: 'app-shell-layout',
  imports: [RouterOutlet, Sidebar, TopBar, Onboarding, AmbientPasteChip, GlobalDropRouter, CrashRecoveryNotice, DeviceStoreBanner, HubUpdateBanner],
  templateUrl: './shell-layout.html',
})
export class ShellLayout {
  protected readonly sample = inject(SAMPLE_CONTEXT);
  private readonly paletteService = inject(CommandPaletteService);
  private readonly onboarding = inject(OnboardingService);
  protected readonly desktopOpen = inject(DesktopOpenService);
  protected readonly deepLink = inject(DeepLinkService);
  protected readonly quickLauncher = inject(QuickLauncherService);

  protected readonly pwaLaunch = inject(PwaLaunchService);

  constructor() {
    if (this.sample) return;
    inject(NativeMenuService);
    inject(PwaInstallService);
    void this.onboarding.initialize();
  }

  @HostListener('window:keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      this.paletteService.toggle();
    }
  }
}
