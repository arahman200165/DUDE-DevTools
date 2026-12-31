import { Component, DestroyRef, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import type { ConfirmPreview, DeviceInfo, PairingCodeResponse, PhoneSignIn, PresenceEntry, SyncDeviceSummary } from '@dude-devtools/contracts/hub';
import { validateDisplayName } from '@dude-devtools/persistence';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { refetchOnHubChange } from '../../../core/hub-events/refetch-on-hub-change';
import { ToolRegistryService } from '../../../core/registry/tool-registry.service';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { DeviceSyncStats } from './hub/device-sync-stats';
import { activityText, hubErrorText, platformLabel, relativeTime } from './hub/hub-format';
import { HubOwnerSession } from './hub/hub-owner-session.service';
import { OwnerGate } from './hub/owner-gate';
import { PairingCodePanel } from './hub/pairing-code-panel';
import { PasswordField } from '../../../shared/components/password-field/password-field';

interface RevokeFlow {
  readonly device: DeviceInfo;
  readonly preview: ConfirmPreview;
}
interface TrustFlow {
  readonly device: DeviceInfo;
  readonly trusted: boolean;
}

/**
 * Settings > Devices. The environment's device registry behind the owner gate.
 * Destructive-Action Contract: Revoke previews first (the Hub returns a one-shot confirm token) and only the
 * explicit Confirm applies it; Cancel and Escape drop the preview. Recovery trust asks for the owner password every time.
 * The notification-reader grant (PD-110) is a per-desktop switch: the port confirms the owner password first when the Hub asks for it
 * (Hub web prompts once and retries; a desktop owner session is always stepped up), and a cancelled prompt leaves the switch where it was.
 */
@Component({
  selector: 'app-devices-settings',
  imports: [PasswordField, DeviceSyncStats, OwnerGate, PairingCodePanel, StatusGlyph],
  templateUrl: './devices-settings.html',
})
export class DevicesSettings {
  private readonly hub = inject(HUB_ADMIN);
  private readonly registry = inject(ToolRegistryService);
  protected readonly session = inject(HubOwnerSession);
  /** Set by the Hub setup page, which sends a new owner here to pair their desktop. */
  protected readonly pairDesktopHint = inject(ActivatedRoute).snapshot.queryParamMap.get('hint') === 'pair-desktop';

  protected readonly devices = signal<readonly DeviceInfo[]>([]);
  protected readonly syncStats = signal<ReadonlyMap<string, SyncDeviceSummary> | null>(null);
  protected readonly syncError = signal<string | null>(null);
  /** Live presence by device id (PD-108): what each online device that opted in is showing. Best effort, like the sync stats. */
  protected readonly presence = signal<ReadonlyMap<string, PresenceEntry>>(new Map());
  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly message = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly now = signal(Date.now());

  protected readonly pairing = signal<PairingCodeResponse | null>(null);
  /** The restored device a showing re-attach code is for; null for an ordinary pairing code. */
  protected readonly rePairTarget = signal<DeviceInfo | null>(null);

  protected readonly renaming = signal<string | null>(null);
  protected readonly nameDraft = signal('');
  protected readonly nameError = computed(() => {
    if (this.renaming() === null) return null;
    const result = validateDisplayName(this.nameDraft());
    return result.ok ? null : result.error;
  });

  protected readonly revoke = signal<RevokeFlow | null>(null);

  /** Phones signed in as the owner (PD-283); Hub web only (the desktop port has no such call). */
  protected readonly phoneSignIns = signal<readonly PhoneSignIn[]>([]);
  protected readonly phoneToSignOut = signal<PhoneSignIn | null>(null);

  protected readonly trust = signal<TrustFlow | null>(null);
  protected readonly trustPassword = signal('');

  private readonly confirmButton = viewChild<ElementRef<HTMLButtonElement>>('confirmButton');
  private readonly trustField = viewChild<ElementRef<HTMLInputElement>>('trustField');
  private readonly renameField = viewChild<ElementRef<HTMLInputElement>>('renameField');

  constructor() {
    const stop = this.hub.onStatusChanged?.(() => {
      if (this.session.signedIn()) void this.load(true);
    });
    if (stop) inject(DestroyRef).onDestroy(stop);
    // Hub web: the realtime link pushes presence changes, so the Online status and activity line follow without a refresh.
    const stopPresence = this.hub.onPresenceChanged?.((entry) => this.applyPresence(entry));
    if (stopPresence) inject(DestroyRef).onDestroy(stopPresence);
    // The Hub says the registry or the sync stats changed (PD-113): refetch quietly. A revoke preview, a trust password and a rename
    // draft are held outside the lists, so none of them resets.
    refetchOnHubChange('devices', () => void this.load(true), { when: () => this.session.signedIn() });
    refetchOnHubChange('sync', () => void this.loadSyncStats(), { when: () => this.session.signedIn() });
    effect(() => this.confirmButton()?.nativeElement.focus());
    effect(() => this.trustField()?.nativeElement.focus());
    effect(() => this.renameField()?.nativeElement.focus());
    // Load once the owner is in (and again after a re-sign-in).
    effect(() => {
      if (this.session.signedIn()) void this.load();
    });
  }

  protected async load(quiet = false): Promise<void> {
    if (!quiet) this.loading.set(true);
    try {
      this.devices.set(await this.hub.listDevices());
      this.loadError.set(null);
      this.now.set(Date.now());
    } catch (error) {
      if (!this.session.noteError(error, { unauthorizedMeansExpired: true })) this.loadError.set(hubErrorText(error, 'The device list could not be loaded.'));
    } finally {
      this.loading.set(false);
    }
    await Promise.all([this.loadSyncStats(), this.loadPresence(), this.loadPhoneSignIns()]);
  }

  /** Best effort, like presence: a Hub that predates phone sign-in just shows none. */
  private async loadPhoneSignIns(): Promise<void> {
    if (this.hub.listPhoneSignIns === undefined) return;
    try {
      this.phoneSignIns.set(await this.hub.listPhoneSignIns());
    } catch {
      this.phoneSignIns.set([]);
    }
  }

  protected phoneLastUsed(signIn: PhoneSignIn): string {
    return relativeTime(signIn.lastUsedAt, this.now());
  }

  // Sign a phone out: ask first, then apply.
  protected askPhoneSignOut(signIn: PhoneSignIn): void {
    this.phoneToSignOut.set(signIn);
    this.actionError.set(null);
  }
  protected cancelPhoneSignOut(): void {
    this.phoneToSignOut.set(null);
  }
  protected async confirmPhoneSignOut(): Promise<void> {
    const signIn = this.phoneToSignOut();
    if (signIn === null || this.hub.revokePhoneSignIn === undefined) return;
    const done = await this.act(() => this.hub.revokePhoneSignIn!(signIn.credentialId), 'The phone could not be signed out.');
    this.phoneToSignOut.set(null);
    if (done) {
      this.message.set(`${signIn.deviceName} was signed out.`);
      await this.loadPhoneSignIns();
    }
  }

  /** Presence is best effort: a Hub that predates it, or a failed call, never hides the device list (the activity line just stays empty). */
  private async loadPresence(): Promise<void> {
    try {
      const { entries } = await this.hub.presence();
      this.presence.set(new Map(entries.map((entry) => [entry.deviceId, entry])));
    } catch {
      // no activity lines
    }
  }

  private applyPresence(entry: PresenceEntry): void {
    this.presence.update((map) => new Map(map).set(entry.deviceId, entry));
    this.devices.update((list) => list.map((d) => (d.deviceId === entry.deviceId && d.online !== entry.online ? { ...d, online: entry.online } : d)));
  }

  /** Sync stats are best effort: a Hub that predates sync, or a failed call, never hides the device list. */
  private async loadSyncStats(): Promise<void> {
    try {
      const summary = await this.hub.syncSummary();
      this.syncStats.set(new Map(summary.devices.map((d) => [d.deviceId, d])));
      this.syncError.set(null);
    } catch (error) {
      this.syncError.set(hubErrorText(error, 'Sync stats could not be loaded.'));
    }
  }

  protected platform(device: DeviceInfo): string {
    return platformLabel(device.platform);
  }
  /** What an online device is showing, when it shares that; null otherwise (offline, opted out, or presence unavailable). */
  protected activity(device: DeviceInfo): string | null {
    const activity = device.online ? this.presence().get(device.deviceId)?.activity : null;
    return activity ? activityText(activity, (id) => this.registry.getById(id)?.title) : null;
  }
  protected seen(device: DeviceInfo): string {
    return relativeTime(device.lastSeenAt, this.now());
  }
  protected canTrust(device: DeviceInfo): boolean {
    return device.platform !== 'web' && device.revokedAt === null && device.unenrolledAt === null;
  }
  protected canRevoke(device: DeviceInfo): boolean {
    return device.revokedAt === null;
  }
  /** Desktop rows only: a browser row has no device credential, and a phone's notifications are a later phase. */
  protected canGrantNotifications(device: DeviceInfo): boolean {
    return device.kind === 'desktop' && device.platform !== 'android' && device.platform !== 'web' && device.revokedAt === null && device.unenrolledAt === null;
  }
  protected readonly anyGrantable = computed(() => this.devices().some((device) => this.canGrantNotifications(device)));

  /** Grants or revokes the notification-reader grant. The switch is put back when the Hub (or a cancelled password prompt) refuses. */
  protected async toggleNotificationsAccess(device: DeviceInfo, event: Event): Promise<void> {
    const box = event.target as HTMLInputElement;
    const enabled = box.checked;
    const updated = await this.act(() => this.hub.setNotificationsAccess(device.deviceId, enabled), 'The notification access could not be changed.');
    if (!updated) {
      box.checked = !enabled;
      return;
    }
    this.devices.update((list) => list.map((d) => (d.deviceId === updated.deviceId ? updated : d)));
    this.message.set(enabled ? `${updated.displayName} can now read Hub notifications.` : `${updated.displayName} can no longer read Hub notifications.`);
  }

  private async act<T>(work: () => Promise<T>, fallback: string): Promise<T | undefined> {
    if (this.busy()) return undefined;
    this.busy.set(true);
    this.actionError.set(null);
    this.message.set(null);
    try {
      return await work();
    } catch (error) {
      if (!this.session.noteError(error)) this.actionError.set(hubErrorText(error, fallback));
      return undefined;
    } finally {
      this.busy.set(false);
    }
  }

  // Pairing
  protected async pair(): Promise<void> {
    const code = await this.act(() => this.hub.createPairingCode(), 'A pairing code could not be created.');
    if (code) {
      this.pairing.set(code);
      this.rePairTarget.set(null);
    }
  }

  /** A restored Hub marked this device: its key was revoked and it needs a one-time code bound to its own row (step-up applies as for any code). */
  protected needsRePair(device: DeviceInfo): boolean {
    return device.needsRePair === true && device.revokedAt === null && device.unenrolledAt === null;
  }
  protected async rePair(device: DeviceInfo): Promise<void> {
    const code = await this.act(() => this.hub.createPairingCode(undefined, { reattachDeviceId: device.deviceId }), 'A re-pair code could not be created.');
    if (code) {
      this.pairing.set(code);
      this.rePairTarget.set(device);
    }
  }
  /** "Create a new code" in the panel repeats whichever kind of code is showing. */
  protected renewPairing(): Promise<void> {
    const target = this.rePairTarget();
    return target === null ? this.pair() : this.rePair(target);
  }
  protected closePairing(): void {
    this.pairing.set(null);
    this.rePairTarget.set(null);
  }

  // Rename
  protected startRename(device: DeviceInfo): void {
    this.renaming.set(device.deviceId);
    this.nameDraft.set(device.displayName);
    this.actionError.set(null);
  }
  protected cancelRename(): void {
    this.renaming.set(null);
  }
  protected async saveRename(device: DeviceInfo): Promise<void> {
    const result = validateDisplayName(this.nameDraft());
    if (!result.ok) return;
    const updated = await this.act(() => this.hub.renameDevice(device.deviceId, result.value), 'The device could not be renamed.');
    if (updated) {
      this.devices.update((list) => list.map((d) => (d.deviceId === updated.deviceId ? updated : d)));
      this.renaming.set(null);
      this.message.set(`Renamed to ${updated.displayName}.`);
    }
  }

  // Revoke: step 1 previews, step 2 applies with the preview's token.
  protected async startRevoke(device: DeviceInfo): Promise<void> {
    this.cancelTrust();
    const preview = await this.act(() => this.hub.revokeDevicePreview(device.deviceId), 'The revoke could not be previewed.');
    if (preview) this.revoke.set({ device, preview });
  }
  protected cancelRevoke(): void {
    this.revoke.set(null);
  }
  protected async confirmRevoke(): Promise<void> {
    const flow = this.revoke();
    if (flow === null) return;
    const done = await this.act(() => this.hub.revokeDevice(flow.device.deviceId, flow.preview.confirmToken), 'The device could not be revoked.');
    // A used or expired token is gone either way: start over from the preview.
    this.revoke.set(null);
    if (done) {
      this.message.set(`${flow.device.displayName} was revoked.`);
      await this.load(true);
    }
  }

  // Recovery trust
  protected startTrust(device: DeviceInfo): void {
    this.cancelRevoke();
    this.trust.set({ device, trusted: !device.recoveryTrusted });
    this.trustPassword.set('');
    this.actionError.set(null);
  }
  protected cancelTrust(): void {
    this.trust.set(null);
    this.trustPassword.set('');
  }
  protected async confirmTrust(): Promise<void> {
    const flow = this.trust();
    const password = this.trustPassword();
    if (flow === null || password === '') return;
    const updated = await this.act(() => this.hub.setRecoveryTrust(flow.device.deviceId, password, flow.trusted), 'Recovery trust could not be changed.');
    this.trustPassword.set('');
    if (updated) {
      this.devices.update((list) => list.map((d) => (d.deviceId === updated.deviceId ? updated : d)));
      this.trust.set(null);
      this.message.set(flow.trusted ? `${updated.displayName} can now reset the owner password.` : `${updated.displayName} is no longer trusted for recovery.`);
    }
  }

  protected onEscape(): void {
    if (this.revoke() !== null) this.cancelRevoke();
    else if (this.phoneToSignOut() !== null) this.cancelPhoneSignOut();
    else if (this.trust() !== null) this.cancelTrust();
    else if (this.renaming() !== null) this.cancelRename();
  }
}
