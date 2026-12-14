import { Component, inject } from '@angular/core';
import { StatusGlyph } from '../../../../shared/components/status-glyph/status-glyph';
import { SaveSphereRemindersStore } from '../reminders.store';

/**
 * The one-line time-zone prompt (32-SS5, Milestone 1016; PD-248, amended by the Milestone 1004 spike): shown only while this browser's zone differs from the zone the Hub reads local-time reminders in (the
 * reminder of an all-day task is 09:00 in the owner's zone). "Reschedule" runs `POST /reminders/reschedule` with kind `zone-changed`, which also stores the browser's zone. The zone names are data in their
 * own elements; the sentence around them is fixed.
 */
@Component({
  selector: 'app-savesphere-reminder-zone-prompt',
  imports: [StatusGlyph],
  template: `
    @if (store.zoneMismatch()) {
      <p class="flex flex-wrap items-center gap-1.5 rounded-sm border border-border bg-panel-elevated px-2 py-1 text-ui text-text" role="status" data-testid="savesphere-reminder-zone-prompt">
        <app-status-glyph kind="info" />
        <span>This device is in <strong class="font-semibold">{{ store.browserZone }}</strong>, but your reminders are set for <strong class="font-semibold">{{ store.ownerZone() }}</strong>.</span>
        <button type="button" class="dude-chip dude-chip-on" data-testid="savesphere-reminder-reschedule" (click)="store.reschedule()">Reschedule reminders</button>
      </p>
    }
  `,
})
export class SaveSphereReminderZonePrompt {
  protected readonly store = inject(SaveSphereRemindersStore);
}
