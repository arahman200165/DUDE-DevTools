import { Component, computed, input, signal } from '@angular/core';
import { SHARE_CAPABILITIES } from '@dude-devtools/savesphere/sharing/capabilities';
import { CopyButton } from '../../../shared/components/copy-button/copy-button';
import { SaveSphereShareConfirm } from './savesphere-share-confirm';
import { SaveSphereShareIncludes } from './savesphere-share-includes';
import type { ShareDialogState } from './share-dialog.state';
import { AI_POLICY_OPTIONS, CAPABILITY_LABELS, addableGuests, expiryText, matchingPreset, membersOf, pendingInvitesOf, type ExpiryChoice, type GuestAiPolicy } from './share-model';

/** The people half of the Share dialog (PD-271 to PD-273): what guests may do, for how long, and who they are. */
@Component({
  selector: 'app-savesphere-share-people',
  imports: [CopyButton, SaveSphereShareConfirm, SaveSphereShareIncludes],
  templateUrl: './savesphere-share-people.html',
})
export class SaveSphereSharePeople {
  readonly state = input.required<ShareDialogState>();

  protected readonly capabilities = SHARE_CAPABILITIES;
  protected readonly labels = CAPABILITY_LABELS;
  protected readonly policies = AI_POLICY_OPTIONS;
  protected readonly email = signal('');
  protected readonly name = signal('');
  protected readonly preset = computed(() => matchingPreset(this.state().presets(), this.state().draft().capabilities));
  protected readonly members = computed(() => {
    const share = this.state().share();
    return share === null ? [] : membersOf(share, this.state().guests());
  });
  protected readonly pending = computed(() => {
    const share = this.state().share();
    return share === null ? [] : pendingInvitesOf(share, this.state().invites());
  });
  protected readonly addable = computed(() => addableGuests(this.state().share(), this.state().guests()));
  protected readonly expiry = expiryText;
  protected readonly mailAccounts = computed(() => this.state().inviteMail()?.accounts.filter((a) => a.sendScopeGranted) ?? []);
  protected readonly mailFrom = computed(() => {
    const mail = this.state().inviteMail();
    return mail?.accounts.find((a) => a.id === mail.accountId) ?? null;
  });

  protected setExpiry(value: string): void {
    this.state().patch({ expiry: value as ExpiryChoice });
  }

  protected setPolicy(value: string): void {
    this.state().patch({ aiPolicy: value as GuestAiPolicy });
  }

  protected async invite(event: Event): Promise<void> {
    event.preventDefault();
    if (this.email().trim() === '') return;
    if (await this.state().invite(this.email(), this.name())) {
      this.email.set('');
      this.name.set('');
    }
  }

  protected async add(select: HTMLSelectElement): Promise<void> {
    const guestId = select.value;
    select.value = '';
    if (guestId !== '') await this.state().addGuest(guestId);
  }
}
