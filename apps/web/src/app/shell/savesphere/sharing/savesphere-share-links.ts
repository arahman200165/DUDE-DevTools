import { Component, input } from '@angular/core';
import { CopyButton } from '../../../shared/components/copy-button/copy-button';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import type { PublicLinksState } from './public-links.state';
import { SaveSphereShareConfirm } from './savesphere-share-confirm';
import { SaveSphereShareIncludes } from './savesphere-share-includes';
import { expiryText, viewsText } from './share-model';
import { PasswordField } from '../../../shared/components/password-field/password-field';

/** The public-link half of the Share dialog (PD-277): anyone with the address may read, with no account. */
@Component({
  selector: 'app-savesphere-share-links',
  imports: [PasswordField, CopyButton, StatusGlyph, SaveSphereShareConfirm, SaveSphereShareIncludes],
  templateUrl: './savesphere-share-links.html',
})
export class SaveSphereShareLinks {
  readonly state = input.required<PublicLinksState>();
  protected readonly expiry = expiryText;
  protected readonly views = viewsText;
}
