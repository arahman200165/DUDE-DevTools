import { Injectable, Injector, inject, signal } from '@angular/core';
import { HUB_ADMIN } from '../hub/hub-admin.token';
import { DesktopVaultStore } from './desktop-vault/desktop-vault.store';
import { SAVESPHERE_VAULT } from './savesphere-vault.token';
import { SaveSphereVaultStore } from './savesphere-vault.store';

/** `unknown` is a Hub that could not be asked: nothing is unlocked on it. */
export type VaultOperationState = 'unknown' | 'none' | 'locked' | 'unlocked' | 'recovery-required';
export type VaultUnlockSecret = { readonly kind: 'step-up' } | { readonly kind: 'recovery'; readonly key: string } | { readonly kind: 'password'; readonly password: string };

/**
 * One dialog's hold on an open vault ("Move to vault", export or import with the vault). It asks (`check`), opens (`unlock`) and lets go (`release`, which the
 * dialog calls when the operation ends, on cancel, on failure and when it is destroyed).
 */
export class VaultClaim {
  readonly state = signal<VaultOperationState>('unknown');
  /** True only while this claim holds an open vault (always true on a host without a vault, where there is nothing to hold). */
  readonly ready = signal(false);
  /** Bumped by `release`, so an answer that arrives after it is not taken up. */
  epoch = 0;

  constructor(private readonly owner: VaultOperationUnlock) {}

  check(): Promise<boolean> { return this.owner.check(this); }
  unlock(secret: VaultUnlockSecret): Promise<boolean> { return this.owner.unlock(this, secret); }
  release(): Promise<void> { return this.owner.release(this); }
}

/**
 * The vault unlocked for one operation, outside the vault page (PD-175 lock-on-leave is unchanged). It adds NO way to open the vault: unlocking goes through
 * `SaveSphereVaultStore` (Hub web: the Hub's step-up and throttle) or `DesktopVaultStore` (desktop: main's password path and throttle), and no secret is kept.
 * The vault is locked again when the last claim lets go, and only if a claim opened it: one that another view had open already is left as it was.
 */
@Injectable({ providedIn: 'root' })
export class VaultOperationUnlock {
  private readonly port = inject(SAVESPHERE_VAULT);
  private readonly web = inject(SaveSphereVaultStore);
  private readonly desktop = inject(DesktopVaultStore);
  private readonly injector = inject(Injector);

  private readonly holders = new Set<VaultClaim>();
  private opened = false;

  /** Which vault this host has. */
  get host(): 'web' | 'desktop' | 'none' {
    return this.port.available ? 'web' : this.desktop.available() ? 'desktop' : 'none';
  }

  claim(): VaultClaim {
    return new VaultClaim(this);
  }

  async check(claim: VaultClaim): Promise<boolean> {
    if (this.host === 'none') {
      claim.ready.set(true);
      return true;
    }
    const epoch = claim.epoch;
    const state = await this.status();
    if (epoch !== claim.epoch) return false;
    claim.state.set(state);
    if (state !== 'unlocked') {
      // Whatever was opened here is closed already (idle lock, another view).
      if (state !== 'unknown') this.opened = false;
      this.holders.delete(claim);
      claim.ready.set(false);
      return false;
    }
    this.holders.add(claim);
    claim.ready.set(true);
    return true;
  }

  async unlock(claim: VaultClaim, secret: VaultUnlockSecret): Promise<boolean> {
    const epoch = claim.epoch;
    // Opened by another view meanwhile: join it, and leave it open afterwards.
    if (await this.check(claim)) return true;
    if (epoch !== claim.epoch) return false;
    if (secret.kind === 'password') {
      // A desktop session whose Hub side has locked answers "already unlocked": end it first.
      if (this.desktop.state() === 'unlocked') await this.desktop.lock();
      await this.desktop.unlock(secret.password, { items: false });
    } else if (secret.kind === 'recovery') {
      await this.web.unlockWithRecovery(secret.key, { items: false });
    } else {
      await this.web.unlock({ items: false });
    }
    const open = secret.kind === 'password' ? this.desktop.state() === 'unlocked' : this.web.state() === 'unlocked';
    if (!open) return false;
    this.opened = true;
    if (epoch !== claim.epoch) {
      // The dialog ended while the password was being checked.
      await this.lockIfUnheld();
      return false;
    }
    this.holders.add(claim);
    claim.state.set('unlocked');
    claim.ready.set(true);
    return true;
  }

  async release(claim: VaultClaim): Promise<void> {
    claim.epoch++;
    claim.ready.set(false);
    this.holders.delete(claim);
    await this.lockIfUnheld();
  }

  private async lockIfUnheld(): Promise<void> {
    if (this.holders.size > 0 || !this.opened) return;
    this.opened = false;
    await (this.host === 'desktop' ? this.desktop.lock() : this.web.lock());
  }

  private async status(): Promise<VaultOperationState> {
    try {
      if (this.host === 'web') return (await this.port.status()).state;
      // The desktop's own session does not show a vault another view holds open; the Hub's export preview (counts only, writes nothing) does.
      const vault = (await this.injector.get(HUB_ADMIN).previewDudeExport?.({ includeVault: true }))?.summary.vault;
      return vault === undefined ? 'unknown' : vault.unlocked ? 'unlocked' : (vault.state as VaultOperationState);
    } catch {
      return 'unknown';
    }
  }
}
