import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { GuestSession } from './guest-session.service';

/** The guest app's shell (32-SS6, Milestone 1063, PD-278): a header, the sign-in states, and the pages only while a guest is signed in. */
@Component({
  selector: 'guest-root',
  imports: [RouterLink, RouterOutlet],
  templateUrl: './guest-app.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-h-full flex-col bg-bg text-text' },
})
export class GuestApp {
  protected readonly session = inject(GuestSession);

  constructor() {
    void this.session.start();
  }
}
