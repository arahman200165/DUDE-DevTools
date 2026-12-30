import { Component, inject, type OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { SaveSphereShareConfirm } from './savesphere-share-confirm';
import { AI_POLICY_OPTIONS, CAPABILITY_LABELS, activityText, expiryText, viewsText } from './share-model';
import { SharingMarksStore } from './sharing-marks.store';
import { SharingPageState, targetKindLabel } from './sharing-page.state';
import { SAVESPHERE_SHARING } from './sharing.token';

/** `/savesphere/sharing` (32-SS6, Milestone 1078; PD-279): who and what is shared, with every way to take it back. Hub web and a desktop (over the owner bridge), lazy. */
@Component({
  selector: 'app-savesphere-sharing-page',
  imports: [RouterLink, StatusGlyph, SaveSphereShareConfirm],
  templateUrl: './savesphere-sharing-page.html',
})
export class SaveSphereSharingPage implements OnInit {
  private readonly gateway = inject(SAVESPHERE_SHARING);
  private readonly marks = inject(SharingMarksStore);
  protected readonly state = this.gateway === null ? null : new SharingPageState(this.gateway, () => this.marks.refresh());
  protected readonly kindLabel = targetKindLabel;
  protected readonly expiry = expiryText;
  protected readonly views = viewsText;
  protected readonly did = activityText;

  ngOnInit(): void {
    void this.state?.load();
  }

  protected capabilities(list: readonly (keyof typeof CAPABILITY_LABELS)[]): string {
    return list.length === 0 ? 'Read only' : list.map((c) => CAPABILITY_LABELS[c]).join(', ');
  }

  protected policy(value: string): string {
    return AI_POLICY_OPTIONS.find((o) => o.value === value)?.label ?? value;
  }

  protected when(instant: string | null): string {
    return instant === null ? 'never' : new Date(instant).toLocaleString();
  }
}
