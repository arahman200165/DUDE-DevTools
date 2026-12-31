import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { takeGuestLaunch } from '../guest-launch';
import { PublicLink } from './public-link.service';
import { PasswordField } from '../../shared/components/password-field/password-field';

/**
 * A public link's page (32-SS6, Milestone 1065, PD-277): `/s/` opens the token the address carried, `/s/<linkId>` picks up that visit again. It says why a link cannot be read, asks the password, and
 * draws the shared pages only while the visit stands.
 */
@Component({
  selector: 'guest-public-link-page',
  imports: [PasswordField, RouterOutlet],
  templateUrl: './public-link-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PublicLinkPage {
  protected readonly link = inject(PublicLink);
  private readonly router = inject(Router);

  /** The link's id (the route names it as the shared list does); absent on `/s/`. */
  readonly shareId = input<string | undefined>(undefined);
  protected readonly password = signal('');

  constructor() {
    effect(() => {
      const linkId = this.shareId();
      untracked(() => void (linkId === undefined ? this.open() : this.link.resume(linkId)));
    });
    // Another link pasted into this tab changes only the fragment: no reload.
    const view = inject(DOCUMENT).defaultView;
    if (view === null) return;
    const onHash = (): void => {
      const { linkToken } = takeGuestLaunch(view.location, view.history);
      if (linkToken === undefined) return;
      this.link.offer(linkToken);
      void this.open();
    };
    view.addEventListener('hashchange', onHash);
    inject(DestroyRef).onDestroy(() => view.removeEventListener('hashchange', onHash));
  }

  /** Starts a visit, then names the link in the address so that a reload does not start another. */
  protected async open(password?: string): Promise<void> {
    const linkId = await this.link.open(password);
    if (linkId === null) return;
    this.password.set('');
    if (linkId !== this.shareId()) await this.router.navigate(['/s', linkId], { replaceUrl: true });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (this.password() !== '' && !this.link.busy()) void this.open(this.password());
  }

  protected typed(event: Event): void {
    this.password.set((event.target as HTMLInputElement).value);
  }

  protected retry(): void {
    const linkId = this.shareId();
    // A visit that may still stand is picked up first: opening again would count another view.
    void (linkId === undefined ? this.open() : this.link.resume(linkId));
  }
}
