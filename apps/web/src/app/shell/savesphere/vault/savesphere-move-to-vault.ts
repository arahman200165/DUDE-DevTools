import { Component, DestroyRef, Injector, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { SaveSphereVaultMovePreview } from '@dude-devtools/contracts/hub';
import { SaveSphereCacheService } from '../../../core/savesphere/savesphere-cache.service';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SAVESPHERE_VAULT } from '../../../core/savesphere/savesphere-vault.token';
import { VaultOperationUnlock } from '../../../core/savesphere/vault-operation-unlock';
import { Disclosure } from '../../../shared/components/disclosure/disclosure';
import { SaveSphereVaultUnlock } from './savesphere-vault-unlock/savesphere-vault-unlock';

/**
 * "Move to vault" on the item page (32-SS6, Milestone 1088, PD-287; Hub web only), under the Destructive-Action Contract: the first button only previews what the
 * move keeps, deletes and cannot reach; the second, enabled once the owner has ticked that they read it, moves. A locked vault is unlocked here, and an unlock
 * made here ends with the move, its failure, Cancel or leaving the item.
 */
@Component({
  selector: 'app-savesphere-move-to-vault',
  imports: [Disclosure, RouterLink, SaveSphereVaultUnlock],
  // The preview and the unlock box take the whole row of the item page's action chips.
  host: { '[class.w-full]': 'preview() !== null || needsUnlock()' },
  template: `
    @if (vault.available) {
      <div class="flex flex-col gap-2">
        @if (needsUnlock()) {
          <app-savesphere-vault-unlock [claim]="claim" (unlocked)="load()" (cancelled)="reset()" />
        } @else if (preview() === null) {
          <button type="button" class="dude-chip dude-chip-off self-start" [disabled]="busy() || disabled()" data-testid="savesphere-move-preview" (click)="load()">Move to vault</button>
        } @else {
          @let p = preview()!;
          <section class="flex flex-col gap-2 rounded-sm border border-border bg-panel-elevated p-2 text-ui text-text" aria-labelledby="savesphere-move-h" data-testid="savesphere-move">
            <h3 id="savesphere-move-h" class="text-ui-sm font-semibold">Move "{{ p.title }}" to the vault</h3>
            <p>The text is encrypted as a secure note, and its files are carried into the vault with it. The item is then removed from your library: {{ p.versions }} saved versions, {{ p.comments }} comments, {{ p.shares }} shares, {{ p.publicLinks }} public links, {{ p.copilotThreads }} Copilot conversations and {{ p.exportPackages }} export packages are deleted.</p>
            @if (p.files.length > 0) {
              @if (sharedCount(p) > 0) {
                <p data-testid="savesphere-move-shared">{{ sharedCount(p) }} of the files {{ sharedCount(p) === 1 ? 'is' : 'are' }} also used by another item: a plain copy stays for {{ sharedCount(p) === 1 ? 'it' : 'them' }}.</p>
              }
              <app-disclosure [label]="'Files that move into the vault (' + p.files.length + ')'" summary="encrypted; plain copies no other item uses are deleted">
                <ul class="max-h-48 list-disc overflow-y-auto pl-4">@for (file of p.files; track $index) { <li class="break-all">{{ file.name }} ({{ file.size }} bytes){{ file.shared ? ', also used by another item: a plain copy stays for it' : '' }}</li> }</ul>
                <p class="text-text-muted">Plain copies no other item uses are deleted.</p>
              </app-disclosure>
            }
            <ul class="list-disc pl-4 text-text-muted" data-testid="savesphere-move-warnings">@for (warning of p.warnings; track $index) { <li>{{ warning }}</li> }</ul>
            <label class="flex items-center gap-1">
              <input type="checkbox" [checked]="acknowledged()" data-testid="savesphere-move-ack" (change)="acknowledge($event)" />
              {{ p.files.length > 0 ? 'I understand this cannot be undone and the files listed move into the vault.' : 'I understand this cannot be undone.' }}
            </label>
            <div class="flex gap-1">
              <button type="button" class="dude-chip dude-chip-on" [disabled]="!acknowledged() || busy()" data-testid="savesphere-move-confirm" (click)="confirm()">Move to vault</button>
              <button type="button" class="dude-chip dude-chip-off" [disabled]="busy()" data-testid="savesphere-move-cancel" (click)="reset()">Cancel</button>
            </div>
          </section>
        }
        @if (error()) {
          <p class="text-ui text-error" role="alert" data-testid="savesphere-move-error">{{ error() }} <a routerLink="/savesphere/vault" class="text-accent hover:underline">Open the vault</a></p>
        }
      </div>
    }
  `,
})
export class SaveSphereMoveToVault {
  protected readonly vault = inject(SAVESPHERE_VAULT);
  private readonly cache = inject(SaveSphereCacheService);
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);

  readonly itemId = input.required<string>();
  readonly disabled = input(false);

  protected readonly preview = signal<SaveSphereVaultMovePreview | null>(null);
  protected readonly acknowledged = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly needsUnlock = signal(false);
  protected readonly claim = inject(VaultOperationUnlock).claim();
  /** Bumped by `reset`, so a preview that arrives after it is dropped. */
  private generation = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => void this.claim.release());
    effect(() => {
      this.itemId();
      untracked(() => this.reset());
    });
  }

  protected reset(): void {
    this.generation++;
    void this.claim.release();
    this.needsUnlock.set(false);
    this.preview.set(null);
    this.acknowledged.set(false);
    this.error.set('');
  }

  protected sharedCount(preview: SaveSphereVaultMovePreview): number {
    return preview.files.filter((file) => file.shared).length;
  }

  protected acknowledge(event: Event): void {
    this.acknowledged.set((event.target as HTMLInputElement).checked);
  }

  protected async load(): Promise<void> {
    await this.run(async () => {
      const generation = this.generation;
      const open = await this.claim.check();
      if (generation !== this.generation) return;
      this.needsUnlock.set(!open);
      if (!open) return;
      const preview = await this.vault.previewMove(this.itemId());
      if (generation === this.generation) this.preview.set(preview);
    });
  }

  protected async confirm(): Promise<void> {
    const preview = this.preview();
    if (preview === null || !this.acknowledged()) return;
    await this.run(async () => {
      // The token is single use: whatever happens, the next attempt starts from a new preview.
      this.preview.set(null);
      this.acknowledged.set(false);
      await this.vault.move({ itemId: preview.itemId, confirmToken: preview.confirmToken, ...(preview.files.length > 0 ? { moveFiles: true } : {}) });
      // Locked again before the vault page is shown, if it was unlocked for this move.
      await this.claim.release();
      // The browser's optional read cache must not keep the plain copy.
      await this.cache.clearNow();
      // The library lists already loaded must not keep showing it.
      this.injector.get(SaveSphereStore).forgetItem(preview.itemId);
      await this.router.navigate(['/savesphere/vault']);
    });
  }

  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await work();
    } catch (error) {
      await this.claim.release();
      this.error.set(error instanceof Error ? error.message : 'The item could not be moved.');
    } finally {
      this.busy.set(false);
    }
  }
}
