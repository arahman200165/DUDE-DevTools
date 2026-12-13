import { Component, HostListener, computed, inject } from '@angular/core';
import { PwaInstallService } from '../../core/pwa/pwa-install.service';
import { PwaLaunchService } from '../../core/pwa/pwa-launch.service';
import { RouterOutlet } from '@angular/router';
import { Sidebar } from '../sidebar/sidebar';
import { CommandPaletteService } from '../command-palette/command-palette.service';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { OfflineBadge } from '../../shared/components/offline-badge/offline-badge';
import { UpdateBadge } from '../../shared/components/update-badge/update-badge';
import { Onboarding } from '../onboarding/onboarding';
import { OnboardingService } from '../../core/platform/onboarding.service';
import { DesktopOpenService } from '../../core/platform/desktop-open.service';
import { DeepLinkService } from '../../core/deep-link/deep-link.service';
import { NativeMenuService } from '../../core/platform/native-menu.service';
import { QuickLauncherService } from '../../core/platform/quick-launcher.service';
import { AmbientPasteChip } from '../../shared/components/ambient-paste-chip/ambient-paste-chip';
import { GlobalDropRouter } from '../../shared/components/global-drop-router/global-drop-router';
import { SyncIndicator } from '../sync-indicator/sync-indicator';
import { NotificationsBell } from '../notifications/notifications-bell';
import { DeviceStoreBanner } from '../device-store-banner/device-store-banner';
import { CrashRecoveryNotice } from '../../shared/components/crash-recovery-notice/crash-recovery-notice';
import { SAMPLE_CONTEXT } from '../../core/sample-data/sample-context';
import { SampleSessionBadge } from '../sample-data/sample-session-badge';

@Component({
  selector: 'app-shell-layout',
  imports: [RouterOutlet, Sidebar, OfflineBadge, UpdateBadge, Onboarding, AmbientPasteChip, GlobalDropRouter, CrashRecoveryNotice, DeviceStoreBanner, SyncIndicator, NotificationsBell, SampleSessionBadge],
  templateUrl: './shell-layout.html',
})
export class ShellLayout {
  protected readonly sample = inject(SAMPLE_CONTEXT);
  private readonly paletteService = inject(CommandPaletteService);
  private readonly connectivity = inject(ConnectivityService);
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

  protected readonly offline = computed(() => !this.connectivity.online());

  @HostListener('window:keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      this.paletteService.toggle();
    }
  }
}
