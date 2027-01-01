import { Component, DestroyRef, effect, inject, untracked } from '@angular/core';
import { DesktopVaultStore } from '../../../core/savesphere/desktop-vault/desktop-vault.store';
import { VAULT_SEARCH_DEBOUNCE_MS } from '../../../core/savesphere/savesphere-vault.store';

/**
 * Vault search on the desktop page (32-SS6, Milestone 1105, PD-289): the Hub matches titles and non-secret fields. The query lives only in this component and in the
 * request; the hits go to the store's memory, which a lock drops. The page renders this only while unlocked, so locking destroys it with the typed text.
 */
@Component({
  selector: 'app-desktop-vault-search',
  template: `
    <div role="search" class="border-b border-border px-2 py-1">
      <label for="dvault-search" class="sr-only">Search the vault (titles and non-secret fields)</label>
      <input id="dvault-search" type="search" autocomplete="off" spellcheck="false" maxlength="200" placeholder="Search titles and notes" data-testid="dvault-search"
        class="w-full rounded-sm border border-border bg-bg px-2 py-1 text-ui text-text" (input)="type($event)" />
    </div>
  `,
})
export class DesktopVaultSearch {
  private readonly vault = inject(DesktopVaultStore);
  private query = '';
  private request = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // A reloaded list (after a save or a trash) runs the query again.
    effect(() => {
      this.vault.items();
      untracked(() => void this.search());
    });
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      this.request++;
      this.query = '';
      this.vault.searchHits.set(null);
    });
  }

  protected type(event: Event): void {
    this.query = (event.target as HTMLInputElement).value.trim();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.search(), VAULT_SEARCH_DEBOUNCE_MS);
  }

  private async search(): Promise<void> {
    const request = ++this.request;
    const q = this.query;
    if (q === '') {
      this.vault.searchHits.set(null);
      return;
    }
    const answer = await this.vault.run('search', (b) => b.search({ q }));
    if (answer === null || request !== this.request || this.vault.state() !== 'unlocked') return;
    this.vault.searchHits.set(answer.items);
    this.vault.noteActivity();
  }
}
